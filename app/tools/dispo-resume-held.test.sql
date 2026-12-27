-- Migration 528: a paused blast that resumes sends its held texts now.
-- Always rolls back: the DO block ends by raising PASS or FAIL, so nothing it
-- wrote is kept. Run against a database with 528 applied, with any finished
-- campaign id that has at least 3 message rows:
--   psql "$DB" -v cid=19 -f tools/dispo-resume-held.test.sql
-- (or paste it into the SQL editor with the id filled in).
begin;
select set_config('test.cid', :'cid', true);
do $$
declare
  cid bigint := current_setting('test.cid')::bigint;
  ids bigint[];
  a timestamptz; b timestamptz; f timestamptz;
begin
  select array_agg(id order by id) into ids
    from (select id from public.dispo_campaign_messages where campaign_id = cid order by id limit 3) x;
  if coalesce(array_length(ids, 1), 0) < 3 then raise exception 'FAIL: campaign % needs 3 message rows', cid; end if;

  -- Two rows the pause held, one follow-up queued for later.
  update public.dispo_campaign_messages set status = 'queued', send_at = now() + interval '5 minutes', last_error = 'campaign paused' where id = ids[1];
  update public.dispo_campaign_messages set status = 'queued', send_at = now() + interval '10 minutes', last_error = 'paused: Telnyx balance is too low' where id = ids[2];
  update public.dispo_campaign_messages set status = 'queued', send_at = now() + interval '1 hour', last_error = null where id = ids[3];

  update public.dispo_campaigns set status = 'paused' where id = cid;
  update public.dispo_campaigns set status = 'running' where id = cid;

  select send_at into a from public.dispo_campaign_messages where id = ids[1];
  select send_at into b from public.dispo_campaign_messages where id = ids[2];
  select send_at into f from public.dispo_campaign_messages where id = ids[3];
  if b <> now() then raise exception 'FAIL: last held row should be due now, got %', b; end if;
  if b - a <> interval '5 minutes' then raise exception 'FAIL: held rows lost their order/spacing (% then %)', a, b; end if;
  if f <> now() + interval '1 hour' then raise exception 'FAIL: the follow-up moved to %', f; end if;

  -- running -> paused -> running with nothing held is a no-op.
  update public.dispo_campaigns set status = 'paused' where id = cid;
  update public.dispo_campaigns set status = 'running' where id = cid;
  if (select send_at from public.dispo_campaign_messages where id = ids[3]) <> f then raise exception 'FAIL: second resume moved the follow-up'; end if;

  raise exception 'PASS: held texts due now in order, follow-up untouched';
end $$;
rollback;
