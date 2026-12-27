-- 489: Property Search (off-market map search over RealEstateAPI
-- PropertySearch).

create table if not exists public.property_search_cache (
  workspace_id bigint not null references public.workspaces(id) on delete cascade,
  key          text   not null,
  kind         text   not null check (kind in ('count', 'page')),
  payload      jsonb  not null,
  fetched_at   timestamptz not null default now(),
  fetched_by   uuid,
  primary key (workspace_id, key)
);
create index if not exists property_search_cache_age on public.property_search_cache (fetched_at);
alter table public.property_search_cache enable row level security;
revoke all on public.property_search_cache from anon, authenticated;

alter table public.saved_views drop constraint if exists saved_views_screen_check;
alter table public.saved_views add constraint saved_views_screen_check
  check (screen in ('deals', 'people', 'buyers', 'property-search'));
