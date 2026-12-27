-- 550: Personal API keys: hashed, expiring member credentials for the API and MCP.

create table if not exists public.personal_api_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null check (length(label) between 1 and 80),
  key_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now() + interval '90 days'),
  revoked_at timestamptz
);

create index if not exists personal_api_keys_user_id on public.personal_api_keys (user_id);

alter table public.personal_api_keys enable row level security;
revoke all on public.personal_api_keys from public, anon, authenticated;

create table if not exists public.personal_api_access (
  user_id uuid primary key references auth.users(id) on delete cascade
);

alter table public.personal_api_access enable row level security;
revoke all on public.personal_api_access from public, anon, authenticated;
