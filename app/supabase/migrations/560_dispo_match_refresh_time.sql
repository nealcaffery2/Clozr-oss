-- 560: The nightly buyer-match refresh gets a longer statement timeout.

select cron.unschedule('clozr-dispo-match-refresh')
 where exists (select 1 from cron.job where jobname = 'clozr-dispo-match-refresh');
select cron.schedule('clozr-dispo-match-refresh', '47 10 * * *',
  $$set statement_timeout = '20min'; select public.dispo_match_refresh()$$);
