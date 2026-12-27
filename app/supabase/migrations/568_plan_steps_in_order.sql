-- 568: A plan sends its steps in order, a wait runs from the real send, and a
-- name check waits for the answer.

alter table public.enrollments add column if not exists confirmed_at timestamptz;

-- The plan steps the sender may take right now. One definition for the
-- minute cron (plan_kick) and the claim (plan_send_claim).
create or replace view public.plan_ready_tasks with (security_invoker = true) as
select tk.id, tk.due_at, tk.workspace_id, s.channel,
       (coalesce(tk.notes, '') like '%Waiting: no warmed inbox has room%') as inbox_full
  from public.tasks tk
  join public.enrollments en on en.id = tk.enrollment_id
  join public.action_plan_steps s on s.id = tk.plan_step_id
  join public.action_plans p on p.id = en.plan_id
  join public.workspaces w on w.id = tk.workspace_id
  -- The step before this one on the same channel: still open, or when it finished.
  left join lateral (
    select bool_or(not t2.done) as open,
           (array_agg(s2.position order by s2.position desc))[1] as pos,
           (array_agg(t2.completed_at order by s2.position desc))[1] as done_at
      from public.tasks t2
      join public.action_plan_steps s2 on s2.id = t2.plan_step_id
     where t2.enrollment_id = tk.enrollment_id
       and s.channel in ('email', 'sms')
       and s2.channel = s.channel
       and s2.position < s.position
  ) prev on true
 where tk.done = false
   and tk.due_at <= now()
   and en.status = 'active'
   and p.active
   and s.channel in ('email', 'sms', 'tag', 'assign', 'stage')
   and (tk.plan_claim_at is null or tk.plan_claim_at < now() - interval '10 minutes')
   and (
     coalesce(p.settings->>'auto_send', '') = 'true'
     or (
       coalesce(p.settings->>'auto_send', '') <> 'false'
       and coalesce(w.settings->>'buyer_profile', '') = 'compr'
     )
   )
   -- In order.
   and not coalesce(prev.open, false)
   -- A name check: nothing after the opener until they say yes.
   and (s.position = 0 or en.confirmed_at is not null or coalesce(p.settings->>'confirm_first', '') <> 'true')
   -- The wait runs from the real finish of the step before. After a name
   -- check the answer is the trigger, so the next step does not wait again.
   and (
     prev.done_at is null
     or (prev.pos = 0 and coalesce(p.settings->>'confirm_first', '') = 'true')
     or now() >= prev.done_at + make_interval(mins => (
          select coalesce(sum(x.delay_minutes), 0)::integer
            from public.action_plan_steps x
           where x.plan_id = s.plan_id and x.position > prev.pos and x.position <= s.position))
   );

revoke all on public.plan_ready_tasks from anon, authenticated;

create or replace function public.plan_kick()
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'extensions', 'pg_temp'
as $function$
declare v_url text; v_key text;
begin
  if not exists (select 1 from public.plan_ready_tasks) then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'clozr_project_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'clozr_service_role_key';
  if v_url is null or v_key is null then return; end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/plan-tick',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body := '{"action":"tick"}'::jsonb,
    timeout_milliseconds := 5000);
end $function$;

-- Same fair share as 386 and 476 (a row waiting on a full inbox goes last in
-- its workspace and channel); the rows now come from plan_ready_tasks.
create or replace function public.plan_send_claim(p_limit integer default 20)
returns table(task_id bigint, workspace_id bigint, enrollment_id bigint, plan_step_id bigint, seller_id bigint, buyer_id bigint, assigned_to uuid, created_by uuid, notes text, deal_id bigint, channel text, subject text, step_title text, config jsonb, plan_name text, plan_settings jsonb)
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  return query
  with ready as (
    select r.id as id, r.due_at as due_at,
           row_number() over (partition by r.workspace_id, r.channel order by r.inbox_full, r.due_at, r.id) as turn
      from public.plan_ready_tasks r
  ),
  due as (
    select tk.id as id
      from public.tasks tk
      join ready r on r.id = tk.id
     order by r.turn, r.due_at, r.id
     limit least(greatest(coalesce(p_limit, 20), 1), 40)
     for update of tk skip locked
  ),
  claimed as (
    update public.tasks t
       set plan_claim_at = now()
      from due
     where t.id = due.id
    returning t.id, t.workspace_id, t.enrollment_id, t.plan_step_id, t.seller_id, t.buyer_id,
              t.assigned_to, t.created_by, t.notes, t.deal_id
  )
  select c.id, c.workspace_id, c.enrollment_id, c.plan_step_id, c.seller_id, c.buyer_id,
         c.assigned_to, coalesce(c.created_by, en.created_by), c.notes, c.deal_id,
         s.channel, s.subject, s.title, s.config, p.name, p.settings
    from claimed c
    join public.enrollments en on en.id = c.enrollment_id
    join public.action_plan_steps s on s.id = c.plan_step_id
    join public.action_plans p on p.id = en.plan_id;
end $function$;

-- What the person wrote, without quoted mail and without their own texting
-- tool's sign-off. Investors answer from a CRM that adds "Reply STOP to
-- unsubscribe." to every text, and a yes was read as "unsubscribe".
create or replace function public.compr_reply_text(p text)
returns text
language sql
immutable
as $$
  select regexp_replace(
           regexp_replace(
             split_part(split_part(split_part(regexp_replace(coalesce(p, ''), '<[^>]+>', ' ', 'g'), '-----Original', 1), '________________', 1), E'\n>', 1),
             '\mOn [^\n]{0,200}wrote:.*$', '', 'is'),
           '\m(reply|text|txt|send|respond)(\s+with)?\s+\W?stop\M[^.!\n]*[.!]?', ' ', 'gi')
$$;

-- yes | wrong | no | null for a reply to "is this <name>?".
-- 483's rules, plus an answer that opens with a greeting ("hey, yes it is",
-- "hi who is this?") or asks what we want ("how can I help?").
create or replace function public.plan_confirm_reply(p text)
returns text
language sql
immutable
as $$
  select coalesce(
    (select case
       when public.says_wrong_person(b) or b ~* '^\W*no+\W*(it''?s|it is) not'
         or (b ~* '^\W*((hi|hey|hello)\W+)?(i''?m|i am|im) not [a-z]+\W*$' and b !~* 'interest|sure|looking|buying|selling') then 'wrong'
       when b ~* ('do not (call|text|contact)|don''?t (call|text|contact)|remove me|take me off|unsubscribe|stop (texting|contacting|messaging)|^\W*(stop|quit)\M|\mspam\M') then 'no'
       when length(b) <= 160 and b !~* '\m(homes?|house|propert|rentals?|sell|selling|buy|buying|deals?|address|flips?)' then
         case
           when b ~* '^\W*(no+|nope|nah|n)\W*$|^\W*(no+|nope)\W+not [a-z]+\W*$|^\W*not [a-z]+\W*\.?\s*$' and b !~* 'interest|thank|fit\M' then 'wrong'
           when b ~* '^\W*(no+|nope|nah|na|n)\M' or public.compr_says_not_interested(p) then 'no'
         end
     end),
    (select 'yes' where b ~ '^\W*\?+\W*$' or g ~* (
      '^(y|ya|yah|yea|yeah|yep|yup|yes+|yessir|correct|speaking|sure|si|affirmative|it is|this is (he|him|she|her|me|it)|that''?s me|you got (him|her|me|it))\M'
      || '|^(who(''?s| is)? (this|dat|that)|who\W*$|about what|what is this|what''?s this|what was it|on what|what do you (want|need)|why are you (contacting|texting|messaging)|depends (on )?who)'
      || '|^this is [a-z]+\W*$'
      || '|\m(how (can|may) (i|we) help|what can (i|we) (do for|help) you|who am i speaking|who(''?s| is|se) asking|who(''?s| is) this|that''?s (correct|right|me)|what(''?s| is) this (about|regarding|pertaining|for))')))
  from (select b, regexp_replace(b, '^\W*((hi|hey|hello|hola|yo|and|so|ok|okay|good (morning|afternoon|evening))( there)?\W+)*', '') as g
          from (select lower(btrim(translate(public.compr_reply_text(p), '’‘', ''''''))) as b) y) x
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

  -- A name-check opener: the first text back after it.
  if new.direction = 'inbound' and new.channel in ('sms', 'text') and (new.buyer_id is not null or new.seller_id is not null) then
    for e in
      select en.id, en.workspace_id from public.enrollments en
      join public.action_plans p on p.id = en.plan_id
      where en.status = 'active'
        and en.confirmed_at is null
        and coalesce(p.settings ->> 'confirm_first', '') = 'true'
        and ((new.buyer_id is not null and en.buyer_id = new.buyer_id) or (new.seller_id is not null and en.seller_id = new.seller_id))
        and exists (
          select 1 from public.tasks t join public.action_plan_steps s on s.id = t.plan_step_id
           where t.enrollment_id = en.id and t.done and s.position = 0)
    loop
      v_said := coalesce(v_said, public.plan_confirm_reply(new.body), 'other');
      if v_said = 'yes' then
        update public.enrollments set confirmed_at = now() where id = e.id;
        select min(t.due_at) - now() into v_shift from public.tasks t where t.enrollment_id = e.id and not t.done;
        if v_shift > interval '0' then
          update public.tasks set due_at = due_at - v_shift, updated_at = now() where enrollment_id = e.id and not done;
        end if;
        insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, occurred_at)
        values (e.workspace_id, case when new.buyer_id is not null then 'buyer' else 'seller' end, coalesce(new.buyer_id, new.seller_id),
                'plan', 'Confirmed by text', 'They answered the name check, so the next text in the plan sends now.', now());
      elsif v_said in ('wrong', 'no') then
        perform public.plan_stop_enrollment(e.id, case v_said when 'wrong' then 'wrong_number' else 'said_no' end);
      end if;
    end loop;

    if v_said in ('wrong', 'no') then
      v_theirs := public.normalize_phone(new.from_phone);
      if v_said = 'wrong' then
        -- compr_comm_stage (next) reads this: a bare "no" to a name check is this number, not the person.
        perform set_config('clozr.wrong_person_comm', new.id::text, true);
        -- This number is not theirs. Flying Dutchman takes them once nothing good is left (476).
        perform public.phone_mark_wrong(new.workspace_id, case when new.buyer_id is not null then 'buyer' else 'seller' end,
                                        coalesce(new.buyer_id, new.seller_id), new.from_phone, 'reply');
      elsif v_theirs is not null and public.is_opt_out_reply(new.body) then
        -- Only someone who asked to stop in words is opted out.
        insert into public.contact_opt_outs (workspace_id, phone_key, channel, said, record_kind, record_id)
        select new.workspace_id, v_theirs, 'sms', left(coalesce(new.body, ''), 500),
               case when new.buyer_id is not null then 'buyer' else 'seller' end, coalesce(new.buyer_id, new.seller_id)
         where not exists (select 1 from public.contact_opt_outs o where o.workspace_id = new.workspace_id and o.phone_key = v_theirs);
        update public.buyer_phones set is_dnc = true, updated_at = now()
         where workspace_id = new.workspace_id and phone_key = v_theirs and not is_dnc;
        if new.thread_id is not null then
          update public.inbox_threads set opted_out_at = coalesce(opted_out_at, new.occurred_at) where id = new.thread_id;
        end if;
      end if;
      -- Either way the rep is not rung for it.
      if v_theirs is not null then
        delete from public.notifications
         where workspace_id = new.workspace_id and category = 'inbound_sms' and phone_key = v_theirs
           and created_at >= least(now(), coalesce(new.occurred_at, now())) - interval '1 minute';
      end if;
      if new.thread_id is not null then
        update public.inbox_threads set unread_count = 0 where id = new.thread_id;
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

-- A name check nobody answered in 7 days ends the plan, so the person is not
-- left "active" on it forever.
create or replace function public.plan_confirm_expire()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  e record;
  n integer := 0;
begin
  for e in
    select en.id from public.enrollments en
    join public.action_plans p on p.id = en.plan_id
    where en.status = 'active' and en.confirmed_at is null
      and coalesce(p.settings ->> 'confirm_first', '') = 'true'
      and exists (
        select 1 from public.tasks t join public.action_plan_steps s on s.id = t.plan_step_id
         where t.enrollment_id = en.id and s.position = 0 and t.done and t.completed_at < now() - interval '7 days')
  loop
    perform public.plan_stop_enrollment(e.id, 'no_reply');
    n := n + 1;
  end loop;
  return n;
end $function$;

revoke all on function public.plan_confirm_expire() from public, anon, authenticated;
select cron.schedule('clozr-plan-confirm-expire', '23 * * * *', 'select public.plan_confirm_expire()');

-- People on a name-check plan who already answered yes keep going. Everyone
-- else waits for their yes, whatever the old engine had already sent them.
update public.enrollments en set confirmed_at = now()
  from public.action_plans p
 where p.id = en.plan_id and en.status = 'active' and en.confirmed_at is null
   and coalesce(p.settings ->> 'confirm_first', '') = 'true'
   and exists (select 1 from public.communications c
                where c.direction = 'inbound' and c.channel in ('sms', 'text') and c.occurred_at >= en.enrolled_at
                  and ((en.buyer_id is not null and c.buyer_id = en.buyer_id) or (en.seller_id is not null and c.seller_id = en.seller_id))
                  and public.plan_confirm_reply(c.body) = 'yes');

-- A step removed from a plan: its unsent tasks go, and an enrolment left with
-- nothing to do is finished.
create or replace function public.plan_step_removed()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_enr bigint[];
begin
  with gone as (
    delete from public.tasks where plan_step_id = old.id and not done returning enrollment_id
  )
  select array_agg(distinct enrollment_id) into v_enr from gone where enrollment_id is not null;
  if v_enr is not null then
    update public.enrollments en set status = 'done', completed_at = now(), stopped_reason = coalesce(en.stopped_reason, 'step_removed')
     where en.id = any(v_enr) and en.status = 'active'
       and not exists (select 1 from public.tasks t where t.enrollment_id = en.id and not t.done);
  end if;
  return old;
end $function$;

create or replace trigger action_plan_steps_removed before delete on public.action_plan_steps
  for each row execute function public.plan_step_removed();

-- The people already stuck that way.
select public.plan_stop_enrollment(e.id, 'step_removed')
  from public.enrollments e
 where e.status = 'active'
   and exists (select 1 from public.tasks t where t.enrollment_id = e.id and not t.done and t.plan_step_id is null)
   and not exists (select 1 from public.tasks t where t.enrollment_id = e.id and not t.done and t.plan_step_id is not null);

