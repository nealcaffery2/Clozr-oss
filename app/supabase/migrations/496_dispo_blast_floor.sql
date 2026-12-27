-- 496: A dispo blast cannot go out at or below the contract.

create or replace function public.dispo_usd(p_n numeric)
returns text
language sql
immutable
as $$
  select '$' || trim(to_char(round(coalesce(p_n, 0)), 'FM999,999,999,999'));
$$;

create or replace function public.dispo_figure_value(p_whole text, p_frac text, p_suffix text)
returns numeric
language sql
immutable
as $$
  select case
    when p_whole is null or btrim(p_whole) = '' then null
    else round(
      (replace(p_whole, ',', '')::numeric + coalesce(('0.' || p_frac)::numeric, 0))
      * case lower(coalesce(p_suffix, '')) when 'k' then 1000 when 'm' then 1000000 else 1 end
    )
  end;
$$;

-- The first dollar figure at or below the contract. Under half the contract is ignored.
create or replace function public.dispo_first_low_figure(p_text text, p_offer numeric)
returns numeric
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_text text := coalesce(p_text, '');
  v_rec record;
  v_n numeric;
  v_pat text;
  v_i int := 0;
  v_pats text[] := array[
    '\$\s*([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.([0-9]+))?\s*([kKmM])?',
    '(?<!\$)\m([0-9]{1,3}(?:,[0-9]{3})+)(?:\.([0-9]+))?\M',
    '(?<!\$)\m([0-9]+(?:\.[0-9]+)?)\s*([kKmM])\M'
  ];
begin
  if p_offer is null or p_offer <= 0 then return null; end if;
  v_text := replace(replace(v_text, '&dollar;', '$'), '&#36;', '$');
  v_text := regexp_replace(v_text, '<[^>]+>', ' ', 'gi');
  foreach v_pat in array v_pats loop
    v_i := v_i + 1;
    for v_rec in select regexp_matches(v_text, v_pat, 'g') as hit loop
      -- The k/m pattern keeps the decimal inside the first group and the suffix in the second.
      if v_i = 3 then
        v_n := public.dispo_figure_value(v_rec.hit[1], null, v_rec.hit[2]);
      else
        v_n := public.dispo_figure_value(v_rec.hit[1], v_rec.hit[2], v_rec.hit[3]);
      end if;
      if v_n is not null and v_n >= p_offer * 0.5 and v_n <= p_offer then
        return v_n;
      end if;
    end loop;
  end loop;
  return null;
end $$;

-- Null when the blast may go out. Otherwise the sentence the launch and the trigger raise.
create or replace function public.dispo_blast_violation(
  p_offer numeric, p_marketed numeric, p_subject text, p_body text, p_html text
) returns text
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_offer numeric := case when p_offer is not null and p_offer > 0 then p_offer else null end;
  v_marketed numeric := case when p_marketed is not null and p_marketed > 0 then p_marketed else null end;
  v_price numeric;
  v_floor numeric;
  v_hit numeric;
begin
  if v_offer is null then
    return 'Contract price is missing. Set the offer amount before this goes out.';
  end if;
  v_price := coalesce(v_marketed, v_offer + 20000);
  v_floor := v_offer + 20000;
  if v_price < v_floor then
    return 'Blast price is ' || public.dispo_usd(v_price) || '. The floor is ' || public.dispo_usd(v_floor)
      || ', the contract plus ' || public.dispo_usd(20000) || '.';
  end if;
  v_hit := public.dispo_first_low_figure(
    coalesce(p_subject, '') || E'\n' || coalesce(p_body, '') || E'\n' || coalesce(p_html, ''),
    v_offer);
  if v_hit is not null then
    return 'The message names ' || public.dispo_usd(v_hit) || ', which is at or below the contract of ' || public.dispo_usd(v_offer) || '.';
  end if;
  return null;
end $$;

revoke execute on function public.dispo_usd(numeric) from public, anon, authenticated;
revoke execute on function public.dispo_figure_value(text, text, text) from public, anon, authenticated;
revoke execute on function public.dispo_first_low_figure(text, numeric) from public, anon, authenticated;
revoke execute on function public.dispo_blast_violation(numeric, numeric, text, text, text) from public, anon, authenticated;

-- ---- message status: blocked -------------------------------------------------
do $$
declare v_name name;
begin
  select c.conname into v_name
    from pg_constraint c
   where c.conrelid = 'public.dispo_campaign_messages'::regclass
     and c.contype = 'c'
     and pg_get_constraintdef(c.oid) ilike '%queued%'
     and pg_get_constraintdef(c.oid) ilike '%sending%';
  if v_name is not null then
    execute format('alter table public.dispo_campaign_messages drop constraint %I', v_name);
  end if;
end $$;

alter table public.dispo_campaign_messages
  drop constraint if exists dispo_campaign_messages_status_check;
alter table public.dispo_campaign_messages
  add constraint dispo_campaign_messages_status_check
  check (status in ('queued', 'sending', 'sent', 'delivered', 'failed', 'skipped', 'cancelled', 'blocked'));

-- ---- message trigger ----------------------------------------------------------
create or replace function public.dispo_campaign_message_price_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_offer numeric;
  v_marketed numeric;
  v_why text;
begin
  -- The tick marks a queued row blocked, and a send stamps status, without
  -- rewriting the copy. Those writes have to land. A new row, or a rewrite of
  -- the subject or body, is judged again.
  if tg_op = 'UPDATE'
     and new.subject is not distinct from old.subject
     and new.body is not distinct from old.body
     and new.body_html is not distinct from old.body_html then
    return new;
  end if;
  select d.offer_amount, d.marketed_price into v_offer, v_marketed
    from public.dispo_campaigns c
    join public.deals d on d.id = c.deal_id
   where c.id = new.campaign_id;
  v_why := public.dispo_blast_violation(v_offer, v_marketed, new.subject, new.body, new.body_html);
  if v_why is not null then
    raise exception '%', v_why using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists dispo_campaign_messages_price_guard on public.dispo_campaign_messages;
create trigger dispo_campaign_messages_price_guard
  before insert or update on public.dispo_campaign_messages
  for each row execute function public.dispo_campaign_message_price_guard();

-- ---- deal trigger -------------------------------------------------------------
create or replace function public.deals_marketed_spread_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.offer_amount is not null and new.offer_amount > 0
     and new.marketed_price is not null and new.marketed_price > 0
     and new.marketed_price < new.offer_amount + 20000 then
    raise exception 'Marketed price % is below the contract % plus $20,000. Raise the marketed price, or clear it so a blast uses the contract plus $20,000.',
      public.dispo_usd(new.marketed_price), public.dispo_usd(new.offer_amount)
      using errcode = '22023';
  end if;
  return new;
end $$;

drop trigger if exists deals_marketed_spread_guard on public.deals;
create trigger deals_marketed_spread_guard
  before insert or update of offer_amount, marketed_price on public.deals
  for each row execute function public.deals_marketed_spread_guard();

-- ---- launch -------------------------------------------------------------------
create or replace function public.dispo_campaign_launch(
  p_workspace_id bigint, p_deal_id bigint, p_settings jsonb, p_delivery jsonb, p_recipients jsonb
) returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_campaign bigint; v_account bigint := nullif(p_delivery->>'email_account_id', '')::bigint;
  v_provider text := coalesce(nullif(p_delivery->>'email_provider', ''), 'gmail');
  v_sender bigint := nullif(p_delivery->>'email_sender_id', '')::bigint;
  r jsonb; m jsonb; b record; v_rec bigint; v_channel text; v_kind text; v_send timestamptz; v_n int := 0; v_msgs int := 0;
  v_media text[];
  v_offer numeric; v_marketed numeric; v_why text;
  v_subject text; v_body text; v_html text;
begin
  if not public.has_role(p_workspace_id, 'owner', 'admin', 'dispositions') then
    raise exception 'only owners, admins and dispositions can launch campaigns' using errcode = '42501';
  end if;
  select offer_amount, marketed_price into v_offer, v_marketed
    from public.deals where id = p_deal_id and workspace_id = p_workspace_id;
  if not found then
    raise exception 'deal not found' using errcode = '22023';
  end if;
  -- Missing contract, or a marketed price under the floor, fails the launch
  -- before any row is written. Copy is judged per message below.
  v_why := public.dispo_blast_violation(v_offer, v_marketed, null, null, null);
  if v_why is not null then
    raise exception '%', v_why using errcode = '22023';
  end if;
  if jsonb_typeof(p_recipients) <> 'array' or jsonb_array_length(p_recipients) = 0 or jsonb_array_length(p_recipients) > 2000 then
    raise exception 'recipients must be 1 to 2000 buyers' using errcode = '22023';
  end if;
  if v_provider not in ('resend', 'gmail') then
    raise exception 'email_provider must be resend or gmail' using errcode = '22023';
  end if;
  if v_account is not null and not exists (
    select 1 from public.google_accounts a where a.id = v_account and a.workspace_id = p_workspace_id
       and a.status = 'active' and a.gmail_send
       and (a.user_id = auth.uid() or public.has_role(p_workspace_id, 'owner', 'admin'))
  ) then
    raise exception 'that Gmail account cannot send for you' using errcode = '42501';
  end if;
  if v_provider = 'resend' then
    if v_sender is null then
      select id into v_sender from public.email_senders
       where workspace_id = p_workspace_id and provider = 'resend' and active
       order by id limit 1;
    elsif not exists (
      select 1 from public.email_senders s
       where s.id = v_sender and s.workspace_id = p_workspace_id and s.provider = 'resend' and s.active
    ) then
      raise exception 'that Resend sender is not available' using errcode = '22023';
    end if;
  end if;

  insert into public.dispo_campaigns (workspace_id, deal_id, created_by, settings, timezone, from_phone_number_id, from_phone, email_account_id, email_provider, email_sender_id, from_name, starts_at)
  values (p_workspace_id, p_deal_id, auth.uid(), coalesce(p_settings, '{}'::jsonb),
          coalesce(nullif(p_delivery->>'timezone', ''), 'America/Chicago'),
          nullif(p_delivery->>'from_phone_number_id', ''), nullif(p_delivery->>'from_phone', ''), v_account,
          v_provider, v_sender,
          left(nullif(regexp_replace(coalesce(p_delivery->>'from_name', ''), '[\r\n<>"]', '', 'g'), ''), 80),
          greatest(now(), coalesce((p_delivery->>'starts_at')::timestamptz, now())))
  returning id into v_campaign;

  for r in select * from jsonb_array_elements(p_recipients) loop
    select id, phone, email, preferred_channel, wants_follow_ups, wants_calls, blacklisted_at, status into b
      from public.buyers where id = (r->>'buyer_id')::bigint and workspace_id = p_workspace_id;
    continue when b.id is null or b.blacklisted_at is not null or lower(coalesce(b.status, '')) = 'inactive';
    insert into public.dispo_campaign_recipients (workspace_id, campaign_id, deal_id, buyer_id, phone, email, level, probability)
    values (p_workspace_id, v_campaign, p_deal_id, b.id, nullif(b.phone, ''), nullif(lower(b.email), ''),
            nullif(r->>'level', '')::smallint, nullif(r->>'probability', '')::smallint)
    on conflict (campaign_id, buyer_id) do nothing
    returning id into v_rec;
    continue when v_rec is null;
    v_n := v_n + 1;
    for m in select * from jsonb_array_elements(coalesce(r->'messages', '[]'::jsonb)) loop
      v_channel := m->>'channel'; v_kind := m->>'kind';
      continue when v_channel not in ('sms', 'email', 'rvm', 'ai_call') or v_kind not in ('intro', 'brief', 'followup');
      continue when v_channel = 'sms' and (nullif(b.phone, '') is null or b.preferred_channel = 'email_only' or length(coalesce(m->>'body', '')) > 1600);
      continue when v_channel in ('rvm', 'ai_call') and (nullif(b.phone, '') is null or b.preferred_channel = 'email_only' or coalesce(b.wants_calls, true) = false);
      continue when v_channel = 'email' and (
        nullif(b.email, '') is null
        or b.preferred_channel = 'sms_only'
        or (v_provider = 'gmail' and v_account is null)
        or (v_provider = 'resend' and v_sender is null)
        or nullif(trim(coalesce(m->>'subject', '')), '') is null
      );
      continue when v_kind = 'followup' and not coalesce(b.wants_follow_ups, true);
      continue when nullif(trim(coalesce(m->>'body', '')), '') is null;
      v_subject := case when v_channel = 'email' then left(regexp_replace(m->>'subject', '[\r\n]+', ' ', 'g'), 300) end;
      v_body := left(m->>'body', 20000);
      v_html := case when v_channel = 'email' then left(m->>'body_html', 400000) end;
      v_why := public.dispo_blast_violation(v_offer, v_marketed, v_subject, v_body, v_html);
      if v_why is not null then
        raise exception '%', v_why using errcode = '22023';
      end if;
      v_send := least(greatest(coalesce((m->>'send_at')::timestamptz, now()), now()), now() + interval '30 days');
      select coalesce(array_agg(u), '{}') into v_media
        from (select jsonb_array_elements_text(coalesce(m->'media_urls', '[]'::jsonb)) u limit 5) x where u ~ '^https://';
      insert into public.dispo_campaign_messages (workspace_id, campaign_id, recipient_id, buyer_id, channel, kind, seq, subject, body, body_html, media_urls, send_at, only_if_no_reply)
      values (p_workspace_id, v_campaign, v_rec, b.id, v_channel, v_kind, coalesce((m->>'seq')::smallint, 0),
              v_subject, v_body, v_html,
              case when v_channel = 'sms' then v_media else '{}' end, v_send, coalesce((m->>'only_if_no_reply')::boolean, v_kind = 'followup'));
      v_msgs := v_msgs + 1;
    end loop;
  end loop;

  if v_msgs = 0 then
    raise exception 'nothing to send: every buyer was skipped (blacklisted, inactive, no phone or email for the channel, or channel preference)' using errcode = '22023';
  end if;

  insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, actor_id)
  values (p_workspace_id, 'deal', p_deal_id, 'campaign', 'Campaign launched · ' || v_n || ' buyers', v_msgs || ' messages queued', auth.uid());
  return v_campaign;
end $$;
revoke execute on function public.dispo_campaign_launch(bigint, bigint, jsonb, jsonb, jsonb) from public, anon;
grant execute on function public.dispo_campaign_launch(bigint, bigint, jsonb, jsonb, jsonb) to authenticated;

-- Self-check. No deal or message rows. A failure rolls this migration back.
do $$
declare v text;
begin
  if public.dispo_blast_violation(225000, 250000, 'New', 'Asking $250,000', null) is not null then
    raise exception 'self-check: a marketed price over the floor should pass';
  end if;
  if public.dispo_blast_violation(225000, null, null, 'Asking $245,000. EMD $1,000. Rehab $40,000.', null) is not null then
    raise exception 'self-check: an empty marketed price should use the contract plus $20,000';
  end if;
  v := public.dispo_blast_violation(null, 250000, null, 'Asking $250,000', null);
  if v is null or v not like 'Contract price is missing%' then
    raise exception 'self-check: a missing contract should block (%).', coalesce(v, 'null');
  end if;
  v := public.dispo_blast_violation(225000, 230000, null, 'Asking $230,000', null);
  if v is null or v not like 'Blast price is $230,000%' then
    raise exception 'self-check: a marketed price under the floor should block (%).', coalesce(v, 'null');
  end if;
  v := public.dispo_blast_violation(225000, 250000, null, 'We are in at $225,000.', null);
  if v is null or v not like 'The message names $225,000%' then
    raise exception 'self-check: the contract in the copy should block (%).', coalesce(v, 'null');
  end if;
  v := public.dispo_blast_violation(225000, null, null, 'Asking $225k', '<p>$225,000</p>');
  if v is null or v not like 'The message names $225,000%' then
    raise exception 'self-check: $225k and the html price should block (%).', coalesce(v, 'null');
  end if;
  if public.dispo_blast_violation(225000, 250000, null, 'Built in 1955, 1,420 sqft. ARV $400,000.', null) is not null then
    raise exception 'self-check: sqft, a year and an ARV above the contract should pass';
  end if;
  if public.dispo_first_low_figure('A $112,500 line', 225000) is distinct from 112500 then
    raise exception 'self-check: half the contract is not under half, so it blocks';
  end if;
  if public.dispo_figure_value('225', null, 'k') is distinct from 225000 then
    raise exception 'self-check: 225k should be 225000';
  end if;
end $$;
