-- 471: landlines are marked wherever they show up, and buyers on one get a
-- cell.

create or replace function public.mark_landline(p_workspace_id bigint, p_phone text)
returns integer language plpgsql security definer set search_path = public as $$
declare k text := public.normalize_phone(p_phone); n integer := 0; c integer;
begin
  if k is null then return 0; end if;
  -- Buyers: a row they already have turns landline; a main number with no row gets one.
  update public.buyer_phones set kind = 'landline' where workspace_id = p_workspace_id and phone_key = k and kind <> 'landline';
  get diagnostics c = row_count; n := n + c;
  insert into public.buyer_phones (workspace_id, buyer_id, phone, position, kind, source)
  select b.workspace_id, b.id, k, least(20, coalesce((select max(x.position) from public.buyer_phones x where x.buyer_id = b.id), 0) + 1), 'landline', 'carrier'
  from public.buyers b
  where b.workspace_id = p_workspace_id and b.phone_key = k
    and not exists (select 1 from public.buyer_phones x where x.buyer_id = b.id and x.phone_key = k)
  on conflict (buyer_id, phone) do update set kind = 'landline';
  get diagnostics c = row_count; n := n + c;
  -- Sellers, the same way (phone_key is set by trigger).
  update public.seller_phones set kind = 'landline', updated_at = now() where workspace_id = p_workspace_id and phone_key = k and kind is distinct from 'landline';
  get diagnostics c = row_count; n := n + c;
  insert into public.seller_phones (workspace_id, seller_id, phone, position, kind, source)
  select s.workspace_id, s.id, k, coalesce((select max(x.position) from public.seller_phones x where x.seller_id = s.id), 0) + 1, 'landline', 'carrier'
  from public.sellers s
  where s.workspace_id = p_workspace_id and s.phone_key = k
    and not exists (select 1 from public.seller_phones x where x.seller_id = s.id and x.phone_key = k)
  on conflict (seller_id, phone) do update set kind = 'landline';
  get diagnostics c = row_count; n := n + c;
  return n;
end $$;
revoke execute on function public.mark_landline(bigint, text) from public, anon, authenticated;

create or replace function public.find_cells_kick()
returns void language plpgsql security definer set search_path = public, extensions as $$
declare v_url text; v_key text;
begin
  if not exists (select 1 from public.buyer_phones where kind = 'landline') then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'clozr_project_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'clozr_service_role_key';
  if v_url is null or v_key is null then return; end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/genius-discover',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body := '{"action":"find_cells"}'::jsonb,
    timeout_milliseconds := 5000);
end $$;
revoke execute on function public.find_cells_kick() from public, anon, authenticated;

select cron.unschedule('clozr-find-cells') where exists (select 1 from cron.job where jobname = 'clozr-find-cells');
select cron.schedule('clozr-find-cells', '23 * * * *', 'select public.find_cells_kick()');
