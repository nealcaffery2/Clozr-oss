-- 506: Who else shopped this house.

create or replace function public.deal_shop_history(p_deal_id bigint)
returns table (
  deal_id bigint, seller_id bigint, submitted_at timestamptz, asking_price numeric,
  offer_amount numeric, stage text, lead_stage text, archived_at timestamptz, archived_reason text,
  lead_source text, vendor_id bigint, company text, contact text
)
language sql stable
set search_path to 'public', 'pg_temp'
as $$
  select d.id, d.seller_id, coalesce(d.submitted_at, d.created_at), d.asking_price,
         d.offer_amount, d.stage, d.lead_stage, d.archived_at, d.archived_reason,
         coalesce(d.lead_source, d.source), w.vendor_id, w.company, w.name
    from public.deals me
    join public.deals d on d.property_id = me.property_id and d.workspace_id = me.workspace_id and d.id <> me.id
    left join lateral (
      select dp.vendor_id, coalesce(nullif(v.business_name, ''), nullif(dp.company, ''), dp.name) as company,
             coalesce(nullif(dp.name, ''), v.contact_name) as name
        from public.deal_parties dp
        left join public.vendors v on v.id = dp.vendor_id
       where dp.deal_id = d.id and dp.role = 'wholesaler'
       order by dp.is_poc desc nulls last, dp.id
       limit 1
    ) w on true
   where me.id = p_deal_id and me.property_id is not null
   order by coalesce(d.submitted_at, d.created_at) desc, d.id desc;
$$;

grant execute on function public.deal_shop_history(bigint) to authenticated, service_role;

create or replace function public.deal_parties_shopped()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  me     public.deals;
  who    text;
  others text;
  o      record;
begin
  select * into me from public.deals where id = new.deal_id;
  -- ponytail: 2-day window keeps Podio/backfill imports from writing notes on old deals; widen if a slow intake path shows up.
  if me.id is null or me.property_id is null or me.created_at < now() - interval '2 days' then
    return new;
  end if;
  who := coalesce(nullif((select business_name from public.vendors where id = new.vendor_id), ''), nullif(new.company, ''), nullif(new.name, ''), 'Another wholesaler');

  for o in
    select d.id from public.deals d
     where d.property_id = me.property_id and d.workspace_id = me.workspace_id
       and d.id <> me.id and d.archived_at is null
  loop
    insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, occurred_at, external_id)
    values (me.workspace_id, 'deal', o.id, 'note',
            'Also sent by ' || who || coalesce(' at ' || to_char(me.asking_price, 'FM$999,999,999'), ''),
            who || ' sent this house' || coalesce(' at ' || to_char(me.asking_price, 'FM$999,999,999'), '')
              || ' on ' || to_char(coalesce(me.submitted_at, me.created_at) at time zone 'America/Chicago', 'Mon FMDD') || '. Their submission is deal ' || me.id || '.',
            now(), 'shop:' || me.id || ':' || o.id)
    on conflict (workspace_id, kind, external_id) do nothing;
  end loop;

  select string_agg(coalesce(h.company, 'deal ' || h.deal_id)
                    || coalesce(' at ' || to_char(h.asking_price, 'FM$999,999,999'), '')
                    || ' (' || to_char(h.submitted_at at time zone 'America/Chicago', 'Mon FMDD') || ')', '; ')
    into others
    from public.deal_shop_history(me.id) h;
  if others is not null then
    insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, occurred_at, external_id)
    values (me.workspace_id, 'deal', me.id, 'note', 'Already shopped to us',
            'This house is already in CLOZR from: ' || others || '.', now(), 'shop:' || me.id || ':self')
    on conflict (workspace_id, kind, external_id) do nothing;
  end if;
  return new;
end;
$$;

drop trigger if exists deal_parties_shopped on public.deal_parties;
create trigger deal_parties_shopped
  after insert on public.deal_parties
  for each row when (new.role = 'wholesaler')
  execute function public.deal_parties_shopped();
