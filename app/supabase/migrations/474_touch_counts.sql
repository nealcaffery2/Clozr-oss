-- 474: Touch counts per person: how many calls, texts, emails and ringless
-- voicemails went out to a seller or buyer, how many calls they picked up and
-- how many times they wrote or rang back.

alter table public.sellers
  add column if not exists touch_calls integer not null default 0,
  add column if not exists touch_answered integer not null default 0,
  add column if not exists touch_texts integer not null default 0,
  add column if not exists touch_emails integer not null default 0,
  add column if not exists touch_rvms integer not null default 0,
  add column if not exists touch_inbound integer not null default 0;

alter table public.buyers
  add column if not exists touch_calls integer not null default 0,
  add column if not exists touch_answered integer not null default 0,
  add column if not exists touch_texts integer not null default 0,
  add column if not exists touch_emails integer not null default 0,
  add column if not exists touch_rvms integer not null default 0,
  add column if not exists touch_inbound integer not null default 0;

-- One communication as six 0/1 counters, in the column order above.
create or replace function public.communication_touch_vector(
  p_channel text, p_direction text, p_status text, p_source text, p_duration integer
) returns integer[]
language sql
immutable
set search_path = public
as $$
  select case
    when p_direction = 'outbound' and p_channel = 'voicemail' and p_source = 'rvm' then
      array[0, 0, 0, 0, (coalesce(p_status, '') not in ('failed', 'canceled', 'skipped'))::int, 0]
    when p_direction = 'outbound' and p_channel in ('call', 'voicemail') then
      array[1,
            (p_channel = 'call' and (coalesce(p_status, '') = 'answered'
              or (coalesce(p_duration, 0) > 0 and coalesce(p_status, '') not in
                  ('voicemail', 'missed', 'no_answer', 'no-answer', 'busy', 'busy_no_answer', 'failed', 'canceled', 'rejected'))))::int,
            0, 0, 0, 0]
    when p_direction = 'outbound' and p_channel = 'sms' then
      array[0, 0, (coalesce(p_status, '') not in ('failed', 'undelivered', 'canceled'))::int, 0, 0, 0]
    when p_direction = 'outbound' and p_channel = 'email' then
      array[0, 0, 0, (coalesce(p_status, '') not in ('bounced', 'failed'))::int, 0, 0]
    when p_direction = 'inbound' and p_channel in ('sms', 'email', 'call', 'voicemail') then
      array[0, 0, 0, 0, 0, 1]
    else array[0, 0, 0, 0, 0, 0]
  end
$$;

-- Add (sign 1) or take away (sign -1) one vector on a seller and a buyer.
create or replace function public.touch_counts_apply(p_seller bigint, p_buyer bigint, v integer[], sign integer)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if v = array[0, 0, 0, 0, 0, 0] then return; end if;
  if p_seller is not null then
    update public.sellers set
      touch_calls = greatest(touch_calls + sign * v[1], 0),
      touch_answered = greatest(touch_answered + sign * v[2], 0),
      touch_texts = greatest(touch_texts + sign * v[3], 0),
      touch_emails = greatest(touch_emails + sign * v[4], 0),
      touch_rvms = greatest(touch_rvms + sign * v[5], 0),
      touch_inbound = greatest(touch_inbound + sign * v[6], 0)
     where id = p_seller;
  end if;
  if p_buyer is not null then
    update public.buyers set
      touch_calls = greatest(touch_calls + sign * v[1], 0),
      touch_answered = greatest(touch_answered + sign * v[2], 0),
      touch_texts = greatest(touch_texts + sign * v[3], 0),
      touch_emails = greatest(touch_emails + sign * v[4], 0),
      touch_rvms = greatest(touch_rvms + sign * v[5], 0),
      touch_inbound = greatest(touch_inbound + sign * v[6], 0)
     where id = p_buyer;
  end if;
end $$;

revoke all on function public.touch_counts_apply(bigint, bigint, integer[], integer) from public, anon, authenticated;

create or replace function public.communications_touch_counts()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  nv integer[];
  ov integer[];
begin
  if tg_op in ('INSERT', 'UPDATE') then
    nv := public.communication_touch_vector(new.channel, new.direction, new.status, new.source, new.duration_s);
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    ov := public.communication_touch_vector(old.channel, old.direction, old.status, old.source, old.duration_s);
  end if;
  if tg_op = 'UPDATE' and nv = ov
     and new.seller_id is not distinct from old.seller_id and new.buyer_id is not distinct from old.buyer_id then
    return null;
  end if;
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.touch_counts_apply(old.seller_id, old.buyer_id, ov, -1);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.touch_counts_apply(new.seller_id, new.buyer_id, nv, 1);
  end if;
  return null;
end $$;

drop trigger if exists communications_touch_counts on public.communications;
create trigger communications_touch_counts
  after insert or delete or update of seller_id, buyer_id, channel, direction, status, source, duration_s
  on public.communications
  for each row execute function public.communications_touch_counts();

-- Recount one range from scratch (the backfill, and a repair if counts drift).
create or replace function public.touch_counts_recount(p_kind text, p_from bigint, p_to bigint)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare n integer;
begin
  if p_kind = 'seller' then
    with c as (
      select s.id,
             coalesce(sum(v[1]), 0)::int a, coalesce(sum(v[2]), 0)::int b, coalesce(sum(v[3]), 0)::int t,
             coalesce(sum(v[4]), 0)::int e, coalesce(sum(v[5]), 0)::int r, coalesce(sum(v[6]), 0)::int i
        from public.sellers s
        left join lateral (
          select public.communication_touch_vector(m.channel, m.direction, m.status, m.source, m.duration_s) v
            from public.communications m where m.seller_id = s.id) x on true
       where s.id >= p_from and s.id < p_to
       group by s.id)
    update public.sellers s set touch_calls = c.a, touch_answered = c.b, touch_texts = c.t,
           touch_emails = c.e, touch_rvms = c.r, touch_inbound = c.i
      from c
     where s.id = c.id
       and (s.touch_calls, s.touch_answered, s.touch_texts, s.touch_emails, s.touch_rvms, s.touch_inbound)
           is distinct from (c.a, c.b, c.t, c.e, c.r, c.i);
  else
    -- Buyers: only the ones with a communication, from the communications side
    -- (300k buyers, most never written to), plus any whose counts must fall to 0.
    with c as (
      select m.buyer_id id,
             sum(v[1])::int a, sum(v[2])::int b, sum(v[3])::int t, sum(v[4])::int e, sum(v[5])::int r, sum(v[6])::int i
        from public.communications m
        cross join lateral (select public.communication_touch_vector(m.channel, m.direction, m.status, m.source, m.duration_s) v) x
       where m.buyer_id >= p_from and m.buyer_id < p_to
       group by m.buyer_id)
    update public.buyers b set touch_calls = coalesce(c.a, 0), touch_answered = coalesce(c.b, 0), touch_texts = coalesce(c.t, 0),
           touch_emails = coalesce(c.e, 0), touch_rvms = coalesce(c.r, 0), touch_inbound = coalesce(c.i, 0)
      from public.buyers b2 left join c on c.id = b2.id
     where b.id = b2.id and b2.id >= p_from and b2.id < p_to
       and (c.id is not null or b2.touch_calls + b2.touch_answered + b2.touch_texts + b2.touch_emails + b2.touch_rvms + b2.touch_inbound > 0)
       and (b.touch_calls, b.touch_answered, b.touch_texts, b.touch_emails, b.touch_rvms, b.touch_inbound)
           is distinct from (coalesce(c.a, 0), coalesce(c.b, 0), coalesce(c.t, 0), coalesce(c.e, 0), coalesce(c.r, 0), coalesce(c.i, 0));
  end if;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function public.touch_counts_recount(text, bigint, bigint) from public, anon, authenticated;

do $$
declare
  lo bigint;
  hi bigint;
  step constant bigint := 5000;
begin
  select min(id), max(id) into lo, hi from public.sellers;
  while lo is not null and lo <= hi loop
    perform public.touch_counts_recount('seller', lo, lo + step);
    lo := lo + step;
  end loop;
  select min(buyer_id), max(buyer_id) into lo, hi from public.communications where buyer_id is not null;
  while lo is not null and lo <= hi loop
    perform public.touch_counts_recount('buyer', lo, lo + step);
    lo := lo + step;
  end loop;
end $$;

-- No index on the total: people_page sorts after its filters, and an index on
-- these columns would make every counter update a non-HOT update.

revoke all on function public.communications_touch_counts() from public, anon, authenticated;
