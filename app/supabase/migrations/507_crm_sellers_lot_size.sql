-- 507: Lot size on the seller read.

create or replace function public.crm_sellers(p_ws bigint, p_since timestamptz default null)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
set work_mem = '32MB'
as $$
  select case
    when p_ws in (select public.my_workspace_ids()) then json_build_object(
      'ids', case when p_since is null then null else coalesce((
        select json_agg(s.id order by s.id)
          from public.sellers s
         where s.workspace_id = p_ws and s.archived_at is null), '[]'::json) end,
      'rows', coalesce(case when p_since is null then (
        select json_agg(json_strip_nulls(row_to_json(x)) order by x.created_at desc, x.id desc)
          from (
            select s.id, s.name, s.email, s.phone, s.property_address, s.asking_price, s.motivation, s.timeline,
                   s.condition, s.occupancy, s.mortgage, s.desired_close, s.decision_makers, s.intake, s.lead_stage,
                   s.stage_entered_at, s.notes_list as notes, s.source, s.created_at, s.created_by, s.property_id,
                   s.assigned_to, s.tags, s.updated_at, s.underwriter_id, s.last_touch_at, s.last_touch_channel,
                   s.dial_state, s.dial_passes, s.dial_last_pass_at, s.dial_state_reason,
                   case when s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms + s.touch_inbound > 0 then json_build_array(s.touch_calls, s.touch_answered, s.touch_texts, s.touch_emails, s.touch_rvms, s.touch_inbound) end as touches,
                   case when p.id is null then null else json_strip_nulls(json_build_object(
                     'id', p.id, 'line1', p.line1, 'city', p.city, 'state', p.state, 'zip', p.zip,
                     'beds', p.beds, 'baths', p.baths, 'sqft', p.sqft, 'year_built', p.year_built, 'lot_sqft', p.lot_sqft,
                     'property_type', p.property_type, 'apn', p.apn, 'lat', p.lat, 'lng', p.lng)) end as properties
              from public.sellers s
              left join public.properties p on p.id = s.property_id and p.workspace_id = p_ws
             where s.workspace_id = p_ws and s.archived_at is null
          ) x)
      else (
        select json_agg(json_strip_nulls(row_to_json(x)) order by x.created_at desc, x.id desc)
          from (
            select s.id, s.name, s.email, s.phone, s.property_address, s.asking_price, s.motivation, s.timeline,
                   s.condition, s.occupancy, s.mortgage, s.desired_close, s.decision_makers, s.intake, s.lead_stage,
                   s.stage_entered_at, s.notes_list as notes, s.source, s.created_at, s.created_by, s.property_id,
                   s.assigned_to, s.tags, s.updated_at, s.underwriter_id, s.last_touch_at, s.last_touch_channel,
                   s.dial_state, s.dial_passes, s.dial_last_pass_at, s.dial_state_reason,
                   case when s.touch_calls + s.touch_texts + s.touch_emails + s.touch_rvms + s.touch_inbound > 0 then json_build_array(s.touch_calls, s.touch_answered, s.touch_texts, s.touch_emails, s.touch_rvms, s.touch_inbound) end as touches,
                   case when p.id is null then null else json_strip_nulls(json_build_object(
                     'id', p.id, 'line1', p.line1, 'city', p.city, 'state', p.state, 'zip', p.zip,
                     'beds', p.beds, 'baths', p.baths, 'sqft', p.sqft, 'year_built', p.year_built, 'lot_sqft', p.lot_sqft,
                     'property_type', p.property_type, 'apn', p.apn, 'lat', p.lat, 'lng', p.lng)) end as properties
              from public.sellers s
              left join public.properties p on p.id = s.property_id and p.workspace_id = p_ws
             where s.workspace_id = p_ws and s.archived_at is null
               and s.id = any (array(
                 select c.id from public.sellers c where c.workspace_id = p_ws and c.updated_at >= p_since
                 union
                 select c.id from public.sellers c
                  where c.workspace_id = p_ws and c.property_id = any (array(
                    select h.id from public.properties h where h.workspace_id = p_ws and h.updated_at >= p_since))))
          ) x) end, '[]'::json))
    else null
  end;
$$;


