-- 575: two guards on the seller matcher (resolve_or_create_seller, 571).

do $mig$
declare
  src text;
  key_line constant text := $l$then v_key := null; end if;$l$;
  key_add  constant text := $l$then v_key := null; end if;
  if v_mode <> 'wholesaler' and lower(coalesce(v_company, '')) ~ '\m(family trust|living trust|revocable|irrevocable|trustee|heirs|estate of)\M' then v_key := null; end if;$l$;
  ven_line constant text := $l$where dp.vendor_id = v_vendor and dp.role = 'wholesaler' and d.seller_id is not null and d.workspace_id = p_workspace_id$l$;
  ven_add  constant text := $l$where dp.vendor_id = v_vendor and dp.role = 'wholesaler' and d.seller_id is not null and d.workspace_id = p_workspace_id
               and (select count(distinct d2.seller_id) from public.deal_parties p2 join public.deals d2 on d2.id = p2.deal_id
                     where p2.vendor_id = v_vendor and p2.role = 'wholesaler' and d2.workspace_id = p_workspace_id) <= 50$l$;
begin
  select pg_get_functiondef('public.resolve_or_create_seller(bigint, jsonb)'::regprocedure) into src;
  if position('estate of' in src) = 0 then
    if position(key_line in src) = 0 then raise exception '575: the name key line was not found in resolve_or_create_seller'; end if;
    src := replace(src, key_line, key_add);
  end if;
  if position('p2.vendor_id = v_vendor' in src) = 0 then
    if position(ven_line in src) = 0 then raise exception '575: the vendor fallback line was not found in resolve_or_create_seller'; end if;
    src := replace(src, ven_line, ven_add);
  end if;
  execute src;
end $mig$;
