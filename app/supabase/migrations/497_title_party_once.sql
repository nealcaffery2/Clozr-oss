-- 497: One title address per deal, and one auto-added title contact per
-- company.

delete from public.deal_parties p
using (
  select id, row_number() over (
    partition by deal_id, lower(email)
    order by (source is distinct from 'gmail') desc, id
  ) as n
  from public.deal_parties
  where role = 'title' and email is not null and btrim(email) <> ''
) d
where p.id = d.id and d.n > 1;

create unique index if not exists deal_parties_title_email_uidx
  on public.deal_parties (deal_id, lower(email))
  where role = 'title';

create or replace function public.deal_party_note_title(
  p_ws bigint,
  p_deal bigint,
  p_vendor bigint,
  p_name text,
  p_company text,
  p_email text,
  p_source_id text
) returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_email text := lower(btrim(p_email));
  v_domain text := lower(split_part(v_email, '@', 2));
  v_company text := lower(btrim(coalesce(p_company, '')));
  v_id bigint;
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    return null;
  end if;
  if p_deal is null then
    return null;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_deal::text || ':' || v_domain, 0));
  if exists (
    select 1
      from public.deal_parties dp
      left join public.vendors v on v.id = dp.vendor_id
     where dp.deal_id = p_deal
       and dp.role = 'title'
       and (
         lower(split_part(btrim(coalesce(dp.email, '')), '@', 2)) = v_domain
         or (v_company <> '' and lower(btrim(coalesce(dp.company, ''))) = v_company)
         or (v_company <> '' and lower(btrim(coalesce(v.business_name, ''))) = v_company)
         or exists (
           select 1
             from regexp_split_to_table(coalesce(v.email, ''), '[;,\s]+') addr
            where lower(split_part(btrim(addr), '@', 2)) = v_domain
              and v_domain <> ''
         )
       )
  ) then
    return null;
  end if;
  insert into public.deal_parties (
    workspace_id, deal_id, role, vendor_id, name, company, email, source, source_id
  ) values (
    p_ws, p_deal, 'title', p_vendor, nullif(btrim(p_name), ''), nullif(btrim(p_company), ''),
    v_email, 'gmail', p_source_id
  )
  on conflict (deal_id, (lower(email))) where role = 'title' do nothing
  returning id into v_id;
  return v_id;
end;
$$;

revoke all on function public.deal_party_note_title(bigint, bigint, bigint, text, text, text, text) from public, anon, authenticated;
grant execute on function public.deal_party_note_title(bigint, bigint, bigint, text, text, text, text) to service_role;

notify pgrst, 'reload schema';
