-- 529: A signed purchase agreement moved the wrong deal.

create or replace function public.sellers_stage_after()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $function$
declare
  target text;
  d record;
  new_deal_id bigint;
begin
  if tg_op = 'UPDATE' and new.lead_stage is not distinct from old.lead_stage then return new; end if;
  if pg_trigger_depth() > 1 then return new; end if;
  -- Migration 118: a seller gone to legal, terminated or cancelled takes their open deals to the archive.
  if tg_op = 'UPDATE' and new.lead_stage ~* '^(memo filed|legal|terminated|cancel)' then
    update public.deals set archived_at = now(), archived_reason = new.lead_stage
     where seller_id = new.id and workspace_id = new.workspace_id and archived_at is null and stage is distinct from 'Closed';
  end if;
  select deal_stage into target from public.seller_stages where label = new.lead_stage;
  if target is null then return new; end if;

  -- A deal already at the target stage, else the seller's live deal, else the most recent one.
  select id, stage into d from public.deals
  where seller_id = new.id
  order by (stage = target) desc, (stage in ('Closed','Terminated','Realtor Referral')) asc, created_at desc, id desc
  limit 1;

  if d.id is null or (d.stage in ('Closed','Terminated','Realtor Referral') and target in ('Under Contract Seller','Buyer Under Contract')) then
    if target in ('Under Contract Seller','Buyer Under Contract') then
      -- Seller under contract ⇒ a deal exists in active dispo inventory.
      insert into public.deals (workspace_id, seller_id, property_id, stage, offer_amount, owner_id, created_by, source, contract_date)
      values (new.workspace_id, new.id, new.property_id, target, new.asking_price, new.assigned_to, new.assigned_to, 'stage', current_date)
      returning id into new_deal_id;
      insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body)
      values (new.workspace_id, 'deal', new_deal_id, 'stage', 'Deal opened · ' || target, 'Created when the seller moved to ' || new.lead_stage);
    end if;
  elsif d.stage is distinct from target then
    update public.deals set stage = target where id = d.id;
    insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body)
    values (new.workspace_id, 'deal', d.id, 'stage', 'Deal → ' || target, 'Followed the seller moving to ' || new.lead_stage);
  end if;
  return new;
end
$function$;

revoke execute on function public.sellers_stage_after() from public, anon, authenticated;
