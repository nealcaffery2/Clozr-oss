-- 542: Team bug reports: the bug button (components/help/BugReport.tsx)
-- writes one row per report, screenshots go in the private bug-shots bucket
-- under the reporter's folder.

create table if not exists public.bug_reports (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  user_id      uuid not null default auth.uid(),
  body         text not null check (length(body) between 1 and 5000),
  screen       text check (length(screen) <= 200),
  path         text check (length(path) <= 500),
  user_agent   text check (length(user_agent) <= 400),
  shots        text[] not null default '{}',
  status       text not null default 'open' check (status in ('open', 'fixing', 'fixed', 'wontfix', 'needs_info')),
  fix_note     text,
  pr_url       text,
  updated_at   timestamptz not null default now()
);

create index if not exists bug_reports_open_idx on public.bug_reports (created_at) where status in ('open', 'fixing');

alter table public.bug_reports enable row level security;

drop policy if exists bug_reports_insert_own on public.bug_reports;
create policy bug_reports_insert_own on public.bug_reports
  for insert to authenticated with check (user_id = (select auth.uid()));

drop policy if exists bug_reports_read_own on public.bug_reports;
create policy bug_reports_read_own on public.bug_reports
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on public.bug_reports from anon;
grant insert, select on public.bug_reports to authenticated;

do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('bug-shots', 'bug-shots', false, 10485760, array['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
    on conflict (id) do nothing;
    execute 'drop policy if exists bug_shots_own_write on storage.objects';
    execute $p$create policy bug_shots_own_write on storage.objects for insert to authenticated
      with check (bucket_id = 'bug-shots' and split_part(name, '/', 1) = (select auth.uid())::text)$p$;
  end if;
end $$;

-- For the sweep: who filed it.
create or replace view public.bug_reports_open
with (security_invoker = true) as
select b.id, b.created_at, u.email, b.body, b.screen, b.path, b.user_agent, b.shots, b.status
from public.bug_reports b
left join auth.users u on u.id = b.user_id
where b.status in ('open', 'fixing')
order by b.created_at;

revoke all on public.bug_reports_open from anon, authenticated;

notify pgrst, 'reload schema';
