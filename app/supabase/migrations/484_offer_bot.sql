-- 484: Offer Bot: priced offers to listing agents from a saved list.

create table if not exists public.offer_listings (
  id                bigint generated always as identity primary key,
  workspace_id      bigint not null references public.workspaces(id) on delete cascade,
  list_name         text   not null default 'Offers' check (char_length(list_name) between 1 and 80),
  address           text   not null check (char_length(address) between 3 and 300),
  city              text,
  state             text,
  zip               text,
  list_price        numeric,
  days_on_market    int,
  mls_number        text,
  legal_description text,
  agent_name        text,
  agent_email       text,
  agent_phone       text,
  brokerage         text,
  listing_status    text   not null default 'active',
  beds              numeric,
  baths             numeric,
  sqft              int,
  property_type     text,
  photo_url         text,
  -- Filled by the offer-bot function (Census geocoder) for pasted rows; a feed sends its own.
  lat               double precision,
  lng               double precision,
  offer_price       numeric check (offer_price is null or offer_price > 0),
  status            text   not null default 'new' check (status in ('new', 'sent', 'failed')),
  last_sent_at      timestamptz,
  source            text   not null default 'manual',
  source_id         text,
  created_by        uuid   default auth.uid(),
  created_at        timestamptz not null default now()
);
create index if not exists offer_listings_list_idx on public.offer_listings (workspace_id, list_name, created_at desc);
-- A feed row lands once per workspace; a second pull refreshes it.
create unique index if not exists offer_listings_source_uq on public.offer_listings (workspace_id, source, source_id) where source_id is not null;

alter table public.offer_listings enable row level security;
drop policy if exists offer_listings_members on public.offer_listings;
create policy offer_listings_members on public.offer_listings
  for all to authenticated
  using (workspace_id in (select public.my_workspace_ids()))
  with check (workspace_id in (select public.my_workspace_ids()));

create table if not exists public.offer_signing_profiles (
  workspace_id   bigint not null references public.workspaces(id) on delete cascade,
  user_id        uuid   not null default auth.uid(),
  buyer_entity   text   not null default '',
  default_emd    numeric check (default_emd is null or default_emd >= 0),
  signature_name text   not null default '',
  initials       text   not null default '',
  font           text   not null default 'dancing',
  signature_png  text   check (signature_png is null or char_length(signature_png) <= 400000),
  initials_png   text   check (initials_png is null or char_length(initials_png) <= 400000),
  updated_at     timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

alter table public.offer_signing_profiles enable row level security;
drop policy if exists offer_signing_profiles_own on public.offer_signing_profiles;
create policy offer_signing_profiles_own on public.offer_signing_profiles
  for all to authenticated
  using (user_id = (select auth.uid()) and workspace_id in (select public.my_workspace_ids()))
  with check (user_id = (select auth.uid()) and workspace_id in (select public.my_workspace_ids()));

create table if not exists public.offer_sends (
  id                bigint generated always as identity primary key,
  workspace_id      bigint not null references public.workspaces(id) on delete cascade,
  listing_id        bigint references public.offer_listings(id) on delete set null,
  user_id           uuid   not null,
  to_email          text   not null,
  agent_name        text,
  address           text   not null,
  offer_price       numeric not null,
  subject           text,
  status            text   not null default 'queued' check (status in ('queued', 'success', 'failed')),
  error             text,
  pdf_path          text,
  template_id       bigint,
  email_template_id bigint,
  message_id        text,
  created_at        timestamptz not null default now()
);
create index if not exists offer_sends_user_day_idx on public.offer_sends (workspace_id, user_id, created_at desc);

alter table public.offer_sends enable row level security;
drop policy if exists offer_sends_members on public.offer_sends;
create policy offer_sends_members on public.offer_sends
  for select to authenticated
  using (workspace_id in (select public.my_workspace_ids()));
