-- 572: merge sellers, undo a merge, and the one-time dedupe (dry run and
-- apply).

create or replace function public.seller_admin_guard(p_ws bigint)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and not exists (
    select 1 from public.workspace_members m
     where m.workspace_id = p_ws and m.user_id = auth.uid() and m.role in ('owner', 'admin')) then
    raise exception 'only an owner or admin of this workspace can merge sellers' using errcode = '42501';
  end if;
end $$;

-- The primary key of a table as "a, b" and as a jsonb_build_object expression.
create or replace function public.seller_merge_pk(p_tbl regclass, out cols text, out keyexpr text)
language sql stable set search_path = public, pg_temp as $$
  select string_agg(format('%I', a.attname), ', ' order by k.ord),
         'jsonb_build_object(' || string_agg(format('%L, %I', a.attname, a.attname), ', ' order by k.ord) || ')'
    from pg_index i
    cross join lateral unnest(i.indkey) with ordinality k(attnum, ord)
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where i.indrelid = p_tbl and i.indisprimary
$$;

-- Run one write with plan, webhook, contact and touch triggers off when allowed.
create or replace function public.seller_merge_quiet(p_sql text, p_ids bigint[], p_doc jsonb default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare prior text := current_setting('session_replication_role'); quiet boolean := false;
begin
  begin
    perform set_config('session_replication_role', 'replica', true);
    quiet := true;
  exception when others then quiet := false;
  end;
  execute p_sql using p_ids, p_doc;
  if quiet then perform set_config('session_replication_role', prior, true); end if;
exception when others then
  if quiet then perform set_config('session_replication_role', prior, true); end if;
  raise;
end $$;

create or replace function public.seller_merge(
  p_workspace_id bigint, p_canonical_id bigint, p_absorb_ids bigint[], p_reason text, p_rename text default null)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_can      bigint;
  v_abs      bigint[] := '{}';
  v_ids      bigint[];
  v_crow     public.sellers;
  v_before   jsonb;
  v_moves    jsonb := '[]';
  v_skipped  jsonb := '[]';
  v_paused   jsonb := '[]';
  v_phones   jsonb := '[]';
  v_contacts jsonb := '[]';
  v_aliases  jsonb := '[]';
  v_log      bigint;
  v_live     bigint;
  v_new      bigint;
  v_key      text;
  v_ph       text;
  a          bigint;
  r          record;
  fk         record;
  rr         record;
  pk         record;
  j          jsonb;
  v_extra    text;
begin
  perform public.seller_admin_guard(p_workspace_id);
  v_can := public.resolve_live_seller(p_workspace_id, p_canonical_id);
  if v_can is null then
    raise exception 'seller % is not a live seller in this workspace', p_canonical_id using errcode = '22023';
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(p_absorb_ids) x where x is not null and x <> v_can;

  for r in select s.* from public.sellers s where s.id = any (v_ids) or s.id = v_can order by s.id for update loop
    if r.workspace_id <> p_workspace_id then
      raise exception 'seller % is not in this workspace', r.id using errcode = '22023';
    end if;
  end loop;
  foreach a in array v_ids loop
    if not exists (select 1 from public.sellers where id = a and workspace_id = p_workspace_id) then
      raise exception 'seller % not found', a using errcode = '22023';
    end if;
    select coalesce(merged_into_id, public.seller_merged_into(tags, lead_stage, notes)) into v_new from public.sellers where id = a;
    if v_new is not null then
      v_live := public.resolve_live_seller(p_workspace_id, a);
      if v_live = v_can then continue; end if;  -- already merged here
      raise exception 'seller % is already merged into seller %', a, v_new using errcode = '22023';
    end if;
    v_abs := v_abs || a;
  end loop;
  if cardinality(v_abs) = 0 then return null; end if;

  select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]') into v_before
    from public.sellers s where s.id = v_can or s.id = any (v_abs);

  -- Enrollments first: a plan already running on the canonical seller stays
  -- behind (paused if active); the rest move.
  for r in select e.* from public.enrollments e where e.seller_id = any (v_abs) order by e.id for update loop
    if r.status <> 'done' and exists (
      select 1 from public.enrollments c where c.seller_id = v_can and c.plan_id = r.plan_id and c.status <> 'done') then
      if r.status = 'active' then
        update public.enrollments set status = 'paused', stopped_reason = 'seller-merge' where id = r.id;
        v_paused := v_paused || jsonb_build_object('id', r.id, 'status', r.status, 'stopped_reason', r.stopped_reason);
      end if;
    else
      update public.enrollments set seller_id = v_can where id = r.id;
      v_moves := v_moves || jsonb_build_object('t', 'public.enrollments', 'c', 'seller_id', 'from', r.seller_id,
                                               'keys', jsonb_build_array(jsonb_build_object('id', r.id)));
    end if;
  end loop;

  -- Every other column that points at a seller.
  for fk in
    select c.conrelid::regclass as tbl, att.attname::text as col
      from pg_constraint c
      join pg_attribute att on att.attrelid = c.conrelid and att.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.sellers'::regclass and cardinality(c.conkey) = 1
       and c.conrelid not in ('public.enrollments'::regclass)
     order by c.conrelid::regclass::text, att.attname
  loop
    select * into pk from public.seller_merge_pk(fk.tbl);
    if pk.cols is null then continue; end if;
    -- sellers' own pointers: never rewrite the rows being merged.
    v_extra := case when fk.tbl = 'public.sellers'::regclass then ' and not (x.id = any ($3) or x.id = $2)' else '' end;
    foreach a in array v_abs loop
      begin
        execute format('with u as (update %s x set %I = $2 where x.%I = $1%s returning %s as k)
                        select coalesce(jsonb_agg(k), ''[]'') from u',
                       fk.tbl, fk.col, fk.col, v_extra, pk.keyexpr)
          using a, v_can, v_abs into j;
      exception when unique_violation then
        -- Row by row; a row that would collide stays and is listed.
        j := '[]';
        for rr in execute format('select ctid as t, %s as k from %s x where x.%I = $1%s',
                                 pk.keyexpr, fk.tbl, fk.col, v_extra) using a, v_can, v_abs loop
          begin
            execute format('update %s set %I = $2 where ctid = $1', fk.tbl, fk.col) using rr.t, v_can;
            j := j || jsonb_build_array(rr.k);
          exception when unique_violation then
            v_skipped := v_skipped || jsonb_build_object('t', fk.tbl::text, 'c', fk.col, 'from', a, 'key', rr.k);
          end;
        end loop;
      end;
      if jsonb_array_length(j) > 0 then
        v_moves := v_moves || jsonb_build_object('t', fk.tbl::text, 'c', fk.col, 'from', a, 'keys', j);
      end if;
    end loop;
  end loop;

  -- The Activity feed (entity_type / entity_id, no foreign key).
  foreach a in array v_abs loop
    begin
      with u as (update public.activity x set entity_id = v_can
                  where x.workspace_id = p_workspace_id and x.entity_type = 'seller' and x.entity_id = a
                  returning jsonb_build_object('id', x.id) as k)
      select coalesce(jsonb_agg(k), '[]') into j from u;
    exception when unique_violation then
      j := '[]';
      for rr in select x.id from public.activity x where x.workspace_id = p_workspace_id and x.entity_type = 'seller' and x.entity_id = a loop
        begin
          update public.activity set entity_id = v_can where id = rr.id;
          j := j || jsonb_build_array(jsonb_build_object('id', rr.id));
        exception when unique_violation then
          v_skipped := v_skipped || jsonb_build_object('t', 'public.activity', 'c', 'entity_id', 'from', a, 'key', jsonb_build_object('id', rr.id));
        end;
      end loop;
    end;
    if jsonb_array_length(j) > 0 then
      v_moves := v_moves || jsonb_build_object('t', 'public.activity', 'c', 'entity_id', 'from', a, 'keys', j);
    end if;
  end loop;

  -- Company? A rename to the company name, a stored kind, a vendor, or the name itself says so.
  if p_rename is not null and btrim(p_rename) <> '' then
    update public.sellers set name = btrim(p_rename),
           kind = case when public.seller_looks_entity(p_rename) then 'company' else kind end
     where id = v_can;
  end if;
  update public.sellers c set vendor_id = (select s.vendor_id from public.sellers s where s.id = any (v_abs) and s.vendor_id is not null order by s.id limit 1)
   where c.id = v_can and c.vendor_id is null
     and exists (select 1 from public.sellers s where s.id = any (v_abs) and s.vendor_id is not null);
  select * into v_crow from public.sellers where id = v_can;
  if v_crow.kind is null and public.seller_is_company(v_crow) then
    update public.sellers set kind = 'company' where id = v_can;
    select * into v_crow from public.sellers where id = v_can;
  end if;

  for r in select s.* from public.sellers s where s.id = any (v_abs) order by s.id loop
    -- The absorbed seller's own number, blank-safe, E.164.
    v_ph := public.normalize_phone(r.phone);
    if v_ph is not null and v_ph ~ '^\+[0-9]{7,15}$' and v_ph is distinct from v_crow.phone_key
       and not exists (select 1 from public.seller_phones p where p.seller_id = v_can and p.phone = v_ph) then
      insert into public.seller_phones (workspace_id, seller_id, phone, phone_key, kind, source)
      values (p_workspace_id, v_can, v_ph, v_ph, 'other', 'seller-merge') returning id into v_new;
      v_phones := v_phones || to_jsonb(v_new);
    end if;
    if v_crow.kind = 'company' then
      -- The person behind the absorbed row is a contact at the company.
      if (r.email_key is not null or v_ph is not null or (not public.seller_looks_entity(r.name) and r.name_key is distinct from v_crow.name_key))
         and not exists (select 1 from public.seller_contacts c where c.seller_id = v_can
                          and ((r.email_key is not null and c.email_key = r.email_key) or (v_ph is not null and c.phone = v_ph))) then
        insert into public.seller_contacts (workspace_id, seller_id, name, email, phone, vendor_id, source, absorbed_seller_id)
        values (p_workspace_id, v_can, case when public.seller_looks_entity(r.name) then null else r.name end,
                r.email, v_ph, coalesce(r.vendor_id, v_crow.vendor_id), 'seller-merge', r.id)
        returning id into v_new;
        v_contacts := v_contacts || to_jsonb(v_new);
      end if;
    end if;
  end loop;

  -- Names the company is known by: absorbed company-like names and the deals' lead sources.
  if v_crow.kind = 'company' then
    for v_key in
      select distinct k from (
        select public.wholesaler_name_key(s.name) k from public.sellers s where s.id = any (v_abs) and public.seller_looks_entity(s.name)
        union
        select public.wholesaler_name_key(d.lead_source) from public.deals d where d.seller_id = v_can and public.seller_looks_entity(d.lead_source)
      ) x where length(k) >= 3 and k is distinct from v_crow.name_key
    loop
      insert into public.seller_aliases (workspace_id, alias_key, seller_id, source)
      values (p_workspace_id, v_key, v_can, 'seller-merge')
      on conflict (workspace_id, alias_key) do nothing
      returning id into v_new;
      if found then v_aliases := v_aliases || to_jsonb(v_new); end if;
    end loop;
  end if;

  -- Archive the absorbed rows with the pointer (column and tag).
  perform public.seller_merge_quiet(format(
    'update public.sellers set archived_at = coalesce(archived_at, now()), merged_into_id = $1[1],
            tags = case when coalesce(tags, ''{}'') @> array[%L] then tags else coalesce(tags, ''{}'') || array[%L] end
      where id = any ($1[2:])', 'merged-into-' || v_can, 'merged-into-' || v_can), array[v_can] || v_abs, null);

  insert into public.seller_merge_log (workspace_id, canonical_id, absorbed_ids, reason, actor, before_state)
  values (p_workspace_id, v_can, v_abs, p_reason,
          coalesce(auth.uid()::text, nullif(current_setting('request.jwt.claim.role', true), ''), current_user),
          jsonb_build_object('sellers', v_before, 'moves', v_moves, 'skipped', v_skipped, 'paused', v_paused,
                             'phones', v_phones, 'contacts', v_contacts, 'aliases', v_aliases))
  returning id into v_log;
  return v_log;
end $$;

create or replace function public.seller_merge_undo(p_log_id bigint)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  l  public.seller_merge_log;
  m  jsonb;
  k  jsonb;
  pk record;
begin
  select * into l from public.seller_merge_log where id = p_log_id for update;
  if not found then raise exception 'merge % not found', p_log_id using errcode = '22023'; end if;
  perform public.seller_admin_guard(l.workspace_id);
  if l.undone_at is not null then raise exception 'merge % was already undone', p_log_id using errcode = '22023'; end if;
  if exists (select 1 from public.seller_merge_log x where x.workspace_id = l.workspace_id and x.id > l.id and x.undone_at is null
              and (x.canonical_id = any (l.absorbed_ids || l.canonical_id) or x.absorbed_ids && (l.absorbed_ids || l.canonical_id))) then
    raise exception 'undo the later merge of these sellers first' using errcode = '22023';
  end if;

  for m in select * from jsonb_array_elements(l.before_state->'moves') loop
    select * into pk from public.seller_merge_pk((m->>'t')::regclass);
    for k in select * from jsonb_array_elements(m->'keys') loop
      execute format('update %s set %I = $1 where (%s) = (select %s from jsonb_populate_record(null::%s, $2))',
                     m->>'t', m->>'c', pk.cols, pk.cols, m->>'t')
        using (m->>'from')::bigint, k;
    end loop;
  end loop;
  update public.enrollments e set status = p->>'status', stopped_reason = p->>'stopped_reason'
    from jsonb_array_elements(l.before_state->'paused') p
   where e.id = (p->>'id')::bigint and e.status = 'paused' and e.stopped_reason = 'seller-merge';
  delete from public.seller_phones where id in (select x::bigint from jsonb_array_elements_text(l.before_state->'phones') x);
  delete from public.seller_contacts where id in (select x::bigint from jsonb_array_elements_text(l.before_state->'contacts') x);
  delete from public.seller_aliases where id in (select x::bigint from jsonb_array_elements_text(l.before_state->'aliases') x);

  perform public.seller_merge_quiet(
    'update public.sellers t set archived_at = r.archived_at, merged_into_id = r.merged_into_id, tags = r.tags,
            name = r.name, kind = r.kind, vendor_id = r.vendor_id
       from jsonb_populate_recordset(null::public.sellers, $2) r
      where t.id = r.id', '{}', l.before_state->'sellers');
  update public.seller_merge_log set undone_at = now() where id = l.id;
  update public.seller_dedupe_queue set status = 'open', decided_at = null, merge_log_id = null where merge_log_id = l.id;
end $$;

-- ---- the backfill ----------------------------------------------------------

-- Groups of live sellers that look like one, with whether they may auto-merge.
create or replace function public.seller_dedupe_groups(p_ws bigint)
returns table (ids bigint[], reason text, auto boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with live as (
    select s.id, s.name, s.name_key, s.email_key, s.phone_key, s.vendor_id, s.tags, s.kind
      from public.sellers s
     where s.workspace_id = p_ws and s.archived_at is null and s.merged_into_id is null
       and public.seller_merged_into(s.tags, s.lead_stage, s.notes) is null
  ), partner as (
    select l.id from live l
     where l.kind = 'company' or l.vendor_id is not null or public.seller_looks_entity(l.name)
        or coalesce(l.tags, '{}') && array['Partner', 'Wholesaler']
        or exists (select 1 from public.deals d join public.deal_parties dp on dp.deal_id = d.id and dp.role = 'wholesaler'
                    where d.seller_id = l.id)
  ), em as (
    select array_agg(id order by id) ids, count(*) n from live where email_key is not null group by email_key having count(*) > 1
  ), ph as (
    select array_agg(distinct id order by id) ids from (
      select id, phone_key k from live where phone_key is not null
      union
      select sp.seller_id, sp.phone_key from public.seller_phones sp join live l on l.id = sp.seller_id
       where sp.phone_key is not null and not sp.is_wrong
    ) x group by k having count(distinct id) > 1
  ), nk as (
    select array_agg(id order by id) ids from live
     where length(name_key) >= 5 and public.seller_looks_entity(name) group by name_key having count(*) > 1
  ), vend as (
    -- ponytail: a vendor on more than 50 sellers is a platform (Orchard, Place,
    -- Offerpad) whose sellers are different homeowners; those are left alone.
    select array_agg(distinct l.id order by l.id) ids
      from public.deal_parties dp join public.deals d on d.id = dp.deal_id join live l on l.id = d.seller_id
     where dp.role = 'wholesaler' and dp.vendor_id is not null and d.workspace_id = p_ws
     group by dp.vendor_id having count(distinct l.id) between 2 and 50
  )
  select ids, 'email', n <= 10 from em
  union all select ph.ids, 'phone', exists (select 1 from partner p where p.id = any (ph.ids)) from ph
  union all select ids, 'name_key', true from nk
  union all select ids, 'vendor', false from vend
$$;

-- The auto-merge groups joined where they share a seller: one cluster per company.
create or replace function public.seller_dedupe_clusters(p_ws bigint)
returns table (cluster_ids bigint[], reasons text[])
language sql stable security definer set search_path = public, pg_temp as $$
  with recursive g as (
    select ids, reason from public.seller_dedupe_groups(p_ws) where auto
  ), e as (
    select g.ids[1] a, x b from g, unnest(g.ids) x
  ), edges as (
    select a, b from e union select b, a from e
  ), walk (root, node) as (
    select a, a from edges
    union
    select w.root, ed.b from walk w join edges ed on ed.a = w.node
  ), comp as (
    select node, min(root) c from walk group by node
  ), cl as (
    select array_agg(node order by node) ids from comp group by c
  )
  select cl.ids, (select array_agg(distinct g.reason order by g.reason) from g where g.ids && cl.ids) from cl
$$;

-- Counts only (no names, numbers or addresses), read only.
create or replace function public.seller_dedupe_dryrun(p_ws bigint)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare out jsonb;
begin
  perform public.seller_admin_guard(p_ws);
  with grp as (select * from public.seller_dedupe_groups(p_ws)),
       cl as (select * from public.seller_dedupe_clusters(p_ws)),
       sig as (
         select g.reason || case when g.auto then ' (auto)' else ' (queue)' end k,
                count(*) groups, (select count(distinct x) from grp g2, unnest(g2.ids) x where g2.reason = g.reason and g2.auto = g.auto) sellers
           from grp g group by g.reason, g.auto),
       names as (
         select count(*) clusters, coalesce(sum(n), 0) sellers from (
           select count(*) n from public.sellers where workspace_id = p_ws and archived_at is null
            group by lower(btrim(name)) having count(*) > 1) x)
  select jsonb_build_object(
    'live_sellers', (select count(*) from public.sellers where workspace_id = p_ws and archived_at is null),
    'merged_pointer_rows', (select count(*) from public.sellers where workspace_id = p_ws
                             and (merged_into_id is not null or public.seller_merged_into(tags, lead_stage, notes) is not null)),
    'by_signal', coalesce((select jsonb_object_agg(k, jsonb_build_object('groups', groups, 'sellers', sellers)) from sig), '{}'),
    'auto_clusters', (select count(*) from cl),
    'auto_sellers', coalesce((select sum(cardinality(cluster_ids)) from cl), 0),
    'auto_absorbed', coalesce((select sum(cardinality(cluster_ids) - 1) from cl), 0),
    'queue_groups', (select count(*) from grp where not auto),
    'exact_name_not_merged', (select jsonb_build_object('clusters', clusters, 'sellers', sellers) from names))
  into out;
  return out;
end $$;

-- High confidence clusters merge (canonical: most deals, then oldest); every
-- other group goes to the queue. p_only_high_confidence false merges nothing
-- and queues everything for a person.
create or replace function public.seller_dedupe_apply(p_ws bigint, p_only_high_confidence boolean, p_limit int default 500)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c record; v_can bigint; n int := 0; absorbed int := 0; queued int := 0; failed int := 0;
begin
  perform public.seller_admin_guard(p_ws);
  if p_only_high_confidence then
    for c in select * from public.seller_dedupe_clusters(p_ws) loop
      exit when n >= p_limit;
      select u.sid into v_can from unnest(c.cluster_ids) u(sid)
       order by (select count(*) from public.deals d where d.seller_id = u.sid) desc, u.sid limit 1;
      begin
        perform public.seller_merge(p_ws, v_can, c.cluster_ids, 'dedupe backfill: ' || array_to_string(c.reasons, ', '));
        n := n + 1;
        absorbed := absorbed + cardinality(c.cluster_ids) - 1;
      exception when others then
        -- One bad cluster does not stop the rest; it goes to the queue below.
        failed := failed + 1;
        insert into public.seller_dedupe_queue (workspace_id, seller_ids, reason)
        values (p_ws, c.cluster_ids, 'merge failed: ' || left(sqlerrm, 80)) on conflict (workspace_id, seller_ids) do nothing;
      end;
    end loop;
  end if;
  insert into public.seller_dedupe_queue (workspace_id, seller_ids, reason)
  select p_ws, g.ids, g.reason from public.seller_dedupe_groups(p_ws) g
   where not g.auto or not p_only_high_confidence
  on conflict (workspace_id, seller_ids) do nothing;
  get diagnostics queued = row_count;
  return jsonb_build_object('merged_clusters', n, 'absorbed', absorbed, 'failed', failed, 'queued', queued);
end $$;

-- The Possible duplicates screen: open queue rows with what a person needs to
-- decide (names, deal counts, has phone / has email), never the values.
create or replace function public.seller_dedupe_queue_view(p_ws bigint)
returns table (id bigint, reason text, score numeric, created_at timestamptz, members jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is not null and p_ws not in (select public.my_workspace_ids()) then
    raise exception 'not a member of this workspace' using errcode = '42501';
  end if;
  return query
  select q.id, q.reason, q.score, q.created_at,
         (select coalesce(jsonb_agg(jsonb_build_object(
                   'id', s.id, 'name', s.name, 'kind', case when public.seller_is_company(s) then 'company' else 'person' end,
                   'deals', (select count(*) from public.deals d where d.seller_id = s.id),
                   'has_phone', s.phone_key is not null, 'has_email', s.email_key is not null,
                   'live', s.archived_at is null, 'created_at', s.created_at, 'lead_stage', s.lead_stage)
                 order by (select count(*) from public.deals d where d.seller_id = s.id) desc, s.id), '[]')
            from public.sellers s where s.id = any (q.seller_ids))
    from public.seller_dedupe_queue q
   where q.workspace_id = p_ws and q.status = 'open'
   order by q.created_at desc, q.id desc
   limit 200;
end $$;

-- Merge a queued group from the screen and close the row.
create or replace function public.seller_dedupe_queue_merge(p_queue_id bigint, p_canonical_id bigint, p_rename text default null)
returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare q public.seller_dedupe_queue; v_log bigint;
begin
  select * into q from public.seller_dedupe_queue where id = p_queue_id for update;
  if not found or q.status <> 'open' then raise exception 'that group is no longer open' using errcode = '22023'; end if;
  if not (p_canonical_id = any (q.seller_ids)) then raise exception 'pick one of the group to keep' using errcode = '22023'; end if;
  v_log := public.seller_merge(q.workspace_id, p_canonical_id, q.seller_ids, 'queue ' || q.reason, p_rename);
  update public.seller_dedupe_queue set status = 'merged', decided_at = now(), merge_log_id = v_log where id = q.id;
  return v_log;
end $$;

revoke all on function public.seller_admin_guard(bigint) from public, anon;
revoke all on function public.seller_merge_quiet(text, bigint[], jsonb) from public, anon, authenticated;
revoke all on function public.seller_merge(bigint, bigint, bigint[], text, text) from public, anon;
revoke all on function public.seller_merge_undo(bigint) from public, anon;
revoke all on function public.seller_dedupe_groups(bigint) from public, anon, authenticated;
revoke all on function public.seller_dedupe_clusters(bigint) from public, anon, authenticated;
revoke all on function public.seller_dedupe_dryrun(bigint) from public, anon;
revoke all on function public.seller_dedupe_apply(bigint, boolean, int) from public, anon, authenticated;
revoke all on function public.seller_dedupe_queue_view(bigint) from public, anon;
revoke all on function public.seller_dedupe_queue_merge(bigint, bigint, text) from public, anon;
grant execute on function public.seller_merge(bigint, bigint, bigint[], text, text) to authenticated, service_role;
grant execute on function public.seller_merge_undo(bigint) to authenticated, service_role;
grant execute on function public.seller_dedupe_dryrun(bigint) to authenticated, service_role;
grant execute on function public.seller_dedupe_apply(bigint, boolean, int) to service_role;
grant execute on function public.seller_dedupe_queue_view(bigint) to authenticated, service_role;
grant execute on function public.seller_dedupe_queue_merge(bigint, bigint, text) to authenticated, service_role;
