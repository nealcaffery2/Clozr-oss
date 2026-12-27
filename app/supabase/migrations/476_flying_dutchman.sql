-- 476: Flying Dutchman: people we cannot reach because every number and email
-- on file is bad, parked so someone finds their corrected info (re-skip
-- trace) instead of letting them sit in a live stage or a dead end.

-- Reply-reading helpers the functions below call. is_compr_ws is true only for
-- a workspace whose settings say buyer_profile = 'compr', which a normal
-- install never sets.
create or replace function public.is_compr_ws(p_ws bigint) returns boolean
language sql stable set search_path = public as $$
  select coalesce((select settings->>'buyer_profile' = 'compr' from workspaces where id = p_ws), false)
$$;

create or replace function public.compr_reply_text(p text) returns text
language sql immutable as $$
  select regexp_replace(
           split_part(split_part(split_part(regexp_replace(coalesce(p, ''), '<[^>]+>', ' ', 'g'), '-----Original', 1), '________________', 1), E'\n>', 1),
           '\mOn [^\n]{0,200}wrote:.*$', '', 'is')
$$;

create or replace function public.compr_says_not_interested(p text) returns boolean
language sql immutable as $$
  select compr_reply_text(p) ~* (
    '(^\s*(stop|quit|unsubscribe|cancel|end|no|nope|no thanks?|i''?m not|not interested)\W*$)'
    '|\mnot interested\M|\mno thanks?\M|\munsubscribe\M|permanently stop|please stop|stop texting|stop (calling|emailing|messaging)'
    '|don''?t (text|call|contact|email)|do not (text|call|contact|email)|remove me|take me off|lose my number|wrong number'
    '|delete (my )?info|fuck off|piss off|\mi''?m good\M|\mim good on|not fit now|hard no|i don''?t think (so|i am)'
    '|cancel this service|i do that for free|step back|not a fit|no longer (interested|need)')
$$;

create or replace function public.compr_says_interested(p text) returns boolean
language sql immutable as $$
  select not compr_says_not_interested(p) and compr_reply_text(p) ~* (
    '\m(demo|i''?m interested|i may be interested|interested in (it|this|compr|a demo|learning)|set (something|a time|it) up'
    '|call me|give me a call|let''?s (talk|chat|connect)|sounds good|sign me up|how much|what does it cost|pricing'
    '|send (me )?(the |more )?(info|information|link|details))\M')
$$;

create or replace function public.compr_stage_label(p text) returns text
language sql immutable as $$
  select case p
    when 'New lead' then 'Not contacted'
    when 'Demo booked' then 'Interested' when 'Demo held' then 'Interested' when 'Invoice sent' then 'Interested' when 'Prospect' then 'Interested'
    when 'Trial started' then 'Free trial'
    when 'Closed won' then 'Paid'
    when 'Closed lost' then 'Not interested'
    when 'Churned' then 'Contacted'
    else p end
$$;

insert into public.seller_stages (label, sort, grp, deal_stage)
values ('Flying Dutchman', 365, 'other', null)
on conflict (label) do nothing;

alter table public.sellers
  add column if not exists dutchman_from text,
  add column if not exists dutchman_at timestamptz;
alter table public.buyers
  add column if not exists dutchman_from text,
  add column if not exists dutchman_at timestamptz;

-- ---------------------------------------------------------------------------
-- Is there a good number or email left?

-- An address that is not marked bad: verifier or bounce says invalid, or it is suppressed as bad.
create or replace function public.contact_email_good(p_ws bigint, p_email text, p_status text)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(btrim(p_email), '') like '%@%'
     and coalesce(p_status, '') not in ('invalid', 'disposable')
     and not exists (select 1 from email_suppressions x
                      where x.workspace_id = p_ws and x.email = lower(btrim(p_email)) and x.reason in ('hard_bounce', 'invalid'))
$$;

-- A number that is not wrong for this person and not a dead line.
create or replace function public.contact_phone_good(p_ws bigint, p_key text, p_seller bigint, p_buyer bigint)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_key is not null
     and not exists (select 1 from seller_phones sp where sp.workspace_id = p_ws and sp.phone_key = p_key and sp.is_wrong
                        and (sp.wrong_reason = 'carrier' or sp.seller_id = p_seller))
     and not exists (select 1 from buyer_phones bp where bp.workspace_id = p_ws and bp.phone_key = p_key and bp.is_wrong
                        and (bp.wrong_reason = 'carrier' or bp.buyer_id = p_buyer))
$$;

-- 'good' (something works), 'bad' (things on file, all bad), 'none' (nothing on file).
create or replace function public.seller_contact_state(p_seller bigint)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  s sellers%rowtype;
  any_on_file boolean := false;
begin
  select * into s from sellers where id = p_seller;
  if not found then return 'none'; end if;
  if s.phone_key is not null then
    any_on_file := true;
    if contact_phone_good(s.workspace_id, s.phone_key, s.id, null) then return 'good'; end if;
  end if;
  if exists (select 1 from seller_phones sp where sp.seller_id = s.id) then
    any_on_file := true;
    if exists (select 1 from seller_phones sp where sp.seller_id = s.id
                and contact_phone_good(s.workspace_id, sp.phone_key, s.id, null)) then return 'good'; end if;
  end if;
  if coalesce(btrim(s.email), '') <> '' then
    any_on_file := true;
    if contact_email_good(s.workspace_id, s.email, s.email_status) then return 'good'; end if;
  end if;
  if coalesce(array_length(s.other_emails, 1), 0) > 0 then
    any_on_file := true;
    if exists (select 1 from unnest(s.other_emails) e where contact_email_good(s.workspace_id, e, null)) then return 'good'; end if;
  end if;
  return case when any_on_file then 'bad' else 'none' end;
end $$;

create or replace function public.buyer_contact_state(p_buyer bigint)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  b buyers%rowtype;
  any_on_file boolean := false;
begin
  select * into b from buyers where id = p_buyer;
  if not found then return 'none'; end if;
  if b.phone_key is not null then
    any_on_file := true;
    if contact_phone_good(b.workspace_id, b.phone_key, null, b.id) then return 'good'; end if;
  end if;
  if exists (select 1 from buyer_phones bp where bp.buyer_id = b.id) then
    any_on_file := true;
    if exists (select 1 from buyer_phones bp where bp.buyer_id = b.id
                and contact_phone_good(b.workspace_id, bp.phone_key, null, b.id)) then return 'good'; end if;
  end if;
  if coalesce(btrim(b.email), '') <> '' then
    any_on_file := true;
    if contact_email_good(b.workspace_id, b.email, b.email_status) then return 'good'; end if;
  end if;
  if exists (select 1 from buyer_emails be where be.buyer_id = b.id) then
    any_on_file := true;
    if exists (select 1 from buyer_emails be where be.buyer_id = b.id
                and contact_email_good(b.workspace_id, be.email, be.email_status)) then return 'good'; end if;
  end if;
  return case when any_on_file then 'bad' else 'none' end;
end $$;

revoke all on function public.contact_email_good(bigint, text, text) from public, anon, authenticated;
revoke all on function public.contact_phone_good(bigint, text, bigint, bigint) from public, anon, authenticated;
revoke all on function public.seller_contact_state(bigint) from public, anon, authenticated;
revoke all on function public.buyer_contact_state(bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Move in or out. p_added: the change could have added a good contact (only
-- then may someone come back out); otherwise it can only take one away.

create or replace function public.dutchman_open_buyer_status(p_ws bigint, p_status text)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select case when is_compr_ws(p_ws) then coalesce(p_status, '') in ('Not contacted', 'Contacted', 'Interested')
              else lower(coalesce(p_status, 'active')) in ('prospect', 'active', 'contacted', 'qualified') end
$$;

create or replace function public.dutchman_check(p_kind text, p_id bigint, p_added boolean)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  st text;
  cur text;
  ws bigint;
  gone boolean;
begin
  if p_id is null then return; end if;
  if p_kind = 'seller' then
    select s.lead_stage, s.workspace_id, s.archived_at is not null into cur, ws, gone from sellers s where s.id = p_id;
    if not found or gone then return; end if;
    if cur = 'Flying Dutchman' then
      if p_added and seller_contact_state(p_id) = 'good' then
        update sellers set lead_stage = coalesce(nullif(dutchman_from, 'Flying Dutchman'), 'Lead') where id = p_id;
      end if;
    elsif exists (select 1 from seller_stages g where g.label = cur and g.grp in ('lead', 'working', 'offer'))
          and seller_contact_state(p_id) = 'bad' then
      update sellers set lead_stage = 'Flying Dutchman' where id = p_id;
    end if;
  else
    select b.status, b.workspace_id, (b.archived_at is not null or b.blacklisted_at is not null) into cur, ws, gone
      from buyers b where b.id = p_id;
    if not found or gone then return; end if;
    if cur = 'Flying Dutchman' then
      if p_added and buyer_contact_state(p_id) = 'good' then
        update buyers set status = coalesce(nullif(dutchman_from, 'Flying Dutchman'),
                                            case when is_compr_ws(ws) then 'Not contacted' else 'Prospect' end)
         where id = p_id;
      end if;
    elsif dutchman_open_buyer_status(ws, cur) and buyer_contact_state(p_id) = 'bad' then
      update buyers set status = 'Flying Dutchman' where id = p_id;
    end if;
  end if;
end $$;

revoke all on function public.dutchman_check(text, bigint, boolean) from public, anon, authenticated;

-- Remember where they came from, whoever moves them (the check, a rep, the call outcome).
create or replace function public.sellers_dutchman_track()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.lead_stage = 'Flying Dutchman' and old.lead_stage is distinct from 'Flying Dutchman' then
    new.dutchman_from := old.lead_stage;
    new.dutchman_at := now();
  elsif old.lead_stage = 'Flying Dutchman' and new.lead_stage is distinct from 'Flying Dutchman' then
    new.dutchman_from := null;
    new.dutchman_at := null;
  end if;
  return new;
end $$;
-- Named to run after sellers_stage_before (triggers fire by name), which normalizes the label.
drop trigger if exists sellers_stage_dutchman on public.sellers;
drop trigger if exists stage_dutchman_track on public.sellers;
create trigger stage_dutchman_track before update of lead_stage on public.sellers
  for each row execute function public.sellers_dutchman_track();

create or replace function public.buyers_dutchman_track()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.status = 'Flying Dutchman' and old.status is distinct from 'Flying Dutchman' then
    new.dutchman_from := old.status;
    new.dutchman_at := now();
  elsif old.status = 'Flying Dutchman' and new.status is distinct from 'Flying Dutchman' then
    new.dutchman_from := null;
    new.dutchman_at := null;
  end if;
  return new;
end $$;
-- Named to run after compr_buyer_stage_guard (triggers fire by name), which may still change the status.
drop trigger if exists stage_dutchman_track on public.buyers;
drop trigger if exists buyers_stage_dutchman on public.buyers;
create trigger stage_dutchman_track before update of status on public.buyers
  for each row execute function public.buyers_dutchman_track();

-- 417's guard keeps Compr on its stage list; Flying Dutchman joins it.
create or replace function public.compr_buyer_stage_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  paid  boolean := coalesce(new.tags, '{}') @> array['compr-paid'] and not coalesce(new.tags, '{}') @> array['compr-free-trial'];
  trial boolean := coalesce(new.tags, '{}') @> array['compr-free-trial'];
begin
  if not is_compr_ws(new.workspace_id) then return new; end if;
  if new.status is distinct from 'Flying Dutchman' then
    new.status := coalesce(nullif(compr_stage_label(new.status), ''), 'Not contacted');
  end if;
  if new.status not in ('Not contacted', 'Contacted', 'Interested', 'Not interested', 'Free trial', 'Paid', 'Flying Dutchman') then
    new.status := 'Not contacted';
  end if;
  if tg_op = 'INSERT' or new.tags is distinct from old.tags then
    if paid then new.status := 'Paid';
    elsif trial and new.status <> 'Paid' then new.status := 'Free trial';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Entering: off every plan, the agent and cold email (417's cleanup, minus
-- the same-person spread: one person's dead number says nothing about another row).

create or replace function public.dutchman_enter_cleanup(p_kind text, p_id bigint, p_ws bigint, p_email text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  with ended as (
    update enrollments set status = 'done', completed_at = now(), stopped_reason = 'flying_dutchman'
     where status in ('active', 'paused')
       and ((p_kind = 'seller' and seller_id = p_id) or (p_kind = 'buyer' and buyer_id = p_id))
    returning id
  )
  delete from tasks t using ended where t.enrollment_id = ended.id and not t.done;
  update ai_agent_enrollments set status = 'stopped', stop_reason = 'flying_dutchman', stopped_at = now(), next_action_at = null, updated_at = now()
   where workspace_id = p_ws and record_kind = p_kind and record_id = p_id and status in ('active', 'paused', 'draft');
  if p_kind = 'buyer' then
    update cold_enrollments set status = 'stopped', stop_reason = 'No good number or email left.', stopped_at = now()
     where workspace_id = p_ws and status = 'active' and buyer_id = p_id;
  end if;
  if coalesce(p_email, '') <> '' then
    update cold_enrollments set status = 'stopped', stop_reason = 'No good number or email left.', stopped_at = now()
     where workspace_id = p_ws and status = 'active' and lower(email) = lower(p_email);
  end if;
end $$;

revoke all on function public.dutchman_enter_cleanup(text, bigint, bigint, text) from public, anon, authenticated;

create or replace function public.sellers_dutchman_enter()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.lead_stage = 'Flying Dutchman' and old.lead_stage is distinct from 'Flying Dutchman' then
    perform dutchman_enter_cleanup('seller', new.id, new.workspace_id, new.email);
  end if;
  return null;
end $$;
drop trigger if exists sellers_dutchman_enter on public.sellers;
create trigger sellers_dutchman_enter after update of lead_stage on public.sellers
  for each row execute function public.sellers_dutchman_enter();

create or replace function public.buyers_dutchman_enter()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.status = 'Flying Dutchman' and old.status is distinct from 'Flying Dutchman' then
    perform dutchman_enter_cleanup('buyer', new.id, new.workspace_id, new.email);
  end if;
  return null;
end $$;
drop trigger if exists buyers_dutchman_enter on public.buyers;
create trigger buyers_dutchman_enter after update of status on public.buyers
  for each row execute function public.buyers_dutchman_enter();

-- No plan takes a Flying Dutchman; 417's Compr Not interested rule stays.
create or replace function public.compr_enroll_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.buyer_id is not null and exists (
       select 1 from buyers b where b.id = new.buyer_id
          and (b.status = 'Flying Dutchman' or (b.status = 'Not interested' and is_compr_ws(b.workspace_id)))) then
    return null;
  end if;
  if new.seller_id is not null and exists (select 1 from sellers s where s.id = new.seller_id and s.lead_stage = 'Flying Dutchman') then
    return null;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- What sets the check off.

create or replace function public.sellers_contact_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform dutchman_check('seller', new.id,
    (new.phone_key is not null and new.phone_key is distinct from old.phone_key)
    or (coalesce(new.email, '') <> '' and lower(new.email) is distinct from lower(old.email))
    or (coalesce(old.email_status, '') in ('invalid', 'disposable') and coalesce(new.email_status, '') not in ('invalid', 'disposable'))
    or (coalesce(array_length(new.other_emails, 1), 0) > coalesce(array_length(old.other_emails, 1), 0)));
  return null;
end $$;
drop trigger if exists sellers_contact_changed on public.sellers;
create trigger sellers_contact_changed after update of phone, email, email_status, other_emails on public.sellers
  for each row
  when (new.phone is distinct from old.phone or new.email is distinct from old.email
        or new.email_status is distinct from old.email_status or new.other_emails is distinct from old.other_emails)
  execute function public.sellers_contact_changed();

create or replace function public.buyers_contact_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  perform dutchman_check('buyer', new.id,
    (new.phone_key is not null and new.phone_key is distinct from old.phone_key)
    or (coalesce(new.email, '') <> '' and lower(new.email) is distinct from lower(old.email))
    or (coalesce(old.email_status, '') in ('invalid', 'disposable') and coalesce(new.email_status, '') not in ('invalid', 'disposable')));
  return null;
end $$;
drop trigger if exists buyers_contact_changed on public.buyers;
create trigger buyers_contact_changed after update of phone, email, email_status on public.buyers
  for each row
  when (new.phone is distinct from old.phone or new.email is distinct from old.email or new.email_status is distinct from old.email_status)
  execute function public.buyers_contact_changed();

-- seller_phones / buyer_phones: a row added or un-flagged can bring someone
-- back; a row flagged or removed can send them in. A carrier flag lands on
-- every row with the number, so each owner is checked.
create or replace function public.phones_contact_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  kind text := case when tg_table_name = 'seller_phones' then 'seller' else 'buyer' end;
  pid bigint;
  oid bigint;
begin
  -- One function for both tables, so the owner column is read by name (a record has no field the other table has).
  if tg_op = 'DELETE' then
    oid := (to_jsonb(old) ->> (kind || '_id'))::bigint;
    perform dutchman_check(kind, oid, false);
    return null;
  end if;
  pid := (to_jsonb(new) ->> (kind || '_id'))::bigint;
  if tg_op = 'INSERT' then
    perform dutchman_check(kind, pid, not new.is_wrong);
  else
    perform dutchman_check(kind, pid, (old.is_wrong and not new.is_wrong) or (new.phone_key is distinct from old.phone_key and not new.is_wrong));
  end if;
  return null;
end $$;
drop trigger if exists seller_phones_contact_changed on public.seller_phones;
create trigger seller_phones_contact_changed after insert or delete or update of is_wrong, phone on public.seller_phones
  for each row execute function public.phones_contact_changed();
drop trigger if exists buyer_phones_contact_changed on public.buyer_phones;
create trigger buyer_phones_contact_changed after insert or delete or update of is_wrong, phone on public.buyer_phones
  for each row execute function public.phones_contact_changed();

create or replace function public.buyer_emails_contact_changed()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'DELETE' then
    perform dutchman_check('buyer', old.buyer_id, false);
  elsif tg_op = 'INSERT' then
    perform dutchman_check('buyer', new.buyer_id, true);
  else
    perform dutchman_check('buyer', new.buyer_id,
      new.email_key is distinct from old.email_key
      or (coalesce(old.email_status, '') in ('invalid', 'disposable') and coalesce(new.email_status, '') not in ('invalid', 'disposable')));
  end if;
  return null;
end $$;
drop trigger if exists buyer_emails_contact_changed on public.buyer_emails;
create trigger buyer_emails_contact_changed after insert or delete or update of email, email_status on public.buyer_emails
  for each row execute function public.buyer_emails_contact_changed();

-- A suppression taken away (an email marked good again) can bring someone back.
create or replace function public.email_suppressions_dutchman()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare r record;
begin
  if old.reason not in ('hard_bounce', 'invalid') then return null; end if;
  for r in select id from sellers where workspace_id = old.workspace_id and lower(email) = old.email and lead_stage = 'Flying Dutchman' loop
    perform dutchman_check('seller', r.id, true);
  end loop;
  for r in select id from buyers where workspace_id = old.workspace_id and lower(email) = old.email and status = 'Flying Dutchman' loop
    perform dutchman_check('buyer', r.id, true);
  end loop;
  return null;
end $$;
drop trigger if exists email_suppressions_dutchman on public.email_suppressions;
create trigger email_suppressions_dutchman after delete on public.email_suppressions
  for each row execute function public.email_suppressions_dutchman();

-- ---------------------------------------------------------------------------
-- Compr: a call that says wrong number marks that number (and may park them
-- here) instead of calling them Not interested. Everything else as 417/422.

create or replace function public.compr_comm_stage()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  cur text;
  said text := coalesce(new.body, '') || ' ' || case when new.channel = 'call' then coalesce(new.summary, '') || ' ' || coalesce(new.ai_notes::text, '') else '' end;
begin
  if new.buyer_id is null or not is_compr_ws(new.workspace_id) then return new; end if;
  select status into cur from buyers where id = new.buyer_id;
  if cur is null or cur in ('Paid', 'Free trial', 'Not interested') then return new; end if;
  if new.direction = 'inbound' and new.channel in ('sms', 'email') and compr_says_not_interested(new.body)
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
$$;

-- Trigger functions are not an API.
revoke all on function public.sellers_dutchman_track() from public, anon, authenticated;
revoke all on function public.buyers_dutchman_track() from public, anon, authenticated;
revoke all on function public.sellers_dutchman_enter() from public, anon, authenticated;
revoke all on function public.buyers_dutchman_enter() from public, anon, authenticated;
revoke all on function public.sellers_contact_changed() from public, anon, authenticated;
revoke all on function public.buyers_contact_changed() from public, anon, authenticated;
revoke all on function public.phones_contact_changed() from public, anon, authenticated;
revoke all on function public.buyer_emails_contact_changed() from public, anon, authenticated;
revoke all on function public.email_suppressions_dutchman() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Backfill: people with something bad on file and nothing good.
do $$
declare r record;
begin
  for r in
    select distinct seller_id id from public.seller_phones where is_wrong
    union select s.id from public.sellers s
     where coalesce(s.email_status, '') in ('invalid', 'disposable')
        or exists (select 1 from public.email_suppressions x
                    where x.workspace_id = s.workspace_id and x.email = lower(btrim(s.email)) and x.reason in ('hard_bounce', 'invalid'))
  loop
    perform public.dutchman_check('seller', r.id, false);
  end loop;
  for r in
    select distinct buyer_id id from public.buyer_phones where is_wrong
    union select b.id from public.buyers b
     where b.email is not null and (coalesce(b.email_status, '') in ('invalid', 'disposable')
        or exists (select 1 from public.email_suppressions x
                    where x.workspace_id = b.workspace_id and x.email = lower(btrim(b.email)) and x.reason in ('hard_bounce', 'invalid')))
  loop
    perform public.dutchman_check('buyer', r.id, false);
  end loop;
end $$;
