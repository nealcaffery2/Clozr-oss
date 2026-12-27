-- 460: A paused plan's tasks leave the reps' lists.

alter table public.tasks add column if not exists held boolean not null default false;
create index if not exists tasks_open_visible_idx on public.tasks (workspace_id, due_at) where not done and not held;

create or replace function public.plan_enrollment_hold_tasks()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if new.status is not distinct from old.status then return null; end if;
  if new.status = 'paused' then
    update public.tasks set held = true where enrollment_id = new.id and not done and not held;
  elsif new.status = 'active' then
    update public.tasks set held = false where enrollment_id = new.id and held;
  elsif old.status = 'paused' then
    -- A paused enrollment that ends (stopped by hand, merged, routed): its queued work goes with it.
    delete from public.tasks where enrollment_id = new.id and not done;
  end if;
  return null;
end $$;

drop trigger if exists enrollments_hold_tasks on public.enrollments;
create trigger enrollments_hold_tasks
  after update of status on public.enrollments
  for each row execute function public.plan_enrollment_hold_tasks();

-- Backfill: what is paused today is held today.
update public.tasks t set held = true
  from public.enrollments e
 where e.id = t.enrollment_id and e.status = 'paused' and not t.done and not t.held;
