-- 483: A plan that opens with a name check answers the reply itself, and a
-- texted "wrong number" is about that number, not the person.

create or replace function public.says_wrong_person(p text)
returns boolean
language sql
immutable
as $$
  select lower(coalesce(p, '')) ~* (
    'wrong (number|person|#)|you have the wrong|this is not|it''?s not (me|him|her)|it is not (me|him|her)|that''?s not me'
    || '|no one (named|by)|nobody (named|by)|never heard of|\mnot (me|him|her|them|this person)\M')
$$;

-- yes | wrong | no | null for a reply to "is this <name>?".
-- A short
-- bare no or "not <name>" is the wrong person; a no that names a property is
-- a lead and goes to the rep.
create or replace function public.plan_confirm_reply(p text)
returns text
language sql
immutable
as $$
  select coalesce(
    (select case
       when public.says_wrong_person(p) or b ~* '^\W*no+\W*(it''?s|it is) not' then 'wrong'
       when b ~* ('do not (call|text|contact)|don''?t (call|text|contact)|remove me|take me off|unsubscribe|stop (texting|contacting|messaging)') then 'no'
       when length(b) <= 160 and b !~* '\m(homes?|house|propert|rentals?|sell|selling|buy|buying|deals?|address|flips?)' then
         case
           when b ~* '^\W*(no+|nope|nah|n)\W*$|^\W*(no+|nope)\W+not [a-z]+\W*$|^\W*not [a-z]+\W*\.?\s*$' and b !~* 'interest|thank|fit\M' then 'wrong'
           when b ~* '^\W*(no+|nope|nah|na|n)\M' or public.compr_says_not_interested(p) then 'no'
         end
     end),
    (select 'yes' where b ~* (
      '^\W*(y|ya|yah|yea|yeah|yep|yup|yes+|yessir|correct|speaking|sure|si|affirmative|it is|this is (he|him|she|her|me|it)|that''?s me|you got (him|her|me|it))\M'
      || '|^\W*(who(''?s| is)? (this|dat|that)|who\W*$|about what|what is this|what''?s this|what was it|on what)')))
  from (select lower(btrim(coalesce(p, ''))) as b) x
$$;

create or replace function public.plan_on_communication()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_key text;
  v_said text;
  v_theirs text;
  v_shift interval;
  e record;
begin
  if coalesce(new.status, '') = 'bounced' or coalesce(new.call_origin, '') = 'ai_agent' then
    return new;
  end if;
  if new.direction = 'inbound' and new.channel in ('sms', 'text', 'email') then
    v_key := 'stop_on_reply';
  elsif new.channel = 'call' and coalesce(new.duration_s, 0) > 0 then
    v_key := 'stop_on_call';
  else
    return new;
  end if;

  -- A name-check opener: the first text back after it, before any later step went out.
  if new.direction = 'inbound' and new.channel in ('sms', 'text') and (new.buyer_id is not null or new.seller_id is not null) then
    for e in
      select en.id, en.workspace_id from public.enrollments en
      join public.action_plans p on p.id = en.plan_id
      where en.status = 'active'
        and coalesce((p.settings ->> 'confirm_first')::boolean, false)
        and ((new.buyer_id is not null and en.buyer_id = new.buyer_id) or (new.seller_id is not null and en.seller_id = new.seller_id))
        and not exists (
          select 1 from public.tasks t join public.action_plan_steps s on s.id = t.plan_step_id
           where t.enrollment_id = en.id and t.done and s.position > 0)
        and exists (
          select 1 from public.tasks t join public.action_plan_steps s on s.id = t.plan_step_id
           where t.enrollment_id = en.id and t.done and s.position = 0)
    loop
      v_said := coalesce(v_said, public.plan_confirm_reply(new.body), 'other');
      if v_said = 'yes' then
        select min(t.due_at) - now() into v_shift from public.tasks t where t.enrollment_id = e.id and not t.done;
        if v_shift > interval '0' then
          update public.tasks set due_at = due_at - v_shift, updated_at = now() where enrollment_id = e.id and not done;
        end if;
        insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, occurred_at)
        values (e.workspace_id, case when new.buyer_id is not null then 'buyer' else 'seller' end, coalesce(new.buyer_id, new.seller_id),
                'plan', 'Confirmed by text', 'They answered the name check, so the next text in the plan sends now.', now());
      elsif v_said in ('wrong', 'no') then
        perform public.plan_stop_enrollment(e.id, 'said_no');
      end if;
    end loop;

    if v_said in ('wrong', 'no') then
      -- compr_comm_stage (next) reads this: a bare "no" to a name check is this number, not the person.
      if v_said = 'wrong' then
        perform set_config('clozr.wrong_person_comm', new.id::text, true);
      end if;
      v_theirs := public.normalize_phone(new.from_phone);
      if v_theirs is not null then
        insert into public.contact_opt_outs (workspace_id, phone_key, channel, said, record_kind, record_id)
        select new.workspace_id, v_theirs, 'sms', left(coalesce(new.body, ''), 500),
               case when new.buyer_id is not null then 'buyer' else 'seller' end, coalesce(new.buyer_id, new.seller_id)
         where not exists (select 1 from public.contact_opt_outs o where o.workspace_id = new.workspace_id and o.phone_key = v_theirs);
        update public.buyer_phones set is_dnc = true, updated_at = now()
         where workspace_id = new.workspace_id and phone_key = v_theirs and not is_dnc;
        delete from public.notifications
         where workspace_id = new.workspace_id and category = 'inbound_sms' and phone_key = v_theirs
           and created_at >= least(now(), coalesce(new.occurred_at, now())) - interval '1 minute';
      end if;
      if new.thread_id is not null then
        update public.inbox_threads set opted_out_at = coalesce(opted_out_at, new.occurred_at), unread_count = 0 where id = new.thread_id;
      end if;
    end if;
    if v_said in ('yes', 'wrong', 'no') then
      return new;
    end if;
  end if;

  if new.seller_id is not null then
    for e in
      select en.id from public.enrollments en
      join public.action_plans p on p.id = en.plan_id
      where en.seller_id = new.seller_id and en.status = 'active'
        and coalesce((p.settings ->> v_key)::boolean, false)
    loop
      perform public.plan_stop_enrollment(e.id, case v_key when 'stop_on_reply' then 'reply' else 'call' end);
    end loop;
  end if;
  if new.buyer_id is not null then
    for e in
      select en.id from public.enrollments en
      join public.action_plans p on p.id = en.plan_id
      where en.buyer_id = new.buyer_id and en.status = 'active'
        and coalesce((p.settings ->> v_key)::boolean, false)
    loop
      perform public.plan_stop_enrollment(e.id, case v_key when 'stop_on_reply' then 'reply' else 'call' end);
    end loop;
  end if;
  return new;
end $function$;

-- Before compr_comm_stage: row triggers fire in name order.
drop trigger if exists plan_on_communication on public.communications;
drop trigger if exists communications_plan_reply on public.communications;
create trigger communications_plan_reply after insert on public.communications
  for each row when ((new.source is distinct from 'podio') or (new.occurred_at > (now() - interval '1 day')))
  execute function public.plan_on_communication();

-- Same as before, plus: a text saying wrong person marks that number wrong
-- (the call branch already did), instead of Not interested for everyone with
-- the name.
create or replace function public.compr_comm_stage()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  cur text;
  said text := coalesce(new.body, '') || ' ' || case when new.channel = 'call' then coalesce(new.summary, '') || ' ' || coalesce(new.ai_notes::text, '') else '' end;
begin
  if new.buyer_id is null or not is_compr_ws(new.workspace_id) then return new; end if;
  select status into cur from buyers where id = new.buyer_id;
  if cur is null or cur in ('Paid', 'Free trial', 'Not interested') then return new; end if;
  if new.direction = 'inbound' and new.channel in ('sms', 'email')
     and (current_setting('clozr.wrong_person_comm', true) = new.id::text or says_wrong_person(compr_reply_text(new.body))) then
    if contact_writer_may(new.workspace_id, 'buyer') then
      perform phone_mark_wrong(new.workspace_id, 'buyer', new.buyer_id, new.from_phone, 'reply');
    end if;
  elsif new.direction = 'inbound' and new.channel in ('sms', 'email') and compr_says_not_interested(new.body)
     or new.channel = 'call' and said ~* 'not interested|do not call|don''t call|remove (them|him|her|me) from' then
    update buyers set status = 'Not interested' where id = new.buyer_id;
  elsif new.channel = 'call' and said ~* 'wrong number' and contact_writer_may(new.workspace_id, 'buyer') then
    perform phone_mark_wrong(new.workspace_id, 'buyer', new.buyer_id,
                             case when new.direction = 'inbound' then new.from_phone else new.to_phone end, 'disposition');
  elsif new.direction = 'inbound' and new.channel in ('sms', 'email') and compr_says_interested(new.body) and cur in ('Not contacted', 'Contacted') then
    update buyers set status = 'Interested' where id = new.buyer_id;
  elsif cur = 'Not contacted' and new.channel in ('sms', 'email', 'call', 'voicemail') then
    update buyers set status = 'Contacted' where id = new.buyer_id;
  end if;
  return new;
end;
$function$;

-- plan-tick marks the Talkr contact dnc for each new opt-out, then stamps this.
alter table public.contact_opt_outs add column if not exists talkr_synced_at timestamptz;
update public.contact_opt_outs set talkr_synced_at = created_at where talkr_synced_at is null;

