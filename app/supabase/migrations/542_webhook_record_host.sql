-- 542: webhook_record_host: links in webhook payloads open your own install.
-- The host is the Vault secret clozr_app_url (SETUP.md step 4).

create or replace function public.webhook_record_url(p_kind text, p_id bigint)
returns text
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select rtrim(coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'clozr_app_url'), 'https://your-clozr-site.example.com'), '/')
      || case
           when p_id is null then null
           when p_kind = 'seller' then '/app/people/s' || p_id
           when p_kind = 'deal' then '/app/deals/d' || p_id
           when p_kind = 'buyer' then '/app/buyers/b' || p_id
           else '/app'
         end
$$;

revoke all on function public.webhook_record_url(text, bigint) from public, anon, authenticated;
