-- 486: voice agent flows (nodes and routes) and post-call analysis results.

create table if not exists public.voice_agent_flows (
  workspace_id bigint not null,
  agent_key    text   not null,
  name         text   not null default '',
  enabled      boolean not null default false,
  -- True once a publish has sent this flow to ElevenLabs. Only then does switching it
  -- off send an empty graph; a draft that was never live is never sent.
  published    boolean not null default false,
  updated_at   timestamptz not null default now(),
  updated_by   uuid,
  primary key (workspace_id, agent_key),
  foreign key (workspace_id, agent_key) references public.voice_agent_settings (workspace_id, agent_key) on delete cascade
);

create table if not exists public.voice_agent_flow_nodes (
  workspace_id bigint not null,
  agent_key    text   not null,
  node_key     text   not null check (node_key ~ '^[a-z][a-z0-9_]{0,39}$'),
  position     integer not null default 0,
  type         text   not null check (type in ('conversation', 'extract_variable', 'logic_split', 'function', 'sms', 'email', 'call_transfer', 'agent_transfer', 'end')),
  title        text   not null default '',
  instruction  text   not null default 'prompt' check (instruction in ('prompt', 'static')),
  body         text   not null default '',
  settings     jsonb  not null default '{}'::jsonb,
  primary key (workspace_id, agent_key, node_key),
  foreign key (workspace_id, agent_key) references public.voice_agent_flows (workspace_id, agent_key) on delete cascade
);

create table if not exists public.voice_agent_flow_routes (
  id           bigint generated always as identity primary key,
  workspace_id bigint not null,
  agent_key    text   not null,
  from_node    text   not null,
  position     integer not null default 0,
  condition    text   not null default '',
  to_node      text   not null,
  foreign key (workspace_id, agent_key, from_node) references public.voice_agent_flow_nodes (workspace_id, agent_key, node_key) on delete cascade,
  foreign key (workspace_id, agent_key, to_node)   references public.voice_agent_flow_nodes (workspace_id, agent_key, node_key) on delete cascade
);

create index if not exists voice_agent_flow_routes_from_idx on public.voice_agent_flow_routes (workspace_id, agent_key, from_node, position);
create index if not exists voice_agent_flow_routes_to_idx   on public.voice_agent_flow_routes (workspace_id, agent_key, to_node);

do $$
declare t text;
begin
  foreach t in array array['voice_agent_flows', 'voice_agent_flow_nodes', 'voice_agent_flow_routes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format(
      'create policy %I on public.%I for select to authenticated using (workspace_id in (select m.workspace_id from public.workspace_members m where m.user_id = (select auth.uid())))',
      t || '_select', t);
    execute format('revoke insert, update, delete on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Swap an agent's whole flow. p_flow is the shape _shared/voice-agent-flow.ts
-- normalizeFlow returns: { name, enabled, nodes: [{key, type, title,
-- instruction, body, settings}], routes: [{from, to, condition}] }. The edge
-- function validates it first; the checks and foreign keys here are the floor.
create or replace function public.voice_agent_flow_replace(p_ws bigint, p_agent_key text, p_flow jsonb, p_user uuid default null)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.voice_agent_flows (workspace_id, agent_key, name, enabled, updated_at, updated_by)
  values (p_ws, p_agent_key, coalesce(p_flow->>'name', ''), coalesce((p_flow->>'enabled')::boolean, false), now(), p_user)
  on conflict (workspace_id, agent_key) do update
    set name = excluded.name, enabled = excluded.enabled, updated_at = now(), updated_by = excluded.updated_by;

  -- Routes go with their nodes (on delete cascade).
  delete from public.voice_agent_flow_nodes where workspace_id = p_ws and agent_key = p_agent_key;

  insert into public.voice_agent_flow_nodes (workspace_id, agent_key, node_key, position, type, title, instruction, body, settings)
  select p_ws, p_agent_key, n.value->>'key', (n.ordinality - 1)::int, n.value->>'type', coalesce(n.value->>'title', ''),
         coalesce(n.value->>'instruction', 'prompt'), coalesce(n.value->>'body', ''), coalesce(n.value->'settings', '{}'::jsonb)
  from jsonb_array_elements(coalesce(p_flow->'nodes', '[]'::jsonb)) with ordinality as n(value, ordinality);

  insert into public.voice_agent_flow_routes (workspace_id, agent_key, from_node, position, condition, to_node)
  select p_ws, p_agent_key, r.value->>'from', (r.ordinality - 1)::int, coalesce(r.value->>'condition', ''), r.value->>'to'
  from jsonb_array_elements(coalesce(p_flow->'routes', '[]'::jsonb)) with ordinality as r(value, ordinality);
end $$;

revoke all on function public.voice_agent_flow_replace(bigint, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.voice_agent_flow_replace(bigint, text, jsonb, uuid) to service_role;

alter table public.voice_agent_versions add column if not exists flow jsonb;

alter table public.voice_agent_calls
  add column if not exists analysis         jsonb,
  add column if not exists disposition      text,
  add column if not exists interest_level   text,
  add column if not exists sales_stage      text,
  add column if not exists callback_at      timestamptz,
  add column if not exists callback_task_id bigint;

create index if not exists voice_agent_calls_disposition_idx
  on public.voice_agent_calls (workspace_id, disposition, occurred_at desc) where disposition is not null;
