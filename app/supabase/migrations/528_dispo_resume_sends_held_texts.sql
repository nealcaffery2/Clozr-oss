-- 528: a dispo blast that resumes sends its held texts on the next tick, not
-- 15 minutes later, and a Telnyx top-up resumes it within a minute.

create or replace function public.dispo_campaign_resume_held()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_last timestamptz;
begin
  select max(send_at) into v_last
    from public.dispo_campaign_messages
   where campaign_id = new.id and status = 'queued' and send_at > now()
     and last_error in ('campaign paused', 'paused: Telnyx balance is too low');
  if v_last is null then return null; end if;
  update public.dispo_campaign_messages
     set send_at = send_at - (v_last - now())
   where campaign_id = new.id and status = 'queued' and send_at > now()
     and last_error in ('campaign paused', 'paused: Telnyx balance is too low');
  return null;
end $$;
revoke execute on function public.dispo_campaign_resume_held() from public, anon, authenticated;

drop trigger if exists dispo_campaigns_resume_held on public.dispo_campaigns;
create trigger dispo_campaigns_resume_held
  after update of status on public.dispo_campaigns
  for each row
  when (old.status = 'paused' and new.status = 'running')
  execute function public.dispo_campaign_resume_held();

select cron.unschedule('clozr-dispo-funds') where exists (select 1 from cron.job where jobname = 'clozr-dispo-funds');
select cron.schedule('clozr-dispo-funds', '* * * * *', 'select public.dispo_funds_kick()');
