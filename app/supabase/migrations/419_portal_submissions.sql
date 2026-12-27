-- 419: partner submission runs, one row per source.
--
-- portal_runs: one row per source per run of the portal-submissions function
-- (found, new, already in CLOZR, deduped, failed, error, dry run, and the
-- per-address lines in details). Members of the workspace read; only the
-- service role writes.
--
-- The importer that filled this table is not part of the open-source release,
-- so nothing is scheduled here. Safe to re-run.

create table if not exists public.portal_runs (
  id           bigint generated always as identity primary key,
  workspace_id bigint not null references public.workspaces(id) on delete cascade,
  started_at   timestamptz not null default now(),
  source       text not null,
  found        integer not null default 0,
  new          integer not null default 0,
  existing     integer not null default 0,
  deduped      integer not null default 0,
  failed       integer not null default 0,
  error        text,
  dry_run      boolean not null default true,
  details      jsonb not null default '{}'::jsonb
);
create index if not exists portal_runs_ws_started_idx on public.portal_runs (workspace_id, started_at desc);

alter table public.portal_runs enable row level security;
drop policy if exists portal_runs_select on public.portal_runs;
create policy portal_runs_select on public.portal_runs
  for select to authenticated
  using (
    workspace_id in (
      select m.workspace_id from public.workspace_members m where m.user_id = (select auth.uid())
    )
  );
revoke insert, update, delete on public.portal_runs from anon, authenticated;
grant select on public.portal_runs to authenticated;


select cron.unschedule('clozr-portal-submissions') where exists (select 1 from cron.job where jobname = 'clozr-portal-submissions');
