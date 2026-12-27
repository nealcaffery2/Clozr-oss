-- 580: a name-check plan can still send the next text to someone who has not
-- answered.

create or replace view public.plan_ready_tasks with (security_invoker = true) as
select tk.id, tk.due_at, tk.workspace_id, s.channel,
       (coalesce(tk.notes, '') like '%Waiting: no warmed inbox has room%') as inbox_full
  from public.tasks tk
  join public.enrollments en on en.id = tk.enrollment_id
  join public.action_plan_steps s on s.id = tk.plan_step_id
  join public.action_plans p on p.id = en.plan_id
  join public.workspaces w on w.id = tk.workspace_id
  -- The step before this one on the same channel: still open, or when it finished.
  left join lateral (
    select bool_or(not t2.done) as open,
           (array_agg(s2.position order by s2.position desc))[1] as pos,
           (array_agg(t2.completed_at order by s2.position desc))[1] as done_at
      from public.tasks t2
      join public.action_plan_steps s2 on s2.id = t2.plan_step_id
     where t2.enrollment_id = tk.enrollment_id
       and s.channel in ('email', 'sms')
       and s2.channel = s.channel
       and s2.position < s.position
  ) prev on true
 where tk.done = false
   and tk.due_at <= now()
   and en.status = 'active'
   and p.active
   and s.channel in ('email', 'sms', 'tag', 'assign', 'stage')
   and (tk.plan_claim_at is null or tk.plan_claim_at < now() - interval '10 minutes')
   and (
     coalesce(p.settings->>'auto_send', '') = 'true'
     or (
       coalesce(p.settings->>'auto_send', '') <> 'false'
       and coalesce(w.settings->>'buyer_profile', '') = 'compr'
     )
   )
   -- In order.
   and not coalesce(prev.open, false)
   -- A name check: nothing after the opener until they say yes, unless the plan sends anyway.
   and (s.position = 0 or en.confirmed_at is not null or coalesce(p.settings->>'confirm_first', '') <> 'true'
        or coalesce(p.settings->>'send_unconfirmed', '') = 'true')
   -- The wait runs from the real finish of the step before. After a name
   -- check the answer is the trigger, so the next step does not wait again.
   and (
     prev.done_at is null
     or (prev.pos = 0 and coalesce(p.settings->>'confirm_first', '') = 'true' and en.confirmed_at is not null)
     or now() >= prev.done_at + make_interval(mins => (
          select coalesce(sum(x.delay_minutes), 0)::integer
            from public.action_plan_steps x
           where x.plan_id = s.plan_id and x.position > prev.pos and x.position <= s.position))
   );

revoke all on public.plan_ready_tasks from anon, authenticated;
