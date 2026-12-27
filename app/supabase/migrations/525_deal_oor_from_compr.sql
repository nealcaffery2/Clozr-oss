-- 525: Under contract, the deal team carries the owner of record from the
-- underwrite.

create or replace function public.deal_fill_oor(p_deal_id bigint)
 returns void
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare
  d   public.deals;
  rec public.property_records;
begin
  select * into d from public.deals where id = p_deal_id;
  if d.id is null or d.archived_at is not null then return; end if;
  if not (exists (select 1 from public.deal_stages where label = d.stage and active_inventory)
          or coalesce(d.lead_stage, '') in ('Under Contract - Seller', 'Under Contract - Buyer')) then
    return;
  end if;

  -- The submitter is the TC's point of contact unless someone is starred already.
  if not exists (select 1 from public.deal_parties where deal_id = d.id and is_poc) then
    update public.deal_parties set is_poc = true
     where id = (select id from public.deal_parties
                  where deal_id = d.id and role in ('wholesaler', 'listing_agent') and vendor_id is not null
                  order by (role = 'wholesaler') desc, id limit 1);
  end if;

  if d.property_id is null or exists (select 1 from public.deal_parties where deal_id = d.id and chain_position = 'OOR') then
    return;
  end if;
  select * into rec from public.property_records where property_id = d.property_id;
  if nullif(trim(coalesce(rec.owner_name, '')), '') is null then return; end if;
  insert into public.deal_parties (workspace_id, deal_id, role, name, chain_position, source, source_id)
  values (d.workspace_id, d.id, 'seller', initcap(trim(rec.owner_name)), 'OOR', 'compr', 'oor')
  on conflict do nothing;
end
$function$;

revoke all on function public.deal_fill_oor(bigint) from public, anon, authenticated;

-- A deal going under contract.
create or replace function public.deals_fill_oor()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
begin
  if tg_op = 'UPDATE' and new.stage is not distinct from old.stage and new.lead_stage is not distinct from old.lead_stage then
    return null;
  end if;
  perform public.deal_fill_oor(new.id);
  return null;
end
$function$;

drop trigger if exists deals_fill_oor on public.deals;
create trigger deals_fill_oor after insert or update of stage, lead_stage on public.deals
  for each row execute function public.deals_fill_oor();

-- COMPR's record landing on a house whose deal is already under contract.
create or replace function public.property_records_fill_oor()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public', 'pg_temp'
as $function$
declare v_id bigint;
begin
  if new.owner_name is null or (tg_op = 'UPDATE' and new.owner_name is not distinct from old.owner_name) then
    return null;
  end if;
  for v_id in select id from public.deals where property_id = new.property_id and archived_at is null loop
    perform public.deal_fill_oor(v_id);
  end loop;
  return null;
end
$function$;

drop trigger if exists property_records_fill_oor on public.property_records;
create trigger property_records_fill_oor after insert or update of owner_name on public.property_records
  for each row execute function public.property_records_fill_oor();

revoke all on function public.deals_fill_oor() from public, anon, authenticated;
revoke all on function public.property_records_fill_oor() from public, anon, authenticated;

-- Deals under contract now.
select public.deal_fill_oor(d.id)
  from public.deals d
 where d.archived_at is null
   and (exists (select 1 from public.deal_stages s where s.label = d.stage and s.active_inventory)
        or d.lead_stage in ('Under Contract - Seller', 'Under Contract - Buyer'));
