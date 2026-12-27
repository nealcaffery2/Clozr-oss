-- 508: Partner contacts and wholesaler rows carry the vendor's contact.

update public.deal_parties dp
   set name  = coalesce(dp.name, nullif(btrim(v.contact_name), '')),
       phone = coalesce(dp.phone, nullif(btrim(v.phone), '')),
       email = coalesce(dp.email, nullif(lower(btrim(v.email)), ''))
  from public.vendors v
 where v.id = dp.vendor_id
   and dp.role = 'wholesaler'
   and ((dp.name is null and nullif(btrim(v.contact_name), '') is not null)
     or (dp.phone is null and nullif(btrim(v.phone), '') is not null)
     or (dp.email is null and nullif(btrim(v.email), '') is not null));

-- Partner contacts: only one tied to a single vendor, so a contact two
-- partners' deals share never takes one partner's number by chance. A phone
-- is unique per workspace (sellers_phone_uniq), so a number another seller
-- already holds stays off, and two contacts of one vendor take it once.
create temporary table _partner_reach as
select s.id as seller_id, s.workspace_id,
       nullif(btrim(v.phone), '') as phone, nullif(lower(btrim(v.email)), '') as email
  from (
    select d.seller_id, min(dp.vendor_id) as vendor_id
      from public.deal_parties dp
      join public.deals d on d.id = dp.deal_id
     where dp.role = 'wholesaler' and dp.vendor_id is not null and d.seller_id is not null
     group by d.seller_id
    having count(distinct dp.vendor_id) = 1
  ) o
  join public.sellers s on s.id = o.seller_id and 'Partner' = any(s.tags)
  join public.vendors v on v.id = o.vendor_id;

update public.sellers s
   set phone = r.phone
  from (
    select distinct on (workspace_id, public.normalize_phone(phone)) seller_id, workspace_id, phone
      from _partner_reach
     where phone is not null and public.normalize_phone(phone) is not null
     order by workspace_id, public.normalize_phone(phone), seller_id
  ) r
 where s.id = r.seller_id and s.phone is null
   and not exists (select 1 from public.sellers o
                    where o.workspace_id = r.workspace_id and o.phone_key = public.normalize_phone(r.phone));

update public.sellers s
   set email = r.email
  from _partner_reach r
 where s.id = r.seller_id and s.email is null and r.email is not null;

drop table _partner_reach;
