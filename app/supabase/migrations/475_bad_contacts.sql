-- 475: Bad numbers and bad emails, marked by hand on the record or
-- automatically from what the carrier and the mail server say, and one rule
-- every sender asks before it texts, rings or drops a voicemail.

alter table public.buyer_phones
  add column if not exists is_wrong boolean not null default false,
  add column if not exists wrong_reason text,
  add column if not exists wrong_at timestamptz;
alter table public.seller_phones
  add column if not exists wrong_reason text,
  add column if not exists wrong_at timestamptz;

alter table public.communications
  add column if not exists error_code text,
  add column if not exists failure_class text,
  add column if not exists disposition text;

alter table public.email_suppressions drop constraint if exists email_suppressions_reason_check;
alter table public.email_suppressions add constraint email_suppressions_reason_check
  check (reason = any (array['hard_bounce', 'unsubscribe', 'complaint', 'manual', 'invalid']));

-- buyer_phones.phone_key is already a generated column on production
-- (normalize_phone(phone)), so it needs no trigger or backfill here.

-- Stamp when and why on every flip of is_wrong.
create or replace function public.phone_wrong_stamp()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.is_wrong and (tg_op = 'INSERT' or not old.is_wrong) then
    new.wrong_at := coalesce(new.wrong_at, now());
    new.wrong_reason := coalesce(new.wrong_reason, 'manual');
  elsif not new.is_wrong and tg_op = 'UPDATE' and old.is_wrong then
    new.wrong_at := null;
    new.wrong_reason := null;
  end if;
  return new;
end $$;
drop trigger if exists seller_phones_wrong_stamp on public.seller_phones;
create trigger seller_phones_wrong_stamp before insert or update of is_wrong on public.seller_phones
  for each row execute function public.phone_wrong_stamp();
drop trigger if exists buyer_phones_wrong_stamp on public.buyer_phones;
create trigger buyer_phones_wrong_stamp before insert or update of is_wrong on public.buyer_phones
  for each row execute function public.phone_wrong_stamp();

-- Codes on a failed communication that mean the number is dead. Only call
-- carrier_failure is verified (see the head of this file); add a text code
-- here once real ones are stored on communications.error_code.
create table if not exists public.bad_number_codes (
  channel text not null check (channel in ('call', 'sms')),
  field text not null check (field in ('failure_class', 'error_code')),
  code text not null,
  note text,
  primary key (channel, field, code)
);
alter table public.bad_number_codes enable row level security;
drop policy if exists bad_number_codes_read on public.bad_number_codes;
create policy bad_number_codes_read on public.bad_number_codes for select to authenticated using (true);
insert into public.bad_number_codes (channel, field, code, note) values
  ('call', 'failure_class', 'carrier_failure', 'Talkr: the carrier refused the call (disconnected or invalid number)')
on conflict do nothing;

-- Mark one number bad on one person, or (p_person null) on everyone in the
-- workspace with it. The record's own phone gets a flagged row if it has none.
create or replace function public.phone_mark_wrong(
  p_ws bigint, p_kind text, p_person bigint, p_phone text, p_reason text, p_wrong boolean default true
) returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  k text := public.normalize_phone(p_phone);
  n integer := 0;
  m integer;
begin
  if k is null or k !~ '^\+[0-9]{7,15}$' then return 0; end if;

  if p_kind in ('seller', 'any') then
    update seller_phones set is_wrong = p_wrong, wrong_reason = case when p_wrong then p_reason end
     where workspace_id = p_ws and phone_key = k and is_wrong is distinct from p_wrong
       and (p_person is null or p_kind = 'any' or seller_id = p_person);
    get diagnostics m = row_count; n := n + m;
    if p_wrong then
      insert into seller_phones (workspace_id, seller_id, phone, position, kind, source, is_dnc, is_wrong, wrong_reason)
      select s.workspace_id, s.id, k,
             coalesce((select max(position) from seller_phones x where x.seller_id = s.id), 1) + 1,
             'mobile', 'wrong_primary', false, true, p_reason
        from sellers s
       where s.workspace_id = p_ws and s.phone_key = k
         and (p_person is null or p_kind = 'any' or s.id = p_person)
      on conflict (seller_id, phone) do update set is_wrong = true, wrong_reason = excluded.wrong_reason
        where not seller_phones.is_wrong;
      get diagnostics m = row_count; n := n + m;
    end if;
  end if;

  if p_kind in ('buyer', 'any') then
    update buyer_phones set is_wrong = p_wrong, wrong_reason = case when p_wrong then p_reason end
     where workspace_id = p_ws and phone_key = k and is_wrong is distinct from p_wrong
       and (p_person is null or p_kind = 'any' or buyer_id = p_person);
    get diagnostics m = row_count; n := n + m;
    if p_wrong then
      insert into buyer_phones (workspace_id, buyer_id, phone, position, kind, source, is_dnc, is_wrong, wrong_reason)
      select b.workspace_id, b.id, k,
             least(coalesce((select max(position) from buyer_phones x where x.buyer_id = b.id), 0) + 1, 20),
             'mobile', 'wrong_primary', false, true, p_reason
        from buyers b
       where b.workspace_id = p_ws and b.phone_key = k
         and (p_person is null or p_kind = 'any' or b.id = p_person)
      on conflict (buyer_id, phone) do update set is_wrong = true, wrong_reason = excluded.wrong_reason
        where not buyer_phones.is_wrong;
      get diagnostics m = row_count; n := n + m;
    end if;
  end if;
  return n;
end $$;

revoke all on function public.phone_mark_wrong(bigint, text, bigint, text, text, boolean) from public, anon, authenticated;

-- The record's toggle: mark or clear one of a person's numbers. Runs as the
-- caller's workspace (a member of the person's workspace only).
create or replace function public.set_phone_wrong(p_kind text, p_person bigint, p_phone text, p_wrong boolean)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare ws bigint;
begin
  if p_kind = 'seller' then select workspace_id into ws from sellers where id = p_person;
  elsif p_kind = 'buyer' then select workspace_id into ws from buyers where id = p_person;
  else raise exception 'kind must be seller or buyer'; end if;
  -- Who may change it: any member for a seller (seller_phones_rw), the roles that write buyer_phones for a buyer.
  if ws is null
     or (p_kind = 'seller' and ws not in (select public.my_workspace_ids()))
     or (p_kind = 'buyer' and ws not in (select public.my_role_workspace_ids('owner', 'admin', 'dispositions', 'sdr'))) then
    raise exception 'not found';
  end if;
  return public.phone_mark_wrong(ws, p_kind, p_person, p_phone, 'manual', p_wrong);
end $$;

revoke all on function public.set_phone_wrong(text, bigint, text, boolean) from public, anon;
grant execute on function public.set_phone_wrong(text, bigint, text, boolean) to authenticated;

-- Is this number off limits for automated texts, calls and voicemail to this
-- person? Carrier-dead anywhere in the workspace, marked wrong on this
-- person, or (p_dnc, the default) do-not-call anywhere in the workspace. A
-- text the person asked for (a signing code) passes p_dnc false. The one rule
-- for _shared/contact-gate.ts.
drop function if exists public.contact_phone_blocked(bigint, text, bigint, bigint);
create or replace function public.contact_phone_blocked(p_ws bigint, p_phone text, p_seller bigint default null, p_buyer bigint default null, p_dnc boolean default true)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with k as (select public.normalize_phone(p_phone) k)
  select exists (
      select 1 from seller_phones sp, k
       where sp.workspace_id = p_ws and sp.phone_key = k.k
         and ((p_dnc and sp.is_dnc) or (sp.is_wrong and (sp.wrong_reason = 'carrier' or sp.seller_id = p_seller))))
      or exists (
      select 1 from buyer_phones bp, k
       where bp.workspace_id = p_ws and bp.phone_key = k.k
         and ((p_dnc and bp.is_dnc) or (bp.is_wrong and (bp.wrong_reason = 'carrier' or bp.buyer_id = p_buyer))))
$$;

revoke all on function public.contact_phone_blocked(bigint, text, bigint, bigint, boolean) from public, anon, authenticated;
grant execute on function public.contact_phone_blocked(bigint, text, bigint, bigint, boolean) to service_role;

-- Who may mark numbers through a write to communications. The server (service
-- role: talkr-webhook, call-sync, migrations; auth.uid() is null) may do
-- anything. A signed-in member may mark a seller's number (seller_phones is
-- any member's) and, with a buyer_phones writing role, a buyer's; never a
-- whole workspace at once, which only the carrier's word does.
create or replace function public.contact_writer_may(p_ws bigint, p_kind text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case
    when auth.uid() is null then true
    when p_kind = 'seller' then p_ws in (select public.my_workspace_ids())
    when p_kind = 'buyer' then p_ws in (select public.my_role_workspace_ids('owner', 'admin', 'dispositions', 'sdr'))
    else false
  end
$$;

revoke all on function public.contact_writer_may(bigint, text) from public, anon, authenticated;

-- Auto-flag from a call or text outcome.
create or replace function public.communications_bad_number()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  theirs text;
  picked_up boolean;
begin
  if new.seller_id is null and new.buyer_id is null then return null; end if;
  theirs := case when new.direction = 'inbound' then new.from_phone else new.to_phone end;
  if theirs is null then return null; end if;

  -- A call logged Wrong number: that person's number.
  if new.channel = 'call'
     and (coalesce(new.disposition, '') ~* '^\s*wrong number' or coalesce(new.summary, '') ~* '^\s*wrong number(\s|$|—|-|\.)')
     and (tg_op = 'INSERT' or new.disposition is distinct from old.disposition or new.summary is distinct from old.summary) then
    if not public.contact_writer_may(new.workspace_id, case when new.seller_id is not null then 'seller' else 'buyer' end) then
      return null;
    end if;
    perform public.phone_mark_wrong(new.workspace_id, case when new.seller_id is not null then 'seller' else 'buyer' end,
                                    coalesce(new.seller_id, new.buyer_id), theirs, 'disposition');
    return null;
  end if;

  -- A dead number: carrier says so on an outbound call or text.
  if new.direction = 'outbound' and new.channel in ('call', 'sms')
     and (tg_op = 'INSERT' or new.failure_class is distinct from old.failure_class or new.error_code is distinct from old.error_code)
     and exists (select 1 from bad_number_codes c
                  where c.channel = new.channel
                    and ((c.field = 'failure_class' and c.code = new.failure_class)
                      or (c.field = 'error_code' and c.code = new.error_code))) then
    -- Workspace-wide: only from the server (the carrier's word through Talkr), never a member's write.
    if not public.contact_writer_may(new.workspace_id, 'any') then return null; end if;
    -- Someone picked up on it before: a carrier hiccup, not a dead line.
    picked_up := exists (
      select 1 from communications c
       where c.workspace_id = new.workspace_id and c.direction = 'outbound' and c.channel = 'call'
         and c.to_phone = new.to_phone and c.id <> new.id
         and coalesce(c.duration_s, 0) > 0 and coalesce(c.failure_class, 'none') = 'none'
         and coalesce(c.status, '') not in ('voicemail', 'missed', 'no_answer', 'no-answer', 'busy', 'failed', 'canceled'));
    if not picked_up then
      perform public.phone_mark_wrong(new.workspace_id, 'any', null, theirs, 'carrier');
    end if;
  end if;
  return null;
end $$;

drop trigger if exists communications_bad_number on public.communications;
create trigger communications_bad_number
  after insert or update of failure_class, error_code, disposition, summary on public.communications
  for each row
  when (new.channel = 'call' or (new.channel = 'sms' and new.direction = 'outbound'))
  execute function public.communications_bad_number();

-- Emails. One address, bad or good again, on every person in the workspace.
create or replace function public.email_mark_bad(p_ws bigint, p_email text, p_bad boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare e text := lower(btrim(coalesce(p_email, '')));
begin
  if e = '' then return; end if;
  if p_bad then
    update sellers set email_safe_to_send = false, email_status = 'invalid'
     where workspace_id = p_ws and lower(email) = e
       and (email_safe_to_send is distinct from false or email_status is distinct from 'invalid');
    update buyers set email_safe_to_send = false, email_status = 'invalid'
     where workspace_id = p_ws and lower(email) = e
       and (email_safe_to_send is distinct from false or email_status is distinct from 'invalid');
    update buyer_emails set email_safe_to_send = false, email_status = 'invalid'
     where workspace_id = p_ws and email_key = e
       and (email_safe_to_send is distinct from false or email_status is distinct from 'invalid');
  else
    -- Back to unverified: the verifier or the next send decides again.
    update sellers set email_safe_to_send = null, email_status = null
     where workspace_id = p_ws and lower(email) = e and email_status = 'invalid';
    update buyers set email_safe_to_send = null, email_status = null
     where workspace_id = p_ws and lower(email) = e and email_status = 'invalid';
    update buyer_emails set email_safe_to_send = null, email_status = null
     where workspace_id = p_ws and email_key = e and email_status = 'invalid';
  end if;
end $$;

revoke all on function public.email_mark_bad(bigint, text, boolean) from public, anon, authenticated;

create or replace function public.email_suppressions_bad()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op in ('INSERT', 'UPDATE') and new.reason in ('hard_bounce', 'invalid') then
    perform public.email_mark_bad(new.workspace_id, new.email, true);
  end if;
  if (tg_op = 'DELETE' and old.reason in ('hard_bounce', 'invalid'))
     or (tg_op = 'UPDATE' and old.reason in ('hard_bounce', 'invalid') and new.reason not in ('hard_bounce', 'invalid')) then
    perform public.email_mark_bad(old.workspace_id, old.email, false);
  end if;
  return null;
end $$;

drop trigger if exists email_suppressions_bad on public.email_suppressions;
create trigger email_suppressions_bad after insert or delete or update of reason on public.email_suppressions
  for each row execute function public.email_suppressions_bad();

-- The record's toggle for an email.
create or replace function public.set_email_bad(p_kind text, p_person bigint, p_email text, p_bad boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ws bigint;
  e text := lower(btrim(coalesce(p_email, '')));
begin
  if p_kind = 'seller' then select workspace_id into ws from sellers where id = p_person;
  elsif p_kind = 'buyer' then select workspace_id into ws from buyers where id = p_person;
  else raise exception 'kind must be seller or buyer'; end if;
  -- Who may change it: any member for a seller (seller_phones_rw), the roles that write buyer_phones for a buyer.
  if ws is null
     or (p_kind = 'seller' and ws not in (select public.my_workspace_ids()))
     or (p_kind = 'buyer' and ws not in (select public.my_role_workspace_ids('owner', 'admin', 'dispositions', 'sdr'))) then
    raise exception 'not found';
  end if;
  if e !~ '^[^@\s]+@[^@\s]+$' then raise exception 'not an email'; end if;
  -- Only one of this person's own addresses.
  if not (
    (p_kind = 'seller' and exists (select 1 from sellers s where s.id = p_person
       and (lower(btrim(coalesce(s.email, ''))) = e or e = any (select lower(btrim(x)) from unnest(coalesce(s.other_emails, '{}')) x))))
    or (p_kind = 'buyer' and (exists (select 1 from buyers b where b.id = p_person and lower(btrim(coalesce(b.email, ''))) = e)
       or exists (select 1 from buyer_emails be where be.buyer_id = p_person and be.email_key = e)))) then
    raise exception 'not their email';
  end if;
  -- The mark lands on every seller, buyer and buyer email with this address
  -- and suppresses it for the workspace. A member who may not edit buyers
  -- (any member edits sellers) cannot reach a buyer through a seller they
  -- pointed at the address: then it needs a buyer-editing role.
  if (exists (select 1 from buyers b where b.workspace_id = ws and lower(btrim(coalesce(b.email, ''))) = e)
      or exists (select 1 from buyer_emails be where be.workspace_id = ws and be.email_key = e))
     and auth.uid() is not null
     and ws not in (select public.my_role_workspace_ids('owner', 'admin', 'dispositions', 'sdr')) then
    raise exception 'This email is also on a buyer: someone who can edit buyers has to change it';
  end if;
  if p_bad then
    insert into email_suppressions (workspace_id, email, reason, note, created_by)
    values (ws, e, 'invalid', 'Marked bad on the record', auth.uid())
    on conflict (workspace_id, email) do update set reason = 'invalid', note = excluded.note
      where email_suppressions.reason not in ('hard_bounce', 'invalid', 'unsubscribe', 'complaint');
    -- Already suppressed for another reason: still mark it unsafe.
    perform public.email_mark_bad(ws, e, true);
  else
    -- A bounce or a manual suppression is lifted only where deliverability's own
    -- unsuppress allows it (owner or admin); anyone who may mark it may take an 'invalid' mark off.
    if exists (select 1 from email_suppressions x where x.workspace_id = ws and x.email = e and x.reason in ('hard_bounce', 'manual'))
       and ws not in (select public.my_role_workspace_ids('owner', 'admin')) then
      raise exception 'Only an owner or admin can clear a bounced or suppressed email';
    end if;
    delete from email_suppressions where workspace_id = ws and email = e and reason in ('hard_bounce', 'invalid', 'manual');
  end if;
end $$;

revoke all on function public.set_email_bad(text, bigint, text, boolean) from public, anon;
grant execute on function public.set_email_bad(text, bigint, text, boolean) to authenticated;

-- Numbers already marked wrong before this file say so.
update public.seller_phones set wrong_reason = 'manual' where is_wrong and wrong_reason is null;

-- Backfill: hard bounces already on file mark their addresses.
do $$
declare r record;
begin
  for r in select workspace_id, email from public.email_suppressions where reason in ('hard_bounce', 'invalid') loop
    perform public.email_mark_bad(r.workspace_id, r.email, true);
  end loop;
end $$;

-- Backfill: Talkr's call failure_class from the stored webhook payloads (any
-- event of the call that says something other than none wins, carrier first),
-- which runs the trigger above and marks the dead numbers. 178 calls on
-- 2026-11-09.
with fc as (
  select e.communication_id id,
         (array_agg(e.payload#>>'{raw,data,failure_class}'
                    order by (e.payload#>>'{raw,data,failure_class}' = 'carrier_failure') desc,
                             (e.payload#>>'{raw,data,failure_class}' = 'none') asc, e.received_at desc))[1] v
    from public.ingest_events e
   where e.source = 'talkr' and e.communication_id is not null and e.event_type like 'call.%'
     and e.payload#>>'{raw,data,failure_class}' is not null
   group by e.communication_id)
update public.communications c set failure_class = fc.v
  from fc
 where c.id = fc.id and c.failure_class is distinct from fc.v;

-- Backfill: calls already logged Wrong number mark that person's number.
do $$
declare r record;
begin
  for r in select workspace_id, seller_id, buyer_id,
                  case when direction = 'inbound' then from_phone else to_phone end theirs
             from public.communications
            where channel = 'call' and (seller_id is not null or buyer_id is not null)
              and summary ~* '^\s*wrong number(\s|$|—|-|\.)' loop
    perform public.phone_mark_wrong(r.workspace_id, case when r.seller_id is not null then 'seller' else 'buyer' end,
                                    coalesce(r.seller_id, r.buyer_id), r.theirs, 'disposition');
  end loop;
end $$;

-- call-sync's mirror (294, live body of 2026-11-09) also carries the call's
-- disposition and Talkr's failure_class / error_code. Like summary and
-- rep_id, a mirror row without them keeps what the row has.
create or replace function public.talkr_mirror_calls(p_ws bigint, p_rows jsonb, p_relink jsonb default '[]'::jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  v_written int;
  v_rel int;
begin
  with r as (
    select * from jsonb_to_recordset(coalesce(p_rows, '[]'::jsonb)) as x(
      seller_id bigint, buyer_id bigint, channel text, direction text, occurred_at timestamptz,
      from_phone text, to_phone text, body text, summary text, duration_s integer, status text,
      source_id text, talkr_user_id text, rep_id uuid, disposition text, failure_class text, error_code text)
     where x.source_id is not null
  ), upd as (
    update public.communications c set
      seller_id = r.seller_id, buyer_id = r.buyer_id, channel = r.channel, direction = r.direction,
      occurred_at = r.occurred_at, from_phone = r.from_phone, to_phone = r.to_phone, body = r.body,
      duration_s = r.duration_s, status = r.status, talkr_user_id = r.talkr_user_id,
      summary = coalesce(r.summary, c.summary), rep_id = coalesce(r.rep_id, c.rep_id),
      disposition = coalesce(r.disposition, c.disposition), failure_class = coalesce(r.failure_class, c.failure_class),
      error_code = coalesce(r.error_code, c.error_code)
      from r
     where c.workspace_id = p_ws and c.source = 'talkr' and c.source_id = r.source_id
       and (
         (c.seller_id, c.buyer_id, c.channel, c.direction, c.occurred_at, c.from_phone, c.to_phone, c.body,
          c.duration_s, c.status, c.talkr_user_id, c.summary, c.rep_id, c.disposition, c.failure_class, c.error_code)
         is distinct from
         (r.seller_id, r.buyer_id, r.channel, r.direction, r.occurred_at, r.from_phone, r.to_phone, r.body,
          r.duration_s, r.status, r.talkr_user_id, coalesce(r.summary, c.summary), coalesce(r.rep_id, c.rep_id),
          coalesce(r.disposition, c.disposition), coalesce(r.failure_class, c.failure_class), coalesce(r.error_code, c.error_code))
         -- What the line-owner trigger would credit on this update.
         or (c.rep_id is null and r.rep_id is null and r.channel in ('sms', 'call', 'voicemail') and exists (
           select 1 from public.rep_phone_numbers rp
            where rp.workspace_id = p_ws and rp.user_id is not null
              and rp.phone_e164 = public.normalize_phone(case when r.direction = 'inbound' then r.to_phone else r.from_phone end)))
       )
    returning 1
  ), ins as (
    -- Same snapshot as the update: these are the rows not there yet.
    insert into public.communications (workspace_id, seller_id, buyer_id, channel, direction, occurred_at,
      from_phone, to_phone, body, summary, duration_s, status, source, source_id, talkr_user_id, rep_id,
      disposition, failure_class, error_code)
    select p_ws, r.seller_id, r.buyer_id, r.channel, r.direction, r.occurred_at,
           r.from_phone, r.to_phone, r.body, r.summary, r.duration_s, r.status, 'talkr', r.source_id, r.talkr_user_id, r.rep_id,
           r.disposition, r.failure_class, r.error_code
      from r
     where not exists (select 1 from public.communications c
                        where c.workspace_id = p_ws and c.source = 'talkr' and c.source_id = r.source_id)
    on conflict (workspace_id, source, source_id) do nothing
    returning 1
  )
  select (select count(*) from upd) + (select count(*) from ins) into v_written;

  update public.communications c set seller_id = l.seller_id, buyer_id = l.buyer_id
    from jsonb_to_recordset(coalesce(p_relink, '[]'::jsonb)) as l(id bigint, seller_id bigint, buyer_id bigint)
   where c.id = l.id and c.workspace_id = p_ws
     and (c.seller_id, c.buyer_id) is distinct from (l.seller_id, l.buyer_id);
  get diagnostics v_rel = row_count;

  return jsonb_build_object('written', v_written, 'relinked', v_rel);
end
$function$;

-- Trigger functions are not an API.
revoke all on function public.phone_wrong_stamp() from public, anon, authenticated;
revoke all on function public.communications_bad_number() from public, anon, authenticated;
revoke all on function public.email_suppressions_bad() from public, anon, authenticated;
