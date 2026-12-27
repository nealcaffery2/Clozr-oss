-- 577: The one capability the action-plan engine lacked: bulk-audience
-- enrolment.

alter table public.action_plans
  add column if not exists audience jsonb,
  add column if not exists audience_scheduled_at timestamptz;

alter table public.action_plans drop constraint if exists action_plans_trigger_type_check;
alter table public.action_plans add constraint action_plans_trigger_type_check
  check (trigger_type in ('manual', 'stage', 'tag', 'new_lead', 'form', 'audience'));

-- ---- bulk enrol ---------------------------------------------------------------
--
-- plan-tick resolves an audience plan's list to seller ids and hands them here.
-- This enrols the ones not already on the plan through plan_enroll (migration
-- 34) — the same rows a trigger or a hand enrolment writes, idempotent per
-- record per plan — up to the room left under the plan's daily start cap
-- (settings.daily_cap, migration 377). `today` is since the current UTC day
-- start; a cap of "200 a day" lands close enough without a per-workspace zone.
-- Without a cap it still stops at 1,000 a tick, so one tick never writes a huge
-- batch; the audience re-resolves next tick and the rest follow.
create or replace function public.plan_enroll_audience(p_plan bigint, p_seller_ids bigint[])
returns integer
language plpgsql security definer
set search_path = public
as $$
declare
  v_ws bigint;
  v_cap integer;
  v_room integer;
  v_made integer := 0;
  v_today integer;
  sid bigint;
begin
  select workspace_id, nullif(settings->>'daily_cap', '')::integer into v_ws, v_cap
    from action_plans where id = p_plan and active and trigger_type = 'audience';
  if v_ws is null then return 0; end if;

  if v_cap is not null and v_cap > 0 then
    select count(*) into v_today from enrollments where plan_id = p_plan and enrolled_at >= date_trunc('day', now());
    v_room := greatest(0, v_cap - v_today);
  else
    v_room := 1000; -- shortcut: no cap still stops at 1,000 a tick; raise if a workspace needs faster bulk enrolment.
  end if;
  if v_room <= 0 then return 0; end if;

  foreach sid in array coalesce(p_seller_ids, '{}'::bigint[]) loop
    exit when v_made >= v_room;
    if plan_enroll(v_ws, p_plan, sid, null) is not null then
      v_made := v_made + 1;
    end if;
  end loop;
  return v_made;
end;
$$;

revoke execute on function public.plan_enroll_audience(bigint, bigint[]) from public, anon, authenticated;
grant execute on function public.plan_enroll_audience(bigint, bigint[]) to service_role;
