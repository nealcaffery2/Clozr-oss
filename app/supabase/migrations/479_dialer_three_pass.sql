-- 479: Power dialer: three passes, then Exhausted.

alter table public.sellers add column if not exists dial_state text not null default 'active';
alter table public.sellers add column if not exists dial_passes int not null default 0;
alter table public.sellers add column if not exists dial_last_pass_at timestamptz;
alter table public.sellers add column if not exists dial_state_at timestamptz;
alter table public.sellers add column if not exists dial_state_reason text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'sellers_dial_state_check') then
    alter table public.sellers add constraint sellers_dial_state_check check (dial_state in ('active', 'out', 'exhausted'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'sellers_dial_passes_check') then
    alter table public.sellers add constraint sellers_dial_passes_check check (dial_passes >= 0);
  end if;
end $$;

create index if not exists sellers_ws_dial_state_idx on public.sellers (workspace_id, dial_state);

create table if not exists public.dial_pass_events (
  id            bigint generated always as identity primary key,
  workspace_id  bigint not null references public.workspaces(id) on delete cascade,
  seller_id     bigint not null references public.sellers(id) on delete cascade,
  call_id       text not null,
  outcome       text not null,
  counted_pass  boolean not null default false,
  created_at    timestamptz not null default now(),
  constraint dial_pass_events_call_id_key unique (call_id)
);
create index if not exists dial_pass_events_seller_idx on public.dial_pass_events (seller_id, created_at desc);

alter table public.dial_pass_events enable row level security;
drop policy if exists dial_pass_events_read on public.dial_pass_events;
create policy dial_pass_events_read on public.dial_pass_events for select to authenticated
  using (public.is_workspace_member(workspace_id));
grant select on public.dial_pass_events to authenticated;

-- Defaults. Existing keys on settings.dialer are kept.
update public.workspaces w
   set settings = jsonb_set(
     coalesce(w.settings, '{}'::jsonb),
     '{dialer}',
     coalesce(w.settings->'dialer', '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object(
       'max_passes', coalesce(w.settings->'dialer'->'max_passes', '3'::jsonb),
       'pass_gap_hours', coalesce(w.settings->'dialer'->'pass_gap_hours', '20'::jsonb),
       'exhausted_tag', coalesce(w.settings->'dialer'->'exhausted_tag', '"Exhausted"'::jsonb),
       'final_outcomes', coalesce(w.settings->'dialer'->'final_outcomes', '["followup","appt","offer","notint","dnc","accepted","declined","nooffer"]'::jsonb),
       'allow_cold_ai_rvm', coalesce(w.settings->'dialer'->'allow_cold_ai_rvm', 'false'::jsonb),
       'line_daily_cap', coalesce(w.settings->'dialer'->'line_daily_cap', '600'::jsonb),
       'send_window_start', coalesce(w.settings->'dialer'->'send_window_start', '"09:00"'::jsonb),
       'send_window_end', coalesce(w.settings->'dialer'->'send_window_end', '"18:00"'::jsonb)
     ))
   );

-- A number we can text: mobile, not marked wrong. Imported do-not-call is ignored.
create or replace function public.phone_is_mobile(p_kind text)
returns boolean
language sql immutable as $$
  select coalesce(p_kind, '') = '' or (p_kind ~* 'mobile|cell|wireless' and p_kind !~* 'land')
$$;

create or replace function public.seller_textable_mobile(p_seller bigint)
returns text
language sql stable security definer set search_path = public as $$
  with s as (
    select phone, public.normalize_phone(phone) k from public.sellers where id = p_seller
  ),
  rows as (
    select sp.phone, sp.phone_key, sp.kind, sp.is_wrong, sp.position, sp.id
      from public.seller_phones sp where sp.seller_id = p_seller
  )
  select case
    when (select k from s) is not null
     and not coalesce((select is_wrong from rows r, s where r.phone_key = s.k limit 1), false)
     and public.phone_is_mobile(coalesce((select kind from rows r, s where r.phone_key = s.k limit 1), 'mobile'))
    then (select phone from s)
    else (
      select r.phone from rows r
       where not r.is_wrong and public.phone_is_mobile(r.kind)
       order by r.position, r.id
       limit 1
    )
  end
$$;

-- A STOP reply on this phone, email, or record. Not an imported list flag.
create or replace function public.contact_asked_to_stop(
  p_ws bigint, p_phone text, p_email text, p_seller bigint default null, p_buyer bigint default null
) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.contact_opt_outs o
     where o.workspace_id = p_ws
       and (
         (p_phone is not null and o.phone_key = public.normalize_phone(p_phone))
         or (p_email is not null and o.email = lower(btrim(p_email)))
         or (p_seller is not null and o.record_kind = 'seller' and o.record_id = p_seller)
         or (p_buyer is not null and o.record_kind = 'buyer' and o.record_id = p_buyer)
       )
  )
$$;

create or replace function public.dial_settings(p_ws bigint)
returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce((select settings->'dialer' from public.workspaces where id = p_ws), '{}'::jsonb)
$$;

-- Asked on the call not to be contacted: one opt-out row per phone and per
-- email, then every plan they are already in stops. ON CONFLICT does not
-- re-fire the trigger, so the enrollment stop is here too.
create or replace function public.dial_stop_for_dnc(p_ws bigint, p_seller bigint)
returns void
language plpgsql security definer set search_path = public as $$
declare
  s record;
  v_phone text;
  v_email text;
begin
  select phone, email into s from public.sellers where id = p_seller and workspace_id = p_ws;
  if not found then return; end if;
  v_phone := public.normalize_phone(s.phone);
  v_email := nullif(lower(btrim(coalesce(s.email, ''))), '');
  if v_phone is not null then
    insert into public.contact_opt_outs (workspace_id, phone_key, channel, said, record_kind, record_id)
    values (p_ws, v_phone, 'call', 'Asked on a call not to be contacted.', 'seller', p_seller)
    on conflict (workspace_id, phone_key) where phone_key is not null do nothing;
  end if;
  if v_email is not null then
    insert into public.contact_opt_outs (workspace_id, email, channel, said, record_kind, record_id)
    values (p_ws, v_email, 'call', 'Asked on a call not to be contacted.', 'seller', p_seller)
    on conflict (workspace_id, email) where email is not null do nothing;
  end if;
  perform public.dial_end_seller_plans(p_ws, p_seller);
end;
$$;

-- Stops action plans and the AI agent for one seller. The opt-out trigger calls
-- this too, including when the seller was already off the list.
create or replace function public.dial_end_seller_plans(p_ws bigint, p_seller bigint)
returns void
language plpgsql security definer set search_path = public as $$
begin
  with ended as (
    update public.enrollments
       set status = 'done', completed_at = now(), stopped_reason = 'opt_out'
     where workspace_id = p_ws and seller_id = p_seller and status in ('active', 'paused')
    returning id
  )
  delete from public.tasks t using ended where t.enrollment_id = ended.id and not t.done;
  update public.ai_agent_enrollments
     set status = 'stopped', stop_reason = 'opt_out', stopped_at = now(), next_action_at = null, updated_at = now()
   where workspace_id = p_ws and record_kind = 'seller' and record_id = p_seller
     and status in ('active', 'paused', 'draft');
  update public.cold_enrollments
     set status = 'stopped', stop_reason = 'opt_out', stopped_at = now()
   where workspace_id = p_ws and status = 'active'
     and email = (select lower(s.email) from public.sellers s where s.id = p_seller and s.workspace_id = p_ws and s.email is not null);
end;
$$;

-- The rotation. Members call dial_record_outcome, which checks membership and
-- then this. Tests call this directly. Idempotent on call_id: the same call
-- does not count two passes. A later final outcome on that call still takes
-- the lead off the list. A do-not-call outcome also writes contact_opt_outs.
create or replace function public.dial_apply_outcome(
  p_ws bigint, p_seller bigint, p_outcome text, p_call_id text, p_last_number boolean, p_actor uuid
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_set jsonb;
  v_max int;
  v_gap int;
  v_tag text;
  v_plan bigint;
  v_final boolean;
  v_existing public.dial_pass_events%rowtype;
  v_seller public.sellers%rowtype;
  v_count boolean := false;
  v_passes int;
  v_state text;
  v_enrolled bigint := null;
  v_reason text;
begin
  if p_call_id is null or btrim(p_call_id) = '' then
    raise exception 'call id required' using errcode = '22023';
  end if;
  select * into v_seller from public.sellers where id = p_seller and workspace_id = p_ws for update;
  if not found then raise exception 'not found' using errcode = 'P0002'; end if;

  v_set := public.dial_settings(p_ws);
  v_max := greatest(coalesce((v_set->>'max_passes')::int, 3), 1);
  v_gap := greatest(coalesce((v_set->>'pass_gap_hours')::int, 20), 0);
  v_tag := coalesce(nullif(v_set->>'exhausted_tag', ''), 'Exhausted');
  begin
    v_plan := nullif(v_set->>'exhausted_plan_id', '')::bigint;
  exception when others then v_plan := null;
  end;
  v_final := p_outcome = any (coalesce(
    (select array_agg(x) from jsonb_array_elements_text(coalesce(v_set->'final_outcomes', '["followup","appt","offer","notint","dnc","accepted","declined","nooffer"]'::jsonb)) x),
    array['followup','appt','offer','notint','dnc','accepted','declined','nooffer']
  ));
  if p_outcome = 'wrong' then v_final := coalesce(p_last_number, false); end if;

  select * into v_existing from public.dial_pass_events where call_id = p_call_id;
  if v_existing.id is not null then
    if v_existing.seller_id = p_seller and v_final and v_existing.outcome is distinct from p_outcome
       and v_seller.dial_state is distinct from 'out' then
      update public.sellers
         set dial_state = 'out', dial_state_at = now(), dial_state_reason = p_outcome
       where id = p_seller;
      update public.dial_pass_events set outcome = p_outcome where call_id = p_call_id;
      delete from public.call_queue_items where seller_id = p_seller;
      if p_outcome = 'dnc' then perform public.dial_stop_for_dnc(p_ws, p_seller); end if;
      v_seller.dial_state := 'out';
      v_seller.dial_state_reason := p_outcome;
    end if;
    return jsonb_build_object(
      'dial_state', v_seller.dial_state, 'dial_passes', v_seller.dial_passes,
      'max_passes', v_max, 'enrolled_plan', null, 'replay', true
    );
  end if;

  if v_final then
    update public.sellers
       set dial_state = 'out', dial_state_at = now(), dial_state_reason = p_outcome
     where id = p_seller;
    insert into public.dial_pass_events (workspace_id, seller_id, call_id, outcome, counted_pass)
    values (p_ws, p_seller, p_call_id, p_outcome, false);
    delete from public.call_queue_items where seller_id = p_seller;
    if p_outcome = 'dnc' then perform public.dial_stop_for_dnc(p_ws, p_seller); end if;
    return jsonb_build_object('dial_state', 'out', 'dial_passes', v_seller.dial_passes, 'max_passes', v_max, 'enrolled_plan', null);
  end if;

  if v_seller.dial_state = 'out' then
    insert into public.dial_pass_events (workspace_id, seller_id, call_id, outcome, counted_pass)
    values (p_ws, p_seller, p_call_id, p_outcome, false);
    return jsonb_build_object('dial_state', 'out', 'dial_passes', v_seller.dial_passes, 'max_passes', v_max, 'enrolled_plan', null);
  end if;

  if v_seller.dial_state = 'exhausted' then
    insert into public.dial_pass_events (workspace_id, seller_id, call_id, outcome, counted_pass)
    values (p_ws, p_seller, p_call_id, p_outcome, false);
    return jsonb_build_object('dial_state', 'exhausted', 'dial_passes', v_seller.dial_passes, 'max_passes', v_max, 'enrolled_plan', null);
  end if;

  v_passes := v_seller.dial_passes;
  if v_seller.dial_last_pass_at is null or v_seller.dial_last_pass_at <= now() - make_interval(hours => v_gap) then
    v_passes := v_passes + 1;
    v_count := true;
  end if;

  if v_count and v_passes >= v_max then
    v_state := 'exhausted';
    v_reason := 'max_passes';
    if v_plan is not null and exists (
      select 1 from public.action_plans a where a.id = v_plan and a.workspace_id = p_ws and a.active
    ) then
      v_enrolled := public.plan_enroll(p_ws, v_plan, p_seller, p_actor);
    end if;
    update public.sellers
       set dial_state = 'exhausted', dial_passes = v_passes,
           dial_last_pass_at = now(), dial_state_at = now(), dial_state_reason = v_reason,
           tags = case when coalesce(tags, '{}') @> array[v_tag] then tags else coalesce(tags, '{}') || v_tag end
     where id = p_seller;
    delete from public.call_queue_items where seller_id = p_seller;
  else
    v_state := 'active';
    update public.sellers
       set dial_passes = v_passes,
           dial_last_pass_at = case when v_count then now() else dial_last_pass_at end,
           dial_state = 'active',
           dial_state_at = case when dial_state is distinct from 'active' then now() else dial_state_at end,
           dial_state_reason = case when v_count then p_outcome else dial_state_reason end
     where id = p_seller;
  end if;

  insert into public.dial_pass_events (workspace_id, seller_id, call_id, outcome, counted_pass)
  values (p_ws, p_seller, p_call_id, p_outcome, v_count);
  return jsonb_build_object(
    'dial_state', v_state, 'dial_passes', v_passes, 'max_passes', v_max,
    'enrolled_plan', case when v_enrolled is not null then v_plan end
  );
end;
$$;

create or replace function public.dial_record_outcome(
  p_ws bigint, p_seller bigint, p_outcome text, p_call_id text, p_last_number boolean default false
) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null or not public.is_workspace_member(p_ws) then
    raise exception 'not a member' using errcode = '42501';
  end if;
  if not exists (select 1 from public.sellers s where s.id = p_seller and s.workspace_id = p_ws) then
    raise exception 'not found' using errcode = 'P0002';
  end if;
  return public.dial_apply_outcome(p_ws, p_seller, p_outcome, p_call_id, coalesce(p_last_number, false), auth.uid());
end;
$$;

create or replace function public.dial_reset_sellers(p_ids bigint[], p_actor uuid)
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  r record;
  v_plan bigint;
begin
  for r in
    select s.id, s.workspace_id, coalesce(nullif(w.settings->'dialer'->>'exhausted_tag', ''), 'Exhausted') tag,
           case when (w.settings->'dialer'->>'exhausted_plan_id') ~ '^[0-9]+$'
                then (w.settings->'dialer'->>'exhausted_plan_id')::bigint end plan
      from public.sellers s
      join public.workspaces w on w.id = s.workspace_id
     where s.id = any(p_ids)
  loop
    v_plan := r.plan;
    update public.sellers
       set dial_state = 'active', dial_passes = 0, dial_last_pass_at = null,
           dial_state_at = now(), dial_state_reason = 'back_to_rotation',
           tags = array_remove(coalesce(tags, '{}'), r.tag)
     where id = r.id;
    if v_plan is not null then
      with ended as (
        update public.enrollments
           set status = 'done', completed_at = now(), stopped_reason = 'back_to_rotation'
         where seller_id = r.id and plan_id = v_plan and status in ('active', 'paused')
        returning id
      )
      delete from public.tasks t using ended where t.enrollment_id = ended.id and not t.done;
    end if;
    n := n + 1;
  end loop;
  return n;
end;
$$;

create or replace function public.dial_back_to_rotation(p_ids bigint[])
returns integer
language plpgsql security definer set search_path = public as $$
declare
  ids bigint[];
begin
  if auth.uid() is null then raise exception 'not a member' using errcode = '42501'; end if;
  select coalesce(array_agg(s.id), '{}') into ids
    from public.sellers s
   where s.id = any(p_ids) and public.is_workspace_member(s.workspace_id);
  return public.dial_reset_sellers(ids, auth.uid());
end;
$$;

-- A STOP reply takes the seller off the list and out of every plan, including
-- ones already running. It does not use an imported DNC tag.
create or replace function public.dial_on_opt_out()
returns trigger
language plpgsql security definer set search_path = public as $$
declare
  hit record;
begin
  for hit in
    select id from public.sellers
     where workspace_id = new.workspace_id
       and (
         (new.phone_key is not null and phone_key = new.phone_key)
         or (new.email is not null and lower(email) = new.email)
         or (new.record_kind = 'seller' and new.record_id = id)
       )
  loop
    update public.sellers
       set dial_state = 'out', dial_state_at = now(), dial_state_reason = 'opt_out'
     where id = hit.id and dial_state is distinct from 'out';
    perform public.dial_end_seller_plans(new.workspace_id, hit.id);
  end loop;
  delete from public.call_queue_items q
   using public.sellers s
   where q.seller_id = s.id and s.workspace_id = new.workspace_id and s.dial_state = 'out' and s.dial_state_reason = 'opt_out'
     and (
       (new.phone_key is not null and s.phone_key = new.phone_key)
       or (new.email is not null and lower(s.email) = new.email)
       or (new.record_kind = 'seller' and new.record_id = s.id)
     );
  return new;
end;
$$;

create or replace trigger dial_on_opt_out
  after insert on public.contact_opt_outs
  for each row execute function public.dial_on_opt_out();

-- The state the database keeps, whoever writes the row.
create or replace function public.sellers_dial_state_guard()
returns trigger
language plpgsql set search_path = public as $$
begin
  if new.dial_state is null or new.dial_state not in ('active', 'out', 'exhausted') then
    new.dial_state := 'active';
  end if;
  if new.dial_passes is null or new.dial_passes < 0 then
    new.dial_passes := 0;
  end if;
  if tg_op = 'UPDATE' and new.dial_state is distinct from old.dial_state
     and new.dial_state_at is not distinct from old.dial_state_at then
    new.dial_state_at := now();
  end if;
  return new;
end;
$$;

create or replace trigger sellers_dial_state_guard
  before insert or update of dial_state, dial_passes, dial_state_at on public.sellers
  for each row execute function public.sellers_dial_state_guard();

-- Plan drops use the textable mobile, not a landline and not a wrong number.
create or replace function public.rvm_drops_seller_mobile()
returns trigger
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  -- Only a seller in this drop's workspace. seller_id is a global key, and a
  -- member can insert a drop in their own workspace.
  if new.seller_id is not null and exists (
    select 1 from public.sellers s
     where s.id = new.seller_id and s.workspace_id = new.workspace_id
  ) then
    v := public.seller_textable_mobile(new.seller_id);
    if v is not null then new.phone_e164 := v; end if;
  end if;
  return new;
end;
$$;

create or replace trigger rvm_drops_seller_mobile
  before insert on public.rvm_drops
  for each row execute function public.rvm_drops_seller_mobile();

-- A do-not-call outcome used to write only the DNC tag. Those sellers have
-- an outbound call or voicemail and no opt-out row, so the STOP backfill
-- above would leave them on the list. Import flags with no call stay.
create or replace function public.dial_backfill_called_dnc()
returns integer
language plpgsql security definer set search_path = public as $$
declare
  n integer := 0;
  s record;
begin
  for s in
    select sel.id, sel.workspace_id
      from public.sellers sel
     where exists (
       select 1 from unnest(coalesce(sel.tags, '{}')) t
        where btrim(t) ~* '^(dnc|dnd|do[[:space:]_-]?not[[:space:]_-]?(call|contact|disturb))$'
     )
       and exists (
         select 1 from public.communications c
          where c.seller_id = sel.id and c.workspace_id = sel.workspace_id
            and c.direction = 'outbound' and c.channel in ('call', 'voicemail')
       )
       and not exists (
         select 1 from public.contact_opt_outs o
          where o.workspace_id = sel.workspace_id
            and (
              (o.phone_key is not null and o.phone_key = sel.phone_key)
              or (o.email is not null and o.email = lower(sel.email))
              or (o.record_kind = 'seller' and o.record_id = sel.id)
            )
       )
  loop
    perform public.dial_stop_for_dnc(s.workspace_id, s.id);
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- People already on a STOP list leave the rotation.
update public.sellers s
   set dial_state = 'out', dial_state_at = now(), dial_state_reason = 'opt_out'
 where s.dial_state = 'active'
   and exists (
     select 1 from public.contact_opt_outs o
      where o.workspace_id = s.workspace_id
        and (
          (o.phone_key is not null and o.phone_key = s.phone_key)
          or (o.email is not null and o.email = lower(s.email))
          or (o.record_kind = 'seller' and o.record_id = s.id)
        )
   );

select public.dial_backfill_called_dnc();

-- Shared People list: Exhausted. The owner of the workspace owns the row.
insert into public.saved_views (workspace_id, user_id, screen, name, config, shared)
select w.id, w.owner_id, 'people', 'Exhausted',
       jsonb_build_object(
         'kind', 'smart-list',
         'filters', jsonb_build_object('dial', 'Exhausted'),
         'cols', jsonb_build_array('name', 'stage', 'property', 'phone', 'dial', 'passes', 'lastComm'),
         'access', '[]'::jsonb
       ),
       true
  from public.workspaces w
 where w.owner_id is not null
   and not exists (
     select 1 from public.saved_views v
      where v.workspace_id = w.id and v.screen = 'people' and v.name = 'Exhausted'
        and v.config->>'kind' = 'smart-list'
   );

revoke all on function public.phone_is_mobile(text) from public, anon, authenticated;
grant execute on function public.phone_is_mobile(text) to service_role;
revoke all on function public.seller_textable_mobile(bigint) from public, anon, authenticated;
grant execute on function public.seller_textable_mobile(bigint) to service_role;
revoke all on function public.contact_asked_to_stop(bigint, text, text, bigint, bigint) from public, anon, authenticated;
grant execute on function public.contact_asked_to_stop(bigint, text, text, bigint, bigint) to service_role;
revoke all on function public.dial_settings(bigint) from public, anon, authenticated;
revoke all on function public.dial_apply_outcome(bigint, bigint, text, text, boolean, uuid) from public, anon, authenticated;
revoke all on function public.dial_stop_for_dnc(bigint, bigint) from public, anon, authenticated;
revoke all on function public.dial_backfill_called_dnc() from public, anon, authenticated;
revoke all on function public.dial_end_seller_plans(bigint, bigint) from public, anon, authenticated;
revoke all on function public.dial_reset_sellers(bigint[], uuid) from public, anon, authenticated;
revoke all on function public.dial_record_outcome(bigint, bigint, text, text, boolean) from public, anon;
grant execute on function public.dial_record_outcome(bigint, bigint, text, text, boolean) to authenticated;
revoke all on function public.dial_back_to_rotation(bigint[]) from public, anon;
grant execute on function public.dial_back_to_rotation(bigint[]) to authenticated;
revoke all on function public.dial_on_opt_out() from public, anon, authenticated;
revoke all on function public.sellers_dial_state_guard() from public, anon, authenticated;
revoke all on function public.rvm_drops_seller_mobile() from public, anon, authenticated;

-- Revoking public does not drop the authenticated grant these functions are
-- created with. A signed-in user must not be able to call them.
do $$
begin
  if has_function_privilege('authenticated', 'public.seller_textable_mobile(bigint)', 'execute') then
    raise exception 'authenticated can still call seller_textable_mobile';
  end if;
  if has_function_privilege('authenticated', 'public.contact_asked_to_stop(bigint, text, text, bigint, bigint)', 'execute') then
    raise exception 'authenticated can still call contact_asked_to_stop';
  end if;
  if has_function_privilege('authenticated', 'public.dial_stop_for_dnc(bigint, bigint)', 'execute') then
    raise exception 'authenticated can still call dial_stop_for_dnc';
  end if;
  if has_function_privilege('authenticated', 'public.dial_backfill_called_dnc()', 'execute') then
    raise exception 'authenticated can still call dial_backfill_called_dnc';
  end if;
  if has_function_privilege('authenticated', 'public.dial_end_seller_plans(bigint, bigint)', 'execute') then
    raise exception 'authenticated can still call dial_end_seller_plans';
  end if;
end $$;

-- crm_sellers and people_page carry the rotation columns. people_page filters on dial_state.

create or replace function public.crm_sellers(p_ws bigint, p_since timestamptz default null)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
set work_mem = '32MB'
as $$
  select case
    when p_ws in (select public.my_workspace_ids()) then json_build_object(
      'ids', case when p_since is null then null else coalesce((
        select json_agg(s.id order by s.id)
          from public.sellers s
         where s.workspace_id = p_ws and s.archived_at is null), '[]'::json) end,
      'rows', coalesce(case when p_since is null then (
        select json_agg(json_strip_nulls(row_to_json(x)) order by x.created_at desc, x.id desc)
          from (
            select s.id, s.name, s.email, s.phone, s.property_address, s.asking_price, s.motivation, s.timeline,
                   s.condition, s.occupancy, s.mortgage, s.desired_close, s.decision_makers, s.intake, s.lead_stage,
                   s.stage_entered_at, s.notes_list as notes, s.source, s.created_at, s.created_by, s.property_id,
                   s.assigned_to, s.tags, s.updated_at, s.underwriter_id, s.last_touch_at, s.last_touch_channel,
                   s.dial_state, s.dial_passes, s.dial_last_pass_at, s.dial_state_reason,
                   case when s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms + s.touch_inbound > 0 then json_build_array(s.touch_calls, s.touch_answered, s.touch_texts, s.touch_emails, s.touch_rvms, s.touch_inbound) end as touches,
                   case when p.id is null then null else json_strip_nulls(json_build_object(
                     'id', p.id, 'line1', p.line1, 'city', p.city, 'state', p.state, 'zip', p.zip,
                     'beds', p.beds, 'baths', p.baths, 'sqft', p.sqft, 'year_built', p.year_built,
                     'property_type', p.property_type, 'apn', p.apn, 'lat', p.lat, 'lng', p.lng)) end as properties
              from public.sellers s
              left join public.properties p on p.id = s.property_id and p.workspace_id = p_ws
             where s.workspace_id = p_ws and s.archived_at is null
          ) x)
      else (
        select json_agg(json_strip_nulls(row_to_json(x)) order by x.created_at desc, x.id desc)
          from (
            select s.id, s.name, s.email, s.phone, s.property_address, s.asking_price, s.motivation, s.timeline,
                   s.condition, s.occupancy, s.mortgage, s.desired_close, s.decision_makers, s.intake, s.lead_stage,
                   s.stage_entered_at, s.notes_list as notes, s.source, s.created_at, s.created_by, s.property_id,
                   s.assigned_to, s.tags, s.updated_at, s.underwriter_id, s.last_touch_at, s.last_touch_channel,
                   s.dial_state, s.dial_passes, s.dial_last_pass_at, s.dial_state_reason,
                   case when s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms + s.touch_inbound > 0 then json_build_array(s.touch_calls, s.touch_answered, s.touch_texts, s.touch_emails, s.touch_rvms, s.touch_inbound) end as touches,
                   case when p.id is null then null else json_strip_nulls(json_build_object(
                     'id', p.id, 'line1', p.line1, 'city', p.city, 'state', p.state, 'zip', p.zip,
                     'beds', p.beds, 'baths', p.baths, 'sqft', p.sqft, 'year_built', p.year_built,
                     'property_type', p.property_type, 'apn', p.apn, 'lat', p.lat, 'lng', p.lng)) end as properties
              from public.sellers s
              left join public.properties p on p.id = s.property_id and p.workspace_id = p_ws
             where s.workspace_id = p_ws and s.archived_at is null
               and s.id = any (array(
                 select c.id from public.sellers c where c.workspace_id = p_ws and c.updated_at >= p_since
                 union
                 select c.id from public.sellers c
                  where c.workspace_id = p_ws and c.property_id = any (array(
                    select h.id from public.properties h where h.workspace_id = p_ws and h.updated_at >= p_since))))
          ) x) end, '[]'::json))
    else null
  end;
$$;


create or replace function public.people_page(p_ws bigint, p_filters jsonb default '{}'::jsonb, p_sort text default 'touch'::text, p_dir text default 'desc'::text, p_lim integer default 50, p_off integer default 0)
 returns jsonb
 language sql
 stable security definer
 set search_path to 'public', 'pg_temp'
as $function$
  select case when p_ws in (select public.my_workspace_ids()) then (
  with f as (
    select
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'stages') x) stages,
      p_filters->>'stage_prefix' stage_prefix,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'not_stages') x) not_stages,
      (select array_agg(x::uuid) from jsonb_array_elements_text(p_filters->'owners') x) owners,
      coalesce((p_filters->>'unassigned')::bool, false) unassigned,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'sources') x) sources,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'tags') x) tags,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'not_tags') x) not_tags,
      (select array_agg(x::bigint) from jsonb_array_elements_text(p_filters->'ids') x) ids,
      (select array_agg(x::bigint) from jsonb_array_elements_text(p_filters->'not_ids') x) not_ids,
      p_filters->>'phone' phone,
      p_filters->>'email' email,
      p_filters->>'touch' touch,
      (p_filters->>'touch_within_min')::int touch_within_min,
      (p_filters->>'touch_older_min')::int touch_older_min,
      (p_filters->>'touch_quiet_min')::int touch_quiet_min,
      (p_filters->>'created_from')::timestamptz created_from,
      (p_filters->>'created_to')::timestamptz created_to,
      (p_filters->>'due_before')::timestamptz due_before,
      (p_filters->>'closing')::bool closing,
      p_filters->>'compr' compr,
      (p_filters->>'dm')::bool dm,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'terms') x) terms,
      p_filters->>'digits' digits,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'addr_terms') x) addr_terms,
      coalesce((p_filters->>'archived')::bool, false) archived,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'stage_order') x) stage_order,
      coalesce((p_filters->>'ids_only')::bool, false) ids_only,
      coalesce((p_filters->>'near')::bool, false) near,
      (p_filters->>'touches_min')::int touches_min,
      (p_filters->>'touches_max')::int touches_max,
      p_filters->>'dial_state' dial_state
  ),
  m as (
    select s.id, s.created_at, s.last_touch_at, s.name, s.lead_stage,
           s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms touches,
           count(*) over () total
      from sellers s cross join f
      -- The search text once per seller, only when searching (offset 0 keeps
      -- the planner from copying the expression into every test below). The
      -- house's line through its key: a join on properties here made the
      -- planner nest a seq scan of it per seller.
      cross join lateral (select case when f.terms is not null then concat_ws(' ', s.name, s.phone, s.email, s.property_address, s.source, array_to_string(s.tags, ' '),
              (select concat_ws(' ', p.line1, p.city, p.state, p.zip) from properties p where p.id = s.property_id)) end raw offset 0) x
     where s.workspace_id = p_ws
       and (f.archived or s.archived_at is null)
       and (f.stages is null or s.lead_stage = any (f.stages))
       and (f.stage_prefix is null or s.lead_stage like f.stage_prefix || '%')
       and (f.not_stages is null or not (coalesce(s.lead_stage, 'Lead') = any (f.not_stages)))
       and (f.owners is null and not f.unassigned
            or s.assigned_to = any (coalesce(f.owners, '{}'::uuid[]))
            or (f.unassigned and s.assigned_to is null))
       and (f.sources is null or coalesce(s.source, 'Manual') = any (f.sources))
       and (f.tags is null or coalesce(s.tags, '{}'::text[]) && f.tags)
       and (f.not_tags is null or not (coalesce(s.tags, '{}'::text[]) && f.not_tags))
       and (f.ids is null or s.id = any (f.ids))
       and (f.not_ids is null or not (s.id = any (f.not_ids)))
       and (f.phone is null or (f.phone = 'has') = (length(regexp_replace(coalesce(s.phone, ''), '\D', '', 'g')) >= 7))
       and (f.email is null or (f.email = 'has') = (trim(coalesce(s.email, '')) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'))
       and (f.touch is null or (f.touch = 'any') = (s.last_touch_at is not null))
       and (f.touch_within_min is null or s.last_touch_at > now() - make_interval(mins => f.touch_within_min))
       and (f.touch_older_min is null or s.last_touch_at is null or s.last_touch_at < now() - make_interval(mins => f.touch_older_min))
       and (f.touch_quiet_min is null or (s.last_touch_at is not null and s.last_touch_at < now() - make_interval(mins => f.touch_quiet_min)))
       and (f.touches_min is null or s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms >= f.touches_min)
       and (f.touches_max is null or s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms <= f.touches_max)
       and (f.dial_state is null or s.dial_state = f.dial_state)
       and (f.created_from is null or s.created_at >= f.created_from)
       and (f.created_to is null or s.created_at < f.created_to)
       and (f.due_before is null or exists (
             select 1 from tasks t
              where t.seller_id = s.id and not t.done and not t.automated and t.due_at < f.due_before))
       and (f.closing is null or f.closing = exists (
             select 1 from deals b where b.seller_id = s.id and b.archived_at is null and b.close_date is not null))
       and (f.compr is null or (f.compr = 'run') = exists (
             select 1 from deals b where b.seller_id = s.id and b.archived_at is null and (b.underwriting_url is not null or b.arv is not null)))
       and (f.dm is null or f.dm = (lower(coalesce(s.source, '')) = 'deal_machine'
             or exists (select 1 from unnest(coalesce(s.tags, '{}'::text[])) tg where lower(trim(tg)) in ('dm-prospect', 'deal-machine', 'deal_machine'))))
       -- Every word as typed, in its other address spelling, with the
       -- text's apostrophes dropped, or as phone digits (migration 468). With
       -- f.near, search_terms_ok gives typos room, only on sellers that
       -- already match one word as typed.
       and (f.terms is null
            or (not f.near and not exists (
                  select 1 from unnest(f.terms) term
                   where not (x.raw ilike '%' || term || '%'
                     or (public.search_addr_alias(term) is not null and x.raw ~* ('(^|[^a-z0-9])' || public.search_addr_alias(term) || '($|[^a-z0-9])'))
                     or ((strpos(x.raw, '''') > 0 or strpos(x.raw, '’') > 0) and translate(x.raw, '''’`', '') ilike '%' || term || '%')
                     or (term ~ '^[0-9]{3,}$' and regexp_replace(coalesce(s.phone, ''), '[^0-9]', '', 'g') like '%' || term || '%'))))
            or (f.near and (cardinality(f.terms) = 1 or exists (select 1 from unnest(f.terms) term where x.raw ilike '%' || term || '%'))
                and public.search_terms_ok(x.raw, s.phone, f.terms, true)))
       -- A number search also finds a seller by any of their other numbers (seller_phones).
       and (f.digits is null or regexp_replace(coalesce(s.phone, ''), '\D', '', 'g') like '%' || f.digits || '%'
            or exists (select 1 from seller_phones sp where sp.seller_id = s.id
                        and regexp_replace(coalesce(sp.phone, ''), '\D', '', 'g') like '%' || f.digits || '%'))
       -- The Property header's filter: each word starts a word of the
       -- address, normalized like lib/list-search.ts normSearch.
       and (f.addr_terms is null or not exists (
             select 1 from unnest(f.addr_terms) term
              where ' ' || regexp_replace(regexp_replace(lower(concat_ws(' ', s.property_address,
                              (select concat_ws(' ', p.line1, p.city, p.state, p.zip) from properties p where p.id = s.property_id))),
                              '[''’`]', '', 'g'), '[^a-z0-9]+', ' ', 'g') || ' '
                    not like '% ' || term || '%'))
  ),
  pg as (
    select m.*
      from m, f
     order by
       -- A search ranks name matches first (lib/list-search.ts searchRank).
       case when f.terms is null then 0
            when lower(m.name) = array_to_string(f.terms, ' ') then 0
            when lower(m.name) like array_to_string(f.terms, ' ') || '%' then 1
            when lower(m.name) like '%' || array_to_string(f.terms, ' ') || '%' then 2
            else 4 end,
       case when p_sort = 'name' and p_dir = 'asc' then m.name end asc,
       case when p_sort = 'name' and p_dir <> 'asc' then m.name end desc,
       case when p_sort = 'stage' and p_dir = 'asc' then coalesce(array_position(f.stage_order, m.lead_stage), 9999) end asc,
       case when p_sort = 'stage' and p_dir <> 'asc' then coalesce(array_position(f.stage_order, m.lead_stage), 9999) end desc,
       case when p_sort = 'touch' and p_dir = 'asc' then m.last_touch_at end asc nulls first,
       case when p_sort = 'touch' and p_dir <> 'asc' then m.last_touch_at end desc nulls last,
       case when p_sort = 'touches' and p_dir = 'asc' then m.touches end asc,
       case when p_sort = 'touches' and p_dir <> 'asc' then m.touches end desc,
       case when p_sort in ('created', 'score') and p_dir = 'asc' then m.created_at end asc,
       case when p_sort in ('created', 'score') and p_dir <> 'asc' then m.created_at end desc,
       m.id desc
     limit case when (select ids_only from f) then null else greatest(1, least(coalesce(p_lim, 50), 500)) end
     offset case when (select ids_only from f) then 0 else greatest(0, coalesce(p_off, 0)) end
  ),
  numbered as (
    select pg.*, row_number() over () n from pg
  )
  select case
    when (select ids_only from f) then jsonb_build_object(
      'total', coalesce((select max(total) from numbered), 0),
      'ids', coalesce((select jsonb_agg(id order by n) from numbered), '[]'::jsonb))
    else jsonb_build_object(
      'total', coalesce((select max(total) from numbered), 0),
      'rows', coalesce((
        select jsonb_agg(jsonb_strip_nulls(
          jsonb_build_object(
            'id', s.id, 'name', s.name, 'email', s.email, 'phone', s.phone, 'property_address', s.property_address,
            'asking_price', s.asking_price, 'motivation', s.motivation, 'timeline', s.timeline, 'condition', s.condition,
            'occupancy', s.occupancy, 'mortgage', s.mortgage, 'desired_close', s.desired_close,
            'decision_makers', s.decision_makers, 'intake', s.intake, 'lead_stage', s.lead_stage,
            'stage_entered_at', s.stage_entered_at, 'notes', s.notes, 'source', s.source, 'created_at', s.created_at,
            'created_by', s.created_by, 'property_id', s.property_id, 'assigned_to', s.assigned_to, 'tags', s.tags,
            'updated_at', s.updated_at, 'underwriter_id', s.underwriter_id, 'archived_at', s.archived_at,
            'last_touch_at', s.last_touch_at, 'last_touch_channel', s.last_touch_channel,
            'dial_state', s.dial_state, 'dial_passes', s.dial_passes,
            'dial_last_pass_at', s.dial_last_pass_at, 'dial_state_reason', s.dial_state_reason,
            'touches', case when s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms + s.touch_inbound > 0 then jsonb_build_array(
              s.touch_calls, s.touch_answered, s.touch_texts, s.touch_emails, s.touch_rvms, s.touch_inbound) end,
            'properties', (select jsonb_build_object(
                'id', p.id, 'line1', p.line1, 'city', p.city, 'state', p.state, 'zip', p.zip,
                'beds', p.beds, 'baths', p.baths, 'sqft', p.sqft, 'year_built', p.year_built,
                'property_type', p.property_type, 'apn', p.apn, 'lat', p.lat, 'lng', p.lng)
              from properties p where p.id = s.property_id),
            'next_task', (select jsonb_build_object('title', t.title, 'due_at', t.due_at)
              from tasks t where t.seller_id = s.id and not t.done and not t.automated
              order by t.due_at asc nulls last, t.id limit 1),
            'deal', (select jsonb_build_object(
                'id', b.id, 'stage', b.stage, 'offer_amount', b.offer_amount, 'owner_id', b.owner_id, 'market', b.market,
                'hero_image_url', b.hero_image_url, 'close_date', b.close_date, 'underwriting_url', b.underwriting_url, 'arv', b.arv)
              from deals b where b.seller_id = s.id and b.archived_at is null
              order by (case when b.stage in ('Under Contract Seller', 'Ready To Market', 'Buyer Under Contract', 'In Escrow') then 3
                             when b.stage is not null and b.stage <> 'Prospect' then 2 else 1 end) desc,
                       coalesce(b.contract_date::timestamptz, b.submitted_at) desc nulls last, b.id desc
              limit 1)
          )) order by numbered.n)
          from numbered join sellers s on s.id = numbered.id), '[]'::jsonb))
  end
  from f) end;
$function$;
