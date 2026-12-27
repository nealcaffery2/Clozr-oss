-- 509: Offer Accepted is not under contract: the deal stays off Dispo.

create or replace function public.offer_accepted_to_dispo(p_deal_id bigint)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d public.deals;
  v_addr text;
  v_tc uuid;
begin
  select * into d from public.deals where id = p_deal_id;
  if not found then return; end if;
  select nullif(trim(line1), '') into v_addr from public.properties where id = d.property_id;
  v_addr := coalesce(v_addr, 'A property');
  v_tc := public.workspace_tc(d.workspace_id);

  -- The stage is left alone: a deal at Prospect is not under contract yet.
  update public.deals set
    tc_rep_id = coalesce(tc_rep_id, v_tc),
    archived_at = null, archived_reason = null
   where id = d.id;

  insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body)
  values (d.workspace_id, 'deal', d.id, 'stage', 'Offer accepted',
          'Offer accepted on ' || v_addr || '. It goes on the Deals board and Dispo once it is under contract with the seller.');

  -- The deal's own TC and dispo rep hear about it (with neither, the workspace
  -- owner); the person who moved it does not. Category Offer opens the record:
  -- the deal is not on the Dispo board to open.
  insert into public.notifications (workspace_id, user_id, category, title, body, seller_id, deal_id)
  select d.workspace_id, u.user_id, 'Offer', 'Offer accepted · ' || v_addr,
         'The seller accepted on ' || v_addr || '. Not under contract yet.'
           || case when d.offer_amount is not null then ' Offer $' || to_char(d.offer_amount, 'FM999,999,999') || '.' else '' end,
         d.seller_id, d.id
    from (
      select coalesce(d.tc_rep_id, v_tc) as user_id
      union
      select coalesce(d.dispo_rep_id, case when coalesce(d.tc_rep_id, v_tc) is null then (select w.owner_id from public.workspaces w where w.id = d.workspace_id) end)
    ) u
   where u.user_id is not null and u.user_id is distinct from auth.uid();
end $$;

-- The deals Offer Accepted put at Under Contract Seller that nobody has moved
-- since and that have no signed contract go back to Prospect. A deal whose
-- seller or submission stage says under contract, or that anyone moved on the
-- board, is left where it is. The contract date and status the stage stamped
-- come off with it.
update public.deals d set
  stage = 'Prospect',
  contract_date = case when d.contract_date = d.stage_entered_at::date then null else d.contract_date end,
  contract_status = case when d.contract_status = 'Under Contract Seller' then null else d.contract_status end
 where d.stage = 'Under Contract Seller'
   and d.archived_at is null
   and exists (select 1 from public.activity a
                where a.entity_type = 'deal' and a.entity_id = d.id and a.kind = 'stage'
                  and a.title = 'Deal opened · Under Contract Seller' and a.body like 'Offer accepted on %')
   and (select count(*) from public.stage_events e
         where e.entity_type = 'deal' and e.entity_id = d.id and e.field = 'stage') = 1
   and coalesce(d.lead_stage, '') not in ('Under Contract - Seller', 'Under Contract - Buyer', 'Memo Filed / Legal', 'Closed')
   and not exists (select 1 from public.sellers s
                    where s.id = d.seller_id
                      and s.lead_stage in ('Under Contract - Seller', 'Under Contract - Buyer', 'Memo Filed / Legal', 'Closed'))
   and not exists (select 1 from public.contracts c
                    where c.deal_id = d.id and c.completed_at is not null and c.voided_at is null and c.deleted_at is null);
