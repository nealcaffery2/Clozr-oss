-- 464: Bounce-paused cold mailboxes and domains rewarm and come back on their
-- own.

alter table public.cold_mailboxes add column if not exists health_since timestamptz;
alter table public.cold_domains add column if not exists health_since timestamptz;

create or replace function public.cold_pool_health(p_workspace bigint, p_since7 timestamptz, p_since30 timestamptz)
returns json
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with box as (
    select m.id, m.domain_id, m.email, m.paused, m.health_since box_since, d.health_since dom_since
      from public.cold_mailboxes m
      left join public.cold_domains d on d.id = m.domain_id
     where m.workspace_id = p_workspace
  ),
  s0 as (
    select c.*, b.domain_id,
           c.sent_at >= coalesce(b.box_since, '-infinity') as box_ok,
           c.sent_at >= coalesce(b.dom_since, '-infinity') as dom_ok
      from public.cold_sends c
      join box b on b.id = c.mailbox_id
     where c.workspace_id = p_workspace and c.sent_at >= p_since30
  ),
  s as (
    select c.mailbox_id, c.domain_id, c.box_ok, c.dom_ok,
           c.status is distinct from 'failed' as live,
           c.sent_at >= p_since7 and c.status is distinct from 'failed' as wk,
           coalesce(c.status = 'bounced', false) or c.bounced_at is not null as bounced,
           coalesce(c.status = 'replied', false) or c.replied_at is not null as replied,
           c.complained_at is not null as complained,
           row_number() over (partition by c.mailbox_id, c.box_ok order by c.sent_at desc, c.id desc) as box_rank,
           row_number() over (partition by c.domain_id, c.dom_ok order by c.sent_at desc, c.id desc) as domain_rank
      from s0 c
  ),
  u as (
    select r.mailbox_id, count(*)::int as n
      from public.cold_replies r
     where r.workspace_id = p_workspace and r.classification = 'unsubscribe' and r.received_at >= p_since30
     group by r.mailbox_id
  ),
  bm as (
    select b.id, b.domain_id, b.email, b.paused,
           count(*) filter (where s.wk)::int as sent7d,
           count(*) filter (where s.wk and s.bounced)::int as bounced7d,
           count(*) filter (where s.box_rank <= 50 and s.bounced)::int as hard50,
           count(*) filter (where s.live)::int as bulk30d,
           count(*) filter (where s.wk and s.complained)::int as complaints7d,
           count(*) filter (where s.wk and s.replied)::int as replied7d
      from box b
      left join s on s.mailbox_id = b.id and s.box_ok
     group by b.id, b.domain_id, b.email, b.paused
  ),
  bd as (
    select d.id, d.paused,
           count(s.domain_id) filter (where s.wk)::int as sent7d,
           count(s.domain_id) filter (where s.wk and s.bounced)::int as bounced7d,
           count(s.domain_id) filter (where s.domain_rank <= 50 and s.bounced)::int as hard50,
           count(s.domain_id) filter (where s.live)::int as bulk30d,
           count(s.domain_id) filter (where s.wk and s.complained)::int as complaints7d,
           count(s.domain_id) filter (where s.wk and s.replied)::int as replied7d
      from public.cold_domains d
      left join s on s.domain_id = d.id and s.dom_ok
     where d.workspace_id = p_workspace
     group by d.id, d.paused
  )
  select json_build_object(
    'mailboxes', coalesce((
      select json_agg(json_build_object(
               'id', bm.id, 'domainId', bm.domain_id, 'email', bm.email, 'paused', bm.paused,
               'sent7d', bm.sent7d, 'bounced7d', bm.bounced7d, 'hardInLast50', bm.hard50, 'bulk30d', bm.bulk30d,
               'unsub30d', coalesce(u.n, 0), 'complaints7d', bm.complaints7d, 'replied7d', bm.replied7d
             ) order by bm.id)
        from bm left join u on u.mailbox_id = bm.id
    ), '[]'::json),
    'domains', coalesce((
      select json_agg(json_build_object(
               'id', bd.id, 'paused', bd.paused,
               'sent7d', bd.sent7d, 'bounced7d', bd.bounced7d, 'hardInLast50', bd.hard50, 'bulk30d', bd.bulk30d,
               'unsub30d', coalesce((select sum(u.n) from u join box b on b.id = u.mailbox_id where b.domain_id = bd.id), 0)::int,
               'complaints7d', bd.complaints7d, 'replied7d', bd.replied7d
             ) order by bd.id)
        from bd
    ), '[]'::json)
  );
$$;

revoke all on function public.cold_pool_health(bigint, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.cold_pool_health(bigint, timestamptz, timestamptz) to service_role;

create or replace function public.cold_rewarm_return(p_workspace bigint default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_domains text[];
  v_boxes text[];
begin
  with cfg as (
    select s.workspace_id,
           coalesce(nullif(s.deliverability->>'rewarm_days', '')::int, 7) days,
           coalesce(nullif(s.deliverability->>'rewarm_min_score', '')::int, 90) min_score
      from cold_workspace_settings s
     where p_workspace is null or s.workspace_id = p_workspace
  ), ready as (
    select d.id, d.domain
      from cold_domains d join cfg on cfg.workspace_id = d.workspace_id
     where d.paused and d.paused_auto and d.paused_reason ~* 'bounce'
       and d.paused_at < now() - make_interval(days => cfg.days)
       and exists (select 1 from cold_mailboxes m where m.domain_id = d.id)
       and not exists (select 1 from cold_mailboxes m where m.domain_id = d.id
                        and (coalesce(m.warmup_score, 0) < cfg.min_score or coalesce(m.warmup_spam_14d, 0) > 0
                             or (m.paused and coalesce(m.paused_reason, '') !~* 'bounce')))
  ), upd as (
    update cold_domains d set paused = false, paused_auto = false, paused_reason = null, paused_at = null, health_since = now()
      from ready r where d.id = r.id
    returning d.id, d.domain
  ), boxes as (
    update cold_mailboxes m set health_since = now(), ramp_started_on = current_date,
           paused = case when m.paused_auto and m.paused_reason ~* 'bounce' then false else m.paused end,
           paused_auto = case when m.paused_auto and m.paused_reason ~* 'bounce' then false else m.paused_auto end,
           paused_reason = case when m.paused_auto and m.paused_reason ~* 'bounce' then null else m.paused_reason end,
           paused_at = case when m.paused_auto and m.paused_reason ~* 'bounce' then null else m.paused_at end
      from upd where m.domain_id = upd.id
    returning 1
  )
  select coalesce(array_agg(domain), '{}') into v_domains from upd;

  with cfg as (
    select s.workspace_id,
           coalesce(nullif(s.deliverability->>'rewarm_days', '')::int, 7) days,
           coalesce(nullif(s.deliverability->>'rewarm_min_score', '')::int, 90) min_score
      from cold_workspace_settings s
     where p_workspace is null or s.workspace_id = p_workspace
  ), upd as (
    update cold_mailboxes m set paused = false, paused_auto = false, paused_reason = null, paused_at = null,
           health_since = now(), ramp_started_on = current_date
      from cfg
     where cfg.workspace_id = m.workspace_id
       and m.paused and m.paused_auto and m.paused_reason ~* 'bounce'
       and m.paused_at < now() - make_interval(days => cfg.days)
       and coalesce(m.warmup_score, 0) >= cfg.min_score and coalesce(m.warmup_spam_14d, 0) = 0
       and not exists (select 1 from cold_domains d where d.id = m.domain_id and d.paused)
    returning m.email
  )
  select coalesce(array_agg(email), '{}') into v_boxes from upd;

  return jsonb_build_object('domains', v_domains, 'mailboxes', v_boxes, 'at', now());
end $$;

revoke all on function public.cold_rewarm_return(bigint) from public, anon, authenticated;
grant execute on function public.cold_rewarm_return(bigint) to service_role;

select cron.unschedule('clozr-cold-rewarm-return') where exists (select 1 from cron.job where jobname = 'clozr-cold-rewarm-return');
select cron.schedule('clozr-cold-rewarm-return', '0 13 * * *', $cron$select public.cold_rewarm_return()$cron$);
