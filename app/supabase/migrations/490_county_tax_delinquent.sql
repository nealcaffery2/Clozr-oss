-- 490: County tax delinquent properties, harvested from county and tax office
-- pages (app/tools/tax-harvest/harvest.py).

create table if not exists public.county_tax_delinquent (
  source         text not null,            -- 'harris_tx_tax_sale', one per harvested page
  account        text not null,            -- the county's tax account number
  state          text not null,            -- 'TX'
  county         text not null,            -- 'HARRIS' (upper case, no "County")
  street         text not null,
  city           text,
  zip            text,
  address_key    text not null,            -- addressKey() in _shared/property-search.ts
  status         text,                     -- the list's own wording: 'SALE 1', 'For Sale', 'Struck off'
  sale_date      date,
  cause          text,                     -- court cause number
  amount_due     numeric,                  -- minimum bid or taxes owed
  adjudged_value numeric,
  fetched_at     timestamptz not null default now(),
  primary key (source, account)
);
create index if not exists county_tax_delinquent_place on public.county_tax_delinquent (state, county);
create index if not exists county_tax_delinquent_address on public.county_tax_delinquent (address_key);
alter table public.county_tax_delinquent enable row level security;
revoke all on public.county_tax_delinquent from anon, authenticated;
