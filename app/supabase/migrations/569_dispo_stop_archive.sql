-- 569: A STOP to a dispo blast archives the thread for the whole team.

create or replace function public.is_stop_word(p_body text)
returns boolean
language sql
immutable
set search_path = pg_catalog
as $$
  select lower(btrim(coalesce(p_body, ''))) in
    ('stop','stopall','unsubscribe','cancel','end','quit','revoke','optout','opt out','stop all')
$$;

create or replace function public.dispo_blasted(p_ws bigint, p_phone text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from public.communications o
      join public.dispo_campaign_messages m on m.communication_id = o.id
     where o.workspace_id = p_ws and o.channel = 'sms' and o.direction = 'outbound'
       and o.to_phone = p_phone)
$$;

create or replace function public.dispo_stop_archive(p_ws bigint, p_phone text, p_at timestamptz)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
  insert into public.inbox_item_state as s (workspace_id, user_id, item_key, cleared_at, updated_at)
  select p_ws, m.user_id, 'sms:' || regexp_replace(p_phone, '[^\d+]', '', 'g'),
         greatest(now(), coalesce(p_at, now())) + interval '5 minutes', now()
    from public.workspace_members m
   where m.workspace_id = p_ws and m.user_id is not null
  on conflict (workspace_id, user_id, item_key) do update set
    cleared_at = greatest(s.cleared_at, excluded.cleared_at),
    updated_at = now()
$$;

revoke all on function public.dispo_blasted(bigint, text) from public, anon, authenticated;
revoke all on function public.dispo_stop_archive(bigint, text, timestamptz) from public, anon, authenticated;

create or replace function public.inbox_on_communication()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  v_theirs text;
  v_ours   text;
  v_match  record;
  v_thread public.inbox_threads;
  v_body   text := lower(btrim(coalesce(new.body, '')));
  v_inbound boolean := new.direction = 'inbound';
  v_assignee uuid;
  v_dispo_stop boolean := false;
begin
  if new.channel not in ('sms','call','voicemail') or coalesce(new.direction,'') not in ('inbound','outbound') then
    return new;
  end if;
  v_theirs := public.normalize_phone(case when v_inbound then new.from_phone else new.to_phone end);
  v_ours   := public.normalize_phone(case when v_inbound then new.to_phone else new.from_phone end);
  if v_theirs is null then return new; end if;

  -- A sync that sends the same message again (Podio every 10 minutes, a
  -- webhook retry) is an upsert on (workspace_id, source, source_id): this
  -- BEFORE INSERT trigger still runs for it. The message already counted;
  -- nothing more to do.
  if new.source_id is not null and exists (
       select 1 from public.communications c
        where c.workspace_id = new.workspace_id and c.source = new.source and c.source_id = new.source_id) then
    return new;
  end if;

  if new.buyer_id is null and new.seller_id is null then
    select * into v_match from public.match_contact_by_phone(new.workspace_id, v_theirs);
    new.buyer_id  := v_match.buyer_id;
    new.seller_id := case when v_match.buyer_id is null then v_match.seller_id end;
  end if;

  select coalesce(
           (select coalesce(assigned_to, owner_id) from public.buyers  where id = new.buyer_id),
           (select coalesce(assigned_to, owner_id) from public.sellers where id = new.seller_id))
    into v_assignee;

  insert into public.inbox_threads as t (
    workspace_id, phone_key, our_phone, buyer_id, seller_id, assigned_to,
    unread_count, last_message_at, last_inbound_at, last_outbound_at,
    last_direction, last_channel, last_preview, awaiting_reply_since)
  values (
    new.workspace_id, v_theirs, v_ours, new.buyer_id, new.seller_id, v_assignee,
    case when v_inbound and (new.channel <> 'call' or new.status in ('missed','no_answer','no-answer')) then 1 else 0 end,
    new.occurred_at,
    case when v_inbound then new.occurred_at end,
    case when not v_inbound then new.occurred_at end,
    new.direction, new.channel, left(coalesce(new.body, new.summary, initcap(new.channel)), 160),
    case when v_inbound and new.channel = 'sms' then new.occurred_at end)
  on conflict (workspace_id, phone_key) do update set
    our_phone        = coalesce(excluded.our_phone, t.our_phone),
    buyer_id         = coalesce(t.buyer_id, excluded.buyer_id),
    seller_id        = coalesce(t.seller_id, excluded.seller_id),
    assigned_to      = coalesce(t.assigned_to, excluded.assigned_to),
    unread_count     = t.unread_count + excluded.unread_count,
    status           = case when v_inbound then 'open' else t.status end,
    last_inbound_at  = greatest(t.last_inbound_at, excluded.last_inbound_at),
    last_outbound_at = greatest(t.last_outbound_at, excluded.last_outbound_at),
    awaiting_reply_since = case
                             when not v_inbound then null
                             when new.channel = 'sms' then coalesce(t.awaiting_reply_since, excluded.awaiting_reply_since)
                             else t.awaiting_reply_since end,
    last_message_at  = greatest(t.last_message_at, excluded.last_message_at),
    last_direction   = case when excluded.last_message_at >= coalesce(t.last_message_at, '-infinity') then excluded.last_direction else t.last_direction end,
    last_channel     = case when excluded.last_message_at >= coalesce(t.last_message_at, '-infinity') then excluded.last_channel   else t.last_channel   end,
    last_preview     = case when excluded.last_message_at >= coalesce(t.last_message_at, '-infinity') then excluded.last_preview   else t.last_preview   end,
    updated_at       = now()
  returning * into v_thread;

  new.thread_id := v_thread.id;

  if v_inbound and new.channel = 'sms' then
    if public.is_stop_word(v_body) then
      update public.inbox_threads set opted_out_at = coalesce(opted_out_at, new.occurred_at) where id = v_thread.id;
      update public.buyer_phones set is_dnc = true, updated_at = now()
       where workspace_id = new.workspace_id and phone_key = v_theirs;
      -- 569: a STOP to a dispo blast is archived for the team and rings no bell.
      v_dispo_stop := public.dispo_blasted(new.workspace_id, new.from_phone)
                   or (v_theirs is distinct from new.from_phone and public.dispo_blasted(new.workspace_id, v_theirs));
      if v_dispo_stop then
        perform public.dispo_stop_archive(new.workspace_id, v_theirs, new.occurred_at);
      end if;
    elsif v_body in ('start','unstop','subscribe') then
      update public.inbox_threads set opted_out_at = null where id = v_thread.id;
      update public.buyer_phones set is_dnc = false, updated_at = now()
       where workspace_id = new.workspace_id and phone_key = v_theirs;
    end if;

    if not v_dispo_stop then
      insert into public.notifications (workspace_id, user_id, category, title, body, buyer_id, seller_id, phone_key, created_at)
      select new.workspace_id,
             -- Whose conversation: the rep on the text, else the owner of the line it
             -- came in on (rep_phone_numbers, migration 153: the line trigger runs
             -- after this one, so the line is looked up here), else the rep who last
             -- reached out to them (a shared pool line names nobody), else the
             -- record's rep, the thread's, the workspace owner. One person, never the team.
             coalesce(new.rep_id,
                      (select r.user_id from public.rep_phone_numbers r
                        where r.workspace_id = new.workspace_id and r.user_id is not null
                          and right(regexp_replace(r.phone_e164, '\D', '', 'g'), 10) = right(regexp_replace(coalesce(v_ours, ''), '\D', '', 'g'), 10)
                        limit 1),
                      public.last_outreach_rep(new.workspace_id, v_theirs, new.buyer_id, new.seller_id),
                      v_assignee, v_thread.assigned_to, w.owner_id),
             'inbound_sms',
             'New text from ' || coalesce(
                (select name from public.buyers where id = new.buyer_id),
                (select name from public.sellers where id = new.seller_id),
                v_theirs),
             left(coalesce(new.body, ''), 200),
             new.buyer_id, new.seller_id, v_theirs,
             -- A text filed late (the server mirror catching up) is dated when it came in.
             least(now(), coalesce(new.occurred_at, now()))
        from public.workspaces w where w.id = new.workspace_id;
    end if;
  end if;

  return new;
end $function$;

-- 3. Today's clutter: a number a dispo blast reached whose latest text in is a STOP.
do $$
declare r record;
begin
  for r in
    select distinct on (c.workspace_id, public.normalize_phone(c.from_phone))
           c.workspace_id, public.normalize_phone(c.from_phone) as phone, c.from_phone as raw, c.body, c.occurred_at
      from public.communications c
     where c.channel = 'sms' and c.direction = 'inbound' and c.from_phone is not null
       and c.occurred_at > now() - interval '120 days'
     order by c.workspace_id, public.normalize_phone(c.from_phone), c.occurred_at desc, c.id desc
  loop
    if r.phone is not null and public.is_stop_word(r.body)
       and (public.dispo_blasted(r.workspace_id, r.raw) or public.dispo_blasted(r.workspace_id, r.phone)) then
      perform public.dispo_stop_archive(r.workspace_id, r.phone, r.occurred_at);
    end if;
  end loop;
end $$;
