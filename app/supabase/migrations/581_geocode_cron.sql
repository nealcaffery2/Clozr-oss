-- 581: geocode backfill cron.

create or replace function public.geocode_kick(p_limit int default 1000)
returns void
language plpgsql
security definer
set search_path to 'public', 'extensions'
as $fn$
declare
  v_url text;
  v_key text;
begin
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'clozr_project_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'clozr_service_role_key';
  if v_url is null or v_key is null then return; end if;
  -- nothing to geocode: skip the call
  if not exists (select 1 from public.properties where lat is null and line1 is not null) then return; end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/geocode-properties',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body := jsonb_build_object('limit', p_limit, 'use_attom_fallback', false),
    timeout_milliseconds := 20000);
end
$fn$;

do $do$
begin
  perform cron.unschedule('clozr-geocode');
exception when others then null;
end
$do$;

select cron.schedule('clozr-geocode', '*/5 * * * *', 'select public.geocode_kick(1000)');
