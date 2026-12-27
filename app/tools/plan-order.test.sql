-- Migration 568: plan steps go in order, a wait runs from the real send, and a
-- name check waits for the answer. Always rolls back: the DO block ends by
-- raising PASS or FAIL, so nothing it wrote is kept. Run against a database
-- with 568 applied; set ws below to one of your workspace ids:
--   psql "$DB" -f tools/plan-order.test.sql
-- (or paste it into the SQL editor).
-- The workspace needs settings.buyer_profile = 'compr', the profile whose buyers can be parked.
begin;
do $$
declare
  ws constant bigint := 1;
  p bigint; pe bigint; b bigint; e bigint; c bigint := 0;
  s0 bigint; s1 bigint; s2 bigint;
  got text;
  r record;
begin
  -- The classifier, on sample replies.
  for r in select * from (values
      ('Yes', 'yes'), ('hey, yes it is.', 'yes'), ('Hi who is this?', 'yes'), ('And who''s this, please?', 'yes'),
      ('?', 'yes'), ('How can I help you?', 'yes'), ('Good afternoon what can I do for you?', 'yes'),
      ('Hello, yes this is Pat with Sample Homes!', 'yes'), ('So why are you contacting me?', 'yes'),
      ('No', 'wrong'), ('wrong number', 'wrong'), ('Hi im not Sam', 'wrong'), ('Not Alex', 'wrong'),
      -- Their own tool's sign-off is not a request to us.
      ('Yes this is Alex with Sample Properties Reply STOP to unsubscribe.', 'yes'),
      ('How can i help you? Reply STOP to unsubscribe. Thanks, Sample Deals', 'yes'),
      ('This is Sam that''s correct! Who is this? Example LLC Reply STOP to unsubscribe.', 'yes'),
      ('Hi Pat is one of my assistants. This is Sam you are speaking to right now. Who am i speaking with? Sam with Sample Offers Reply STOP to unsubscribe.', 'yes'),
      ('Stop Reply STOP to unsubscribe. Thanks, Example & Sons', 'no'),
      ('Who’s this ', 'yes'), ('Whose asking', 'yes'), ('You''ve reached Sample Homebuyers. What can we help you with?', 'yes'),
      ('Stop', 'no'), ('not interested', 'no'), ('I''m not interested', 'no'), ('please stop texting me', 'no'),
      ('I have a house at 12 Main to sell', null), ('ok see you tomorrow', null)
    ) v(body, want)
  loop
    got := public.plan_confirm_reply(r.body);
    if got is distinct from r.want then raise exception 'FAIL: "%" read as %, want %', r.body, got, r.want; end if;
  end loop;

  if public.compr_says_not_interested('Hi there, yes it is. Reply STOP to unsubscribe. Thanks, Example Properties Inc.') then
    raise exception 'FAIL: a sign-off "Reply STOP to unsubscribe." was read as not interested';
  end if;
  if not public.compr_says_not_interested('unsubscribe') then raise exception 'FAIL: "unsubscribe" is still a no'; end if;

  -- A three-text plan with a name check: 0 wait, 0 wait, 5 minutes.
  insert into public.action_plans (workspace_id, name, active, settings)
  values (ws, 'zz plan-order test', true, '{"confirm_first": true, "stop_on_reply": true, "auto_send": "true"}') returning id into p;
  insert into public.action_plan_steps (workspace_id, plan_id, position, channel, delay_minutes, delay_hours, body) values (ws, p, 0, 'sms', 0, 0, 'Hey, this is {{first_name}} right?') returning id into s0;
  insert into public.action_plan_steps (workspace_id, plan_id, position, channel, delay_minutes, delay_hours, body) values (ws, p, 1, 'sms', 0, 0, 'pitch') returning id into s1;
  insert into public.action_plan_steps (workspace_id, plan_id, position, channel, delay_minutes, delay_hours, body) values (ws, p, 2, 'sms', 5, 0, 'book') returning id into s2;

  -- 1. Yes: opener, then the pitch on the answer, then the third 5 minutes after the pitch.
  insert into public.buyers (workspace_id, name, phone, status) values (ws, 'Zz Yes', '+12105550141', 'Not contacted') returning id into b;
  insert into public.enrollments (workspace_id, plan_id, buyer_id) values (ws, p, b) returning id into e;
  if e is null then raise exception 'FAIL: test enrolment was refused'; end if;
  insert into public.tasks (workspace_id, title, task_type, due_at, notes, enrollment_id, plan_step_id, buyer_id)
  select ws, 'zz', 'text', now() - interval '1 minute', 'x', e, s.id, b from public.action_plan_steps s where s.plan_id = p;

  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '0' then raise exception 'FAIL: at enrolment only the opener may send, got [%]', got; end if;

  update public.tasks set done = true, completed_at = now() where enrollment_id = e and plan_step_id = s0;
  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '' then raise exception 'FAIL: nothing may send before they answer, got [%]', got; end if;

  c := c + 1;
  insert into public.communications (workspace_id, channel, source, source_id, direction, body, buyer_id, from_phone, occurred_at)
  values (ws, 'sms', 'test', 'plan-order-' || c, 'inbound', 'Hey, who is this?', b, '+12105550141', now());
  if (select confirmed_at from public.enrollments where id = e) is null then raise exception 'FAIL: "who is this?" did not confirm'; end if;
  if (select status from public.enrollments where id = e) <> 'active' then raise exception 'FAIL: a yes ended the plan'; end if;
  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '1' then raise exception 'FAIL: after a yes only the second text may send, got [%]', got; end if;

  update public.tasks set done = true, completed_at = now() where enrollment_id = e and plan_step_id = s1;
  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '' then raise exception 'FAIL: the third text went with the second, got [%]', got; end if;

  update public.tasks set completed_at = now() - interval '6 minutes' where enrollment_id = e and plan_step_id = s1;
  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '2' then raise exception 'FAIL: 5 minutes after the second text the third may send, got [%]', got; end if;

  -- 2. "No": the plan stops, the number is wrong, nobody is opted out, Flying Dutchman takes them.
  insert into public.buyers (workspace_id, name, phone, status) values (ws, 'Zz No', '+12105550142', 'Not contacted') returning id into b;
  insert into public.enrollments (workspace_id, plan_id, buyer_id) values (ws, p, b) returning id into e;
  insert into public.tasks (workspace_id, title, task_type, due_at, notes, enrollment_id, plan_step_id, buyer_id, done, completed_at)
  values (ws, 'zz', 'text', now(), 'x', e, s0, b, true, now()), (ws, 'zz', 'text', now(), 'x', e, s1, b, false, null);
  c := c + 1;
  insert into public.communications (workspace_id, channel, source, source_id, direction, body, buyer_id, from_phone, occurred_at)
  values (ws, 'sms', 'test', 'plan-order-' || c, 'inbound', 'No', b, '+12105550142', now());
  select status || '/' || coalesce(stopped_reason, '') into got from public.enrollments where id = e;
  if got <> 'done/wrong_number' then raise exception 'FAIL: a "no" should stop the plan as wrong_number, got %', got; end if;
  if not exists (select 1 from public.buyer_phones where buyer_id = b and is_wrong) then raise exception 'FAIL: the number was not marked wrong'; end if;
  if exists (select 1 from public.contact_opt_outs where workspace_id = ws and phone_key = public.normalize_phone('+12105550142')) then raise exception 'FAIL: a "no" to a name check was stored as an opt-out'; end if;
  select status into got from public.buyers where id = b;
  if got <> 'Flying Dutchman' then raise exception 'FAIL: wrong number with nothing else on file should be Flying Dutchman, got %', got; end if;

  -- 3. "Stop": the plan stops and this one is an opt-out, because they asked.
  insert into public.buyers (workspace_id, name, phone, status) values (ws, 'Zz Stop', '+12105550143', 'Not contacted') returning id into b;
  insert into public.enrollments (workspace_id, plan_id, buyer_id) values (ws, p, b) returning id into e;
  insert into public.tasks (workspace_id, title, task_type, due_at, notes, enrollment_id, plan_step_id, buyer_id, done, completed_at)
  values (ws, 'zz', 'text', now(), 'x', e, s0, b, true, now()), (ws, 'zz', 'text', now(), 'x', e, s1, b, false, null);
  c := c + 1;
  insert into public.communications (workspace_id, channel, source, source_id, direction, body, buyer_id, from_phone, occurred_at)
  values (ws, 'sms', 'test', 'plan-order-' || c, 'inbound', 'Stop', b, '+12105550143', now());
  select status || '/' || coalesce(stopped_reason, '') into got from public.enrollments where id = e;
  if got <> 'done/said_no' then raise exception 'FAIL: "Stop" should stop the plan as said_no, got %', got; end if;
  if not exists (select 1 from public.contact_opt_outs where workspace_id = ws and phone_key = public.normalize_phone('+12105550143')) then raise exception 'FAIL: "Stop" was not stored as an opt-out'; end if;

  -- 4. Two emails with no wait: the follow-up never goes with or before the first. A text is not held by them.
  insert into public.action_plans (workspace_id, name, active, settings) values (ws, 'zz plan-order email test', true, '{}') returning id into pe;
  insert into public.action_plan_steps (workspace_id, plan_id, position, channel, delay_minutes, delay_hours, body) values (ws, pe, 0, 'email', 0, 0, 'first') returning id into s0;
  insert into public.action_plan_steps (workspace_id, plan_id, position, channel, delay_minutes, delay_hours, body) values (ws, pe, 1, 'email', 0, 0, 'follow-up') returning id into s1;
  insert into public.action_plan_steps (workspace_id, plan_id, position, channel, delay_minutes, delay_hours, body) values (ws, pe, 2, 'sms', 0, 0, 'text') returning id into s2;
  insert into public.buyers (workspace_id, name, phone, email, status) values (ws, 'Zz Mail', '+12105550144', 'zz-plan-order@example.com', 'Not contacted') returning id into b;
  insert into public.enrollments (workspace_id, plan_id, buyer_id) values (ws, pe, b) returning id into e;
  insert into public.tasks (workspace_id, title, task_type, due_at, notes, enrollment_id, plan_step_id, buyer_id)
  select ws, 'zz', case s.channel when 'sms' then 'text' else 'email' end, now() - interval '1 minute', 'x', e, s.id, b from public.action_plan_steps s where s.plan_id = pe;
  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '0,2' then raise exception 'FAIL: first email and the text may send, the follow-up waits, got [%]', got; end if;
  update public.tasks set done = true, completed_at = now() where enrollment_id = e and plan_step_id = s0;
  select coalesce(string_agg(s.position::text, ',' order by s.position), '') into got from public.plan_ready_tasks rt join public.tasks t on t.id = rt.id join public.action_plan_steps s on s.id = t.plan_step_id where t.enrollment_id = e;
  if got <> '1,2' then raise exception 'FAIL: once the first email is out the follow-up may send, got [%]', got; end if;

  -- 5. Steps taken out of the plan take their unsent tasks along, and the enrolment finishes.
  delete from public.action_plan_steps where id in (s1, s2);
  if exists (select 1 from public.tasks where enrollment_id = e and not done) then raise exception 'FAIL: a removed step left an unsendable task behind'; end if;
  select status || '/' || coalesce(stopped_reason, '') into got from public.enrollments where id = e;
  if got <> 'done/step_removed' then raise exception 'FAIL: nothing left to send should finish the enrolment, got %', got; end if;

  raise exception 'PASS: in order, waits from the real send, name check gates, no -> wrong number, stop -> opt-out, removed step finishes';
end $$;
rollback;
