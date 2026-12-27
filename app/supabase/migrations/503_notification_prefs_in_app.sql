-- 503: A person can turn a kind of in-app alert off for good, not only mute
-- it for an hour from the bell.

create or replace function public.notifications_skip_turned_off()
returns trigger
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
begin
  if exists (
    select 1 from public.notification_preferences p
    where p.workspace_id = new.workspace_id and p.user_id = new.user_id
      and p.category = new.category and p.in_app = false
  ) then return null; end if;
  return new;
end $$;

drop trigger if exists notifications_skip_turned_off on public.notifications;
create trigger notifications_skip_turned_off
  before insert on public.notifications
  for each row
  when (new.user_id is not null and new.category is not null)
  execute function public.notifications_skip_turned_off();
