-- 545: Merge duplicate vendors.

alter table public.vendors add column if not exists merged_into_id bigint;

create table if not exists public.vendor_merge_log (
  id            bigserial primary key,
  workspace_id  bigint not null,
  canonical_id  bigint not null,
  absorbed_ids  bigint[] not null,
  reason        text,
  moved         jsonb not null default '[]',   -- [{table, column, pk, from, ids[]}]
  skipped       jsonb not null default '[]',   -- rows left on an absorbed vendor (unique collision)
  before_state  jsonb not null,                -- filled column names, old tags/markets/flags, absorbed status
  merged_by     uuid default auth.uid(),
  merged_at     timestamptz not null default now(),
  undone_at     timestamptz
);
create index if not exists vendor_merge_log_ws_idx on public.vendor_merge_log (workspace_id, merged_at desc);
alter table public.vendor_merge_log enable row level security;
drop policy if exists vendor_merge_log_read on public.vendor_merge_log;
create policy vendor_merge_log_read on public.vendor_merge_log for select to authenticated
  using (workspace_id in (select public.my_workspace_ids()));

-- App callers must be an owner or admin of the workspace; service role (no auth.uid()) passes.
create or replace function public.vendor_admin_guard(p_ws bigint) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not exists (
    select 1 from public.workspace_members m
     where m.workspace_id = p_ws and m.user_id = auth.uid() and m.role in ('owner', 'admin')) then
    raise exception 'only a workspace owner or admin can merge vendors' using errcode = '42501';
  end if;
end $$;

-- Columns copied onto the canonical vendor when it has none.
create or replace function public.vendor_merge_fill_cols() returns text[]
language sql immutable as $$
  select array['contact_name', 'email', 'phone', 'city', 'state', 'office_address', 'website', 'submission_url', 'title']
$$;

create or replace function public.vendor_merge(p_ws bigint, p_canonical bigint, p_absorb bigint[], p_reason text default null)
returns bigint
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  ids      bigint[] := array(select distinct x from unnest(p_absorb) x where x is not null and x <> p_canonical);
  fk       record;
  pkcol    text;
  newpk    text;
  vid      bigint;
  r        record;
  moved    jsonb := '[]';
  skipped  jsonb := '[]';
  filled   text[] := '{}';
  c        text;
  val      text;
  canon    public.vendors;
  absorbed jsonb;
  log_id   bigint;
begin
  perform public.vendor_admin_guard(p_ws);
  if coalesce(array_length(ids, 1), 0) = 0 then raise exception 'nothing to merge'; end if;
  select * into canon from public.vendors where id = p_canonical and workspace_id = p_ws for update;
  if canon.id is null or coalesce(canon.status, '') = 'archived' then
    raise exception 'canonical vendor % is not a live vendor in workspace %', p_canonical, p_ws;
  end if;
  if (select count(*) from public.vendors where id = any(ids) and workspace_id = p_ws and merged_into_id is null) <> array_length(ids, 1) then
    raise exception 'every absorbed vendor must be in workspace % and not already merged', p_ws;
  end if;
  perform 1 from public.vendors where id = any(ids) for update;

  select jsonb_agg(jsonb_build_object('id', id, 'status', status, 'is_main_poc', is_main_poc) order by id)
    into absorbed from public.vendors where id = any(ids);

  -- 1 · Repoint every single-column foreign key to vendors.
  for fk in
    select c.conrelid::regclass as tbl, a.attname as col, c.conrelid as relid
      from pg_constraint c
      join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.vendors'::regclass
       and array_length(c.conkey, 1) = 1 and c.conrelid <> 'public.vendors'::regclass
  loop
    select string_agg(quote_ident(pa.attname), ' || '','' || ') into pkcol
      from pg_index i join pg_attribute pa on pa.attrelid = i.indrelid and pa.attnum = any(i.indkey)
     where i.indrelid = fk.relid and i.indisprimary;
    pkcol := coalesce(pkcol, 'ctid');
    foreach vid in array ids loop
      -- ponytail: row by row so every moved and every colliding row is logged; vendors have hundreds of rows, not millions.
      for r in execute format('select (%s)::text as pk from %s where %I = $1', pkcol, fk.tbl, fk.col) using vid loop
        begin
          -- The new key is logged: a keyless table's ctid changes on update.
          execute format('update %s set %I = $1 where (%s)::text = $2 and %I = $3 returning (%s)::text', fk.tbl, fk.col, pkcol, fk.col, pkcol)
            into newpk using p_canonical, r.pk, vid;
          moved := moved || jsonb_build_object('table', fk.tbl::text, 'column', fk.col, 'from', vid, 'pk', newpk);
        exception when unique_violation then
          skipped := skipped || jsonb_build_object('table', fk.tbl::text, 'column', fk.col, 'from', vid, 'pk', r.pk);
        end;
      end loop;
    end loop;
  end loop;

  -- 2 · Fill blanks on the canonical vendor (most deal parties first, then oldest).
  foreach c in array public.vendor_merge_fill_cols() loop
    execute format('select nullif(btrim(%I), '''') from public.vendors where id = $1', c) into val using p_canonical;
    continue when val is not null;
    execute format(
      'select x.%1$I from public.vendors x where x.id = any($1) and nullif(btrim(x.%1$I), '''') is not null
        order by (select count(*) from public.deal_parties p where p.vendor_id = x.id) desc, x.created_at, x.id limit 1', c)
      into val using ids;
    if val is not null then
      execute format('update public.vendors set %I = $1 where id = $2', c) using val, p_canonical;
      filled := filled || c;
    end if;
  end loop;
  update public.vendors v set
    tags    = array(select distinct t from unnest(v.tags || (select coalesce(array_agg(t2), '{}') from public.vendors x, unnest(x.tags) t2 where x.id = any(ids))) t where t is not null),
    markets = array(select distinct m from unnest(v.markets || (select coalesce(array_agg(m2), '{}') from public.vendors x, unnest(x.markets) m2 where x.id = any(ids))) m where m is not null),
    service_type = case when coalesce(v.service_type, 'Other') = 'Other'
                        then coalesce((select x.service_type from public.vendors x where x.id = any(ids) and coalesce(x.service_type, 'Other') <> 'Other' order by x.id limit 1), v.service_type)
                        else v.service_type end
   where v.id = p_canonical;

  -- 3 · Archive the absorbed rows. The main-contact flag moves to the canonical vendor.
  update public.vendors set status = 'archived', merged_into_id = p_canonical, is_main_poc = false where id = any(ids);
  if exists (select 1 from jsonb_array_elements(absorbed) e where (e->>'is_main_poc')::boolean) and not canon.is_main_poc then
    begin
      update public.vendors set is_main_poc = true where id = p_canonical;
    exception when unique_violation then null;  -- another live main contact already holds the slot
    end;
  end if;

  insert into public.vendor_merge_log (workspace_id, canonical_id, absorbed_ids, reason, moved, skipped, before_state)
  values (p_ws, p_canonical, ids, p_reason, moved, skipped, jsonb_build_object(
    'filled', to_jsonb(filled), 'tags', to_jsonb(canon.tags), 'markets', to_jsonb(canon.markets),
    'service_type', canon.service_type, 'is_main_poc', canon.is_main_poc, 'absorbed', absorbed))
  returning id into log_id;
  return log_id;
end $$;

create or replace function public.vendor_merge_undo(p_log bigint) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l  public.vendor_merge_log;
  m  jsonb;
  pk text;
  c  text;
begin
  select * into l from public.vendor_merge_log where id = p_log for update;
  if l.id is null then raise exception 'no vendor merge %', p_log; end if;
  if l.undone_at is not null then raise exception 'vendor merge % was already undone', p_log; end if;
  perform public.vendor_admin_guard(l.workspace_id);

  for m in select * from jsonb_array_elements(l.moved) loop
    select coalesce(string_agg(quote_ident(pa.attname), ' || '','' || '), 'ctid') into pk
      from pg_index i join pg_attribute pa on pa.attrelid = i.indrelid and pa.attnum = any(i.indkey)
     where i.indrelid = (m->>'table')::regclass and i.indisprimary;
    execute format('update %s set %I = $1 where (%s)::text = $2 and %I = $3', m->>'table', m->>'column', pk, m->>'column')
      using (m->>'from')::bigint, m->>'pk', l.canonical_id;
  end loop;

  update public.vendors v set status = e->>'status', merged_into_id = null, is_main_poc = coalesce((e->>'is_main_poc')::boolean, false)
    from jsonb_array_elements(l.before_state->'absorbed') e
   where v.id = (e->>'id')::bigint and v.merged_into_id = l.canonical_id;

  for c in select jsonb_array_elements_text(l.before_state->'filled') loop
    execute format('update public.vendors set %I = null where id = $1', c) using l.canonical_id;
  end loop;
  update public.vendors set
    tags = array(select jsonb_array_elements_text(coalesce(l.before_state->'tags', '[]'))),
    markets = array(select jsonb_array_elements_text(coalesce(l.before_state->'markets', '[]'))),
    service_type = l.before_state->>'service_type',
    is_main_poc = coalesce((l.before_state->>'is_main_poc')::boolean, false)
   where id = l.canonical_id;

  update public.vendor_merge_log set undone_at = now() where id = p_log;
end $$;

-- Duplicate groups. Names only: no contact values leave this function.
create or replace function public.vendor_dedupe_groups(p_ws bigint)
returns table (name text, vendor_ids bigint[], canonical_id bigint, deal_parties bigint, review text)
language sql stable security definer set search_path = public, pg_temp as $$
  with v as (
    select v.id, v.business_name, v.service_type, v.created_at,
           public.wholesaler_name_key(v.business_name) as nk,
           nullif(lower(regexp_replace(btrim(coalesce(v.contact_name, '')), '\s+', ' ', 'g')), '') as who,
           nullif(lower(btrim(v.email)), '') as em,
           public.wholesaler_mail_domain(v.email) as dom,
           (select count(*) from public.deal_parties p where p.vendor_id = v.id) as dp
      from public.vendors v
     where v.workspace_id = p_ws and coalesce(v.status, '') <> 'archived' and v.merged_into_id is null
       and v.service_type is distinct from 'Realtor' and v.source is distinct from 'dispogenius-free-agents'
  ), k as (
    -- Placeholder names are the 502 list plus bare role words.
    select * from v where length(v.nk) >= 5
       and v.nk not in ('unknown', 'wholesaler', 'none', 'n a', 'na', 'test', 'seller', 'owner',
                        'attorney', 'title', 'title company', 'realtor', 'lender', 'buyer', 'investor')
  ), p as (select * from k)
  select min(p.business_name),
         array_agg(p.id order by (p.service_type = 'Wholesaler') desc nulls last, p.dp desc, p.created_at, p.id),
         (array_agg(p.id order by (p.service_type = 'Wholesaler') desc nulls last, p.dp desc, p.created_at, p.id))[1],
         sum(p.dp)::bigint,
         case when count(distinct p.dom) > 1 then 'two company email domains'
              when count(distinct p.service_type) filter (where coalesce(p.service_type, 'Other') <> 'Other') > 1 then 'two vendor types'
         end
    from p
   group by p.nk
  having count(*) > 1
$$;

create or replace function public.vendor_dedupe_dryrun(p_ws bigint) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'groups', count(*) filter (where review is null),
    'vendors_absorbed', coalesce(sum(cardinality(vendor_ids) - 1) filter (where review is null), 0),
    'deal_parties_moving', coalesce(sum(deal_parties) filter (where review is null), 0),
    'review', count(*) filter (where review is not null),
    'merge', coalesce(jsonb_agg(jsonb_build_object('name', name, 'vendors', cardinality(vendor_ids), 'deal_parties', deal_parties)
                       order by cardinality(vendor_ids) desc, name) filter (where review is null), '[]'),
    'held', coalesce(jsonb_agg(jsonb_build_object('name', name, 'vendors', cardinality(vendor_ids), 'why', review)
                       order by name) filter (where review is not null), '[]'))
  from public.vendor_dedupe_groups(p_ws)
$$;

-- Merges every clean group. A group that fails is reported and left alone.
create or replace function public.vendor_dedupe_apply(p_ws bigint, p_limit int default 500) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare g record; logs bigint[] := '{}'; failed jsonb := '[]'; l bigint;
begin
  for g in select * from public.vendor_dedupe_groups(p_ws) where review is null order by name limit p_limit loop
    begin
      l := public.vendor_merge(p_ws, g.canonical_id, g.vendor_ids[2:], 'dedupe: same company');
      logs := logs || l;
    exception when others then
      failed := failed || jsonb_build_object('name', g.name, 'error', sqlerrm);
    end;
  end loop;
  return jsonb_build_object('merged', cardinality(logs), 'log_ids', to_jsonb(logs), 'failed', failed);
end $$;

revoke all on function public.vendor_admin_guard(bigint) from public, anon;
revoke all on function public.vendor_merge(bigint, bigint, bigint[], text) from public, anon;
revoke all on function public.vendor_merge_undo(bigint) from public, anon;
revoke all on function public.vendor_dedupe_groups(bigint) from public, anon, authenticated;
revoke all on function public.vendor_dedupe_dryrun(bigint) from public, anon, authenticated;
revoke all on function public.vendor_dedupe_apply(bigint, int) from public, anon, authenticated;
grant execute on function public.vendor_admin_guard(bigint) to authenticated, service_role;
grant execute on function public.vendor_merge(bigint, bigint, bigint[], text) to authenticated, service_role;
grant execute on function public.vendor_merge_undo(bigint) to authenticated, service_role;
grant execute on function public.vendor_dedupe_groups(bigint) to service_role;
grant execute on function public.vendor_dedupe_dryrun(bigint) to service_role;
grant execute on function public.vendor_dedupe_apply(bigint, int) to service_role;
