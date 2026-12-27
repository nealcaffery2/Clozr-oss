-- 491: County tax delinquent matching: one rule, in the database, for both
-- sides.

create or replace function public.ps_address_tokens(street text)
returns text[] language sql immutable as $$
  select coalesce(array_agg(coalesce(m.short, w.word) order by coalesce(m.short, w.word)), '{}')
  from unnest(string_to_array(trim(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(
      upper(coalesce(street, '')),
      '(\s+(APT|APARTMENT|UNIT|STE|SUITE|BLDG|TRLR)\.?\s*\S+|\s*#\s*\S+)\s*$', ''),
      '\mCOUNTY\s+(ROAD|RD)\M', 'CR', 'g'),
      '\mPRIVATE\s+(ROAD|RD)\M', 'PR', 'g'),
      '\mFARM\s+TO\s+MARKET(\s+(ROAD|RD))?\M|\mFM\s+(ROAD|RD)\M', 'FM', 'g'),
    '[^A-Z0-9]+', ' ', 'g')), ' ')) as w(word)
  left join (values
    ('NORTH','N'),('SOUTH','S'),('EAST','E'),('WEST','W'),('NORTHEAST','NE'),('NORTHWEST','NW'),('SOUTHEAST','SE'),('SOUTHWEST','SW'),
    ('STREET','ST'),('STR','ST'),('ROAD','RD'),('AVENUE','AVE'),('AV','AVE'),('BOULEVARD','BLVD'),('DRIVE','DR'),('LANE','LN'),
    ('COURT','CT'),('CIRCLE','CIR'),('PLACE','PL'),('TERRACE','TER'),('TRAIL','TRL'),('PARKWAY','PKWY'),('PKY','PKWY'),
    ('HIGHWAY','HWY'),('FREEWAY','FWY'),('EXPRESSWAY','EXPY'),('SQUARE','SQ'),('COVE','CV'),
    ('CROSSING','XING'),('POINT','PT'),('RIDGE','RDG'),('CREEK','CRK'),('HEIGHTS','HTS'),('HOLLOW','HOLW'),('BEND','BND'),
    ('GLEN','GLN'),('GROVE','GRV'),('VALLEY','VLY'),('VIEW','VW'),('VILLAGE','VLG'),
    ('MEADOW','MDW'),('MEADOWS','MDWS'),('ESTATES','EST'),('FOREST','FRST'),('GARDENS','GDNS'),('HILL','HL'),('HILLS','HLS'),
    ('LAKE','LK'),('LANDING','LNDG'),('MOUNT','MT'),('MOUNTAIN','MTN'),('SPRING','SPG'),('SPRINGS','SPGS'),('TRACE','TRCE'),
    ('SAINT','ST'),('FORT','FT')
  ) as m(long, short) on m.long = w.word
  where w.word <> ''
$$;

create or replace function public.ps_address_key(street text, zip text)
returns text language sql immutable as $$
  select array_to_string(array(
    select t from unnest(public.ps_address_tokens(street)) as t
    where t not in ('N','S','E','W','NE','NW','SE','SW') order by t), ' ')
    || '|' || left(coalesce(zip, ''), 5)
$$;

create or replace function public.ps_address_dirs(street text)
returns text language sql immutable as $$
  select array_to_string(array(
    select t from unnest(public.ps_address_tokens(street)) as t
    where t in ('N','S','E','W','NE','NW','SE','SW') order by t), ' ')
$$;

alter table public.county_tax_delinquent add column if not exists account_key text;

create or replace function public.county_tax_delinquent_keys()
returns trigger language plpgsql as $$
begin
  new.address_key := public.ps_address_key(new.street, new.zip);
  new.account_key := nullif(regexp_replace(upper(new.account), '[^A-Z0-9]', '', 'g'), '');
  return new;
end $$;

drop trigger if exists county_tax_delinquent_keys on public.county_tax_delinquent;
create trigger county_tax_delinquent_keys before insert or update on public.county_tax_delinquent
  for each row execute function public.county_tax_delinquent_keys();

-- Re-key what is already there.
update public.county_tax_delinquent set street = street;
create index if not exists county_tax_delinquent_account on public.county_tax_delinquent (state, county, account_key);

create or replace function public.county_tax_lookup(p jsonb)
returns table (idx int, status text, sale_date date, amount_due numeric)
language sql stable as $$
  select (x.ord - 1)::int, t.status, t.sale_date, t.amount_due
  from jsonb_array_elements(p) with ordinality as x(j, ord)
  cross join lateral (
    select c.status, c.sale_date, c.amount_due
    from public.county_tax_delinquent c
    where (c.state = upper(x.j->>'state') and c.county = x.j->>'county'
           and c.account_key = nullif(regexp_replace(upper(coalesce(x.j->>'apn', '')), '[^A-Z0-9]', '', 'g'), ''))
       -- Same words and ZIP, with a street and a ZIP on both sides, and directions that agree or are missing on one side.
       or (c.address_key = public.ps_address_key(x.j->>'street', x.j->>'zip') and c.address_key !~ '^\||\|$'
           and (public.ps_address_dirs(c.street) = public.ps_address_dirs(x.j->>'street')
                or public.ps_address_dirs(c.street) = '' or public.ps_address_dirs(x.j->>'street') = ''))
    order by c.sale_date desc nulls last
    limit 1
  ) t
$$;
revoke all on function public.county_tax_lookup(jsonb) from public, anon, authenticated;
