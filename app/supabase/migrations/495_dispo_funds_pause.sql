-- 495: A dispo blast pauses when the Telnyx balance cannot cover it, and
-- resumes on its own once the balance can.

alter table public.dispo_campaigns
  add column if not exists pause_reason text;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'dispo_campaigns_pause_reason_chk') then
    alter table public.dispo_campaigns
      add constraint dispo_campaigns_pause_reason_chk
      check (pause_reason is null or pause_reason = 'insufficient_funds');
  end if;
end $$;

create index if not exists dispo_campaigns_funds_pause_idx
  on public.dispo_campaigns (id)
  where status = 'paused' and pause_reason = 'insufficient_funds';

create or replace function public.dispo_campaign_pause_guard()
returns trigger
language plpgsql
as $$
begin
  -- A person changing the status is not an auto-resume. The service role is
  -- the only writer of 'insufficient_funds'.
  if auth.role() is distinct from 'service_role' then
    if new.status is distinct from old.status then
      new.pause_reason := null;
    else
      new.pause_reason := old.pause_reason;
    end if;
  end if;
  if new.status is distinct from 'paused' then
    new.pause_reason := null;
  end if;
  return new;
end $$;

drop trigger if exists dispo_campaigns_pause_guard on public.dispo_campaigns;
create trigger dispo_campaigns_pause_guard
  before update on public.dispo_campaigns
  for each row execute function public.dispo_campaign_pause_guard();

create or replace function public.dispo_funds_kick()
returns void
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare v_url text; v_key text;
begin
  if not exists (
    select 1 from public.dispo_campaigns
     where status = 'paused' and pause_reason = 'insufficient_funds'
  ) then return; end if;
  select decrypted_secret into v_url from vault.decrypted_secrets where name = 'clozr_project_url';
  select decrypted_secret into v_key from vault.decrypted_secrets where name = 'clozr_service_role_key';
  if v_url is null or v_key is null then return; end if;
  perform net.http_post(
    url := rtrim(v_url, '/') || '/functions/v1/telnyx-billing',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || v_key),
    body := '{"action":"dispo_funds"}'::jsonb,
    timeout_milliseconds := 5000);
end $$;
revoke execute on function public.dispo_funds_kick() from public, anon, authenticated;

select cron.unschedule('clozr-dispo-funds') where exists (select 1 from cron.job where jobname = 'clozr-dispo-funds');
select cron.schedule('clozr-dispo-funds', '*/5 * * * *', 'select public.dispo_funds_kick()');
