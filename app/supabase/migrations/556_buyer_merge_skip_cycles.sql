-- 556: buyer merges skip pairs that point at each other, and rows that would
-- collide on a unique key.

create or replace function public.buyer_merge_apply()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  fk record;
  n integer;
begin
  drop table if exists _m;
  create temp table _m on commit drop as
    with p as (
      select m.dup_id, m.keeper_id from _buyer_merges m
        join buyers d on d.id = m.dup_id and d.archived_at is null
        join buyers k on k.id = m.keeper_id and k.archived_at is null
       where m.merged_at is null and m.dup_id <> m.keeper_id
    ), p2 as (
      -- A two-way pair keeps one direction: the lower id is the keeper.
      select * from p
       where not exists (select 1 from p r where r.dup_id = p.keeper_id and r.keeper_id = p.dup_id and p.dup_id < p.keeper_id)
    )
    select p2.dup_id, p2.keeper_id from p2 where p2.keeper_id not in (select dup_id from p2);
  select count(*) into n from _m;
  if n = 0 then return 0; end if;
  create index on _m (dup_id);
  create index on _m (keeper_id);

  update _buyer_merges m set dup_row = to_jsonb(b) from buyers b, _m where b.id = m.dup_id and _m.dup_id = m.dup_id;

  -- Unique keys first, so the move can't collide.
  perform _buyer_merge_dedupe('deal_buyer_matches', 'buyer_id', 'deal_id');
  perform _buyer_merge_dedupe('dispo_campaign_recipients', 'buyer_id', 'campaign_id');
  perform _buyer_merge_dedupe('buyer_markets', 'buyer_id', 'kind, lower(name), coalesce(upper(state), '''')');
  perform _buyer_merge_dedupe('buyer_phones', 'buyer_id', 'phone');
  perform _buyer_merge_dedupe('buyer_emails', 'buyer_id', 'email_key');
  perform _buyer_merge_dedupe('dispo_match_snapshot_rows', 'buyer_id', 'snapshot_id');
  perform _buyer_merge_dedupe('buyer_rule_states', 'buyer_id', 'rule_id');
  perform _buyer_merge_dedupe('walkthrough_invites', 'buyer_id', 'slot_id');
  perform _buyer_merge_dedupe('call_queue_items', 'buyer_id', 'user_id');
  perform _buyer_merge_dedupe('buyer_scores', 'buyer_id', '1');
  perform _buyer_merge_dedupe('compr_lifecycle_sends', 'buyer_id', 'workspace_id, stage, channel, cycle');
  perform _buyer_merge_dedupe('cal_booking_sends', 'buyer_id', 'booking_id, kind, channel');
  perform _buyer_merge_dedupe('deal_parties', 'buyer_id', 'deal_id, role, coalesce(source_id, ''''), coalesce(vendor_id, 0), coalesce(seller_id, 0), coalesce(user_id::text, '''')');
  update buyer_contacts c set is_primary = false from _m where c.buyer_id = _m.dup_id and c.is_primary;
  delete from ai_agent_enrollments a using _m
   where a.record_kind = 'buyer' and a.record_id = _m.dup_id
     and exists (select 1 from ai_agent_enrollments k where k.workspace_id = a.workspace_id and k.record_kind = 'buyer' and k.record_id = _m.keeper_id);
  delete from ai_agent_enrollments a using (
    select a.id, row_number() over (partition by m.keeper_id order by (a.status = 'active') desc, a.id desc) rn
      from ai_agent_enrollments a join _m m on a.record_kind = 'buyer' and a.record_id = m.dup_id
  ) r where a.id = r.id and r.rn > 1;

  -- Everything that points at a duplicate moves to the keeper.
  for fk in
    select c.conrelid::regclass::text tbl, a.attname col
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
     where c.contype = 'f' and c.confrelid = 'public.buyers'::regclass
  loop
    execute format('update %s t set %I = m.keeper_id from _m m where t.%I = m.dup_id', fk.tbl, fk.col, fk.col);
  end loop;
  update cal_booking_sends t set buyer_id = m.keeper_id from _m m where t.buyer_id = m.dup_id;
  update ai_agent_enrollments t set record_id = m.keeper_id from _m m where t.record_kind = 'buyer' and t.record_id = m.dup_id;
  update contact_opt_outs t set record_id = m.keeper_id from _m m where t.record_kind = 'buyer' and t.record_id = m.dup_id;

  -- The duplicates' own numbers and emails go on the keeper.
  insert into buyer_phones (workspace_id, buyer_id, phone, position, kind, source, is_dnc)
  select k.workspace_id, k.id, x.phone,
         (coalesce((select max(p.position) from buyer_phones p where p.buyer_id = k.id), 1) + row_number() over (partition by k.id order by x.dup_id))::smallint,
         'mobile', 'merge', false
    from (select distinct on (m.keeper_id, d.phone) m.keeper_id, m.dup_id, d.phone, d.phone_key
            from _m m join buyers d on d.id = m.dup_id where coalesce(d.phone, '') <> '' order by m.keeper_id, d.phone, m.dup_id) x
    join buyers k on k.id = x.keeper_id
   where coalesce(x.phone_key, '') <> coalesce(k.phone_key, '')
  on conflict (buyer_id, phone) do nothing;

  insert into buyer_emails (workspace_id, buyer_id, email, email_key, position, kind, source)
  select k.workspace_id, k.id, x.email, lower(x.email),
         (coalesce((select max(e.position) from buyer_emails e where e.buyer_id = k.id), 1) + row_number() over (partition by k.id order by x.dup_id))::smallint,
         'other', 'merge'
    from (select distinct on (m.keeper_id, lower(d.email)) m.keeper_id, m.dup_id, d.email
            from _m m join buyers d on d.id = m.dup_id where coalesce(d.email, '') <> '' order by m.keeper_id, lower(d.email), m.dup_id) x
    join buyers k on k.id = x.keeper_id
   where coalesce(k.email, '') <> '' and lower(x.email) <> lower(k.email)
  on conflict (buyer_id, email_key) do nothing;

  -- What the keeper takes from the group (read before the duplicates are archived).
  drop table if exists _k;
  create temp table _k on commit drop as
    select g.keeper_id,
           (select array_agg(distinct t) filter (where t is not null and t not in ('merged', 'compr-in-plan')) from buyers b2, unnest(coalesce(b2.tags, '{}')) t where b2.id = any(g.ids)) tags,
           (select array_agg(distinct mk) filter (where mk is not null) from buyers b2, unnest(coalesce(b2.markets, '{}')) mk where b2.id = any(g.ids)) markets,
           (select b2.status from buyers b2 where b2.id = any(g.ids)
             order by array_position(array['Paid', 'Free trial', 'Not interested', 'Interested', 'Contacted', 'Not contacted'], b2.status) nulls last limit 1) status,
           (select max(b2.last_activity_at) from buyers b2 where b2.id = any(g.ids)) last_activity_at,
           (select b2.email from buyers b2 where b2.id = any(g.ids) and coalesce(b2.email, '') <> '' order by b2.id = g.keeper_id desc, b2.id limit 1) email,
           (select b2.company from buyers b2 where b2.id = any(g.ids) and coalesce(b2.company, '') <> '' order by b2.id = g.keeper_id desc, b2.id limit 1) company
      from (select keeper_id, array_agg(dup_id) || keeper_id ids from _m group by keeper_id) g;

  update buyers d set archived_at = now(), phone = null, email = null,
         tags = array_append(array_remove(coalesce(d.tags, '{}'), 'compr-in-plan'), 'merged'), updated_at = now()
    from _m where d.id = _m.dup_id;

  update buyers k set
         tags = coalesce(x.tags, '{}'), markets = coalesce(x.markets, k.markets),
         last_activity_at = x.last_activity_at,
         email = coalesce(nullif(k.email, ''), x.email), company = coalesce(nullif(k.company, ''), x.company),
         updated_at = now()
    from _k x where k.id = x.keeper_id;
  -- The stage on its own so the stage triggers (417) see one move.
  update buyers k set status = x.status from _k x where k.id = x.keeper_id and x.status is not null and k.status is distinct from x.status;

  -- One plan at a time.
  with ranked as (
    select e.id, row_number() over (partition by e.buyer_id order by (e.status = 'active') desc, e.enrolled_at desc, e.id desc) rn
      from enrollments e where e.buyer_id in (select keeper_id from _k) and e.status in ('active', 'paused')
  ), ended as (
    update enrollments e set status = 'done', completed_at = now(), stopped_reason = 'merged'
      from ranked r where r.id = e.id and r.rn > 1
    returning e.id
  )
  delete from tasks t using ended where t.enrollment_id = ended.id and not t.done;
  update buyers b set tags = array_append(coalesce(b.tags, '{}'), 'compr-in-plan')
   where b.id in (select keeper_id from _k) and is_compr_ws(b.workspace_id) and not coalesce(b.tags, '{}') @> array['compr-in-plan']
     and exists (select 1 from enrollments e where e.buyer_id = b.id and e.status = 'active');

  update _buyer_merges m set merged_at = now() from _m where m.dup_id = _m.dup_id;
  return n;
end;
$function$;
