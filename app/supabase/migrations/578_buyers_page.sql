-- 578: buyers_page: one page of the Buyers list, filtered and sorted in
-- Postgres, with the total, in one call (lib/buyer-page.ts).

create or replace function public.buyers_page(
  p_ws bigint,
  p_filters jsonb default '{}'::jsonb,
  p_sort text default 'created',
  p_dir text default 'desc',
  p_lim int default 50,
  p_off int default 0
)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select case when p_ws in (select public.my_workspace_ids()) then (
  with f as (
    select
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'types') x) types,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'entities') x) entities,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'statuses') x) statuses,
      (select array_agg(x::uuid) from jsonb_array_elements_text(p_filters->'owners') x) owners,
      coalesce((p_filters->>'unassigned')::bool, false) unassigned,
      p_filters->>'phone' phone,
      p_filters->>'email' email,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'not_tags') x) not_tags,
      (select array_agg(x::bigint) from jsonb_array_elements_text(p_filters->'not_ids') x) not_ids,
      (select array_agg(x) from jsonb_array_elements_text(p_filters->'terms') x) terms,
      p_filters->>'digits' digits,
      coalesce((p_filters->>'archived')::bool, false) archived,
      coalesce((p_filters->>'ids_only')::bool, false) ids_only
  ),
  m as (
    select b.id, b.created_at, b.name, b.company, b.status, b.last_activity_at,
           count(*) over () total
      from buyers b cross join f
     where b.workspace_id = p_ws
       -- The corpus read left out the bulk realtor rows by source; the pens
       -- by tag. The main Buyers list is neither.
       and b.source is distinct from 'dispogenius-free-agents'
       and lower(coalesce(b.buyer_type, '')) <> 'realtors'
       and not (coalesce(b.tags, '{}'::text[]) && array['compr-customer-prospect','buyer-prospect','capital-raise-prospect','realtors']::text[])
       and (f.archived or b.archived_at is null)
       and (f.types is null or coalesce(b.buyer_type, '') = any (f.types))
       and (f.entities is null or coalesce(b.entity_type, '') = any (f.entities))
       and (f.statuses is null or coalesce(b.status, '') = any (f.statuses))
       and (f.owners is null and not f.unassigned
            or b.assigned_to = any (coalesce(f.owners, '{}'::uuid[]))
            or (f.unassigned and b.assigned_to is null))
       and (f.phone is null or (f.phone = 'has') = (length(regexp_replace(coalesce(b.phone, ''), '\D', '', 'g')) >= 7))
       and (f.email is null or (f.email = 'has') = (trim(coalesce(b.email, '')) ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'))
       and (f.not_tags is null or not (coalesce(b.tags, '{}'::text[]) && f.not_tags))
       and (f.not_ids is null or not (b.id = any (f.not_ids)))
       and (f.terms is null or not exists (
             select 1 from unnest(f.terms) term
              where concat_ws(' ', b.name, b.company, b.email, b.phone, array_to_string(b.markets, ' '), array_to_string(b.tags, ' '))
                    not ilike '%' || term || '%'))
       and (f.digits is null or regexp_replace(coalesce(b.phone, ''), '\D', '', 'g') like '%' || f.digits || '%')
  ),
  pg as (
    select m.*
      from m, f
     order by
       case when f.terms is null then 0
            when lower(coalesce(m.company, m.name)) = array_to_string(f.terms, ' ') then 0
            when lower(coalesce(m.company, m.name)) like array_to_string(f.terms, ' ') || '%' then 1
            when lower(coalesce(m.company, m.name)) like '%' || array_to_string(f.terms, ' ') || '%' then 2
            else 4 end,
       case when p_sort = 'name' and p_dir = 'asc' then lower(coalesce(m.company, m.name)) end asc,
       case when p_sort = 'name' and p_dir <> 'asc' then lower(coalesce(m.company, m.name)) end desc,
       case when p_sort = 'status' and p_dir = 'asc' then m.status end asc nulls last,
       case when p_sort = 'status' and p_dir <> 'asc' then m.status end desc nulls last,
       case when p_sort = 'activity' and p_dir = 'asc' then m.last_activity_at end asc nulls first,
       case when p_sort = 'activity' and p_dir <> 'asc' then m.last_activity_at end desc nulls last,
       case when p_sort = 'created' and p_dir = 'asc' then m.created_at end asc,
       case when p_sort = 'created' and p_dir <> 'asc' then m.created_at end desc,
       m.id desc
     limit case when (select ids_only from f) then null else greatest(1, least(coalesce(p_lim, 50), 500)) end
     offset case when (select ids_only from f) then 0 else greatest(0, coalesce(p_off, 0)) end
  ),
  numbered as (
    select pg.*, row_number() over () n from pg
  )
  select case
    when (select ids_only from f) then jsonb_build_object(
      'total', coalesce((select max(total) from numbered), 0),
      'ids', coalesce((select jsonb_agg(id order by n) from numbered), '[]'::jsonb))
    else jsonb_build_object(
      'total', coalesce((select max(total) from numbered), 0),
      'rows', coalesce((
        select jsonb_agg(jsonb_strip_nulls(
          jsonb_build_object(
            'id', b.id, 'name', b.name, 'company', b.company, 'email', b.email, 'phone', b.phone,
            'markets', b.markets, 'max_purchase_price', b.max_purchase_price, 'buy_box', b.buy_box,
            'status', b.status, 'notes', b.notes, 'source', b.source, 'buyer_type', b.buyer_type,
            'entity_type', b.entity_type, 'criteria', b.criteria, 'vetted_at', b.vetted_at, 'vip', b.vip,
            'blacklisted_at', b.blacklisted_at, 'preferred_channel', b.preferred_channel,
            'created_at', b.created_at, 'created_by', b.created_by, 'last_activity_at', b.last_activity_at,
            'tags', b.tags, 'updated_at', b.updated_at, 'assigned_to', b.assigned_to, 'archived_at', b.archived_at
          )) order by numbered.n)
          from numbered join buyers b on b.id = numbered.id), '[]'::jsonb))
  end
  from f) end;
$$;

revoke all on function public.buyers_page(bigint, jsonb, text, text, int, int) from public, anon;
grant execute on function public.buyers_page(bigint, jsonb, text, text, int, int) to authenticated, service_role;
