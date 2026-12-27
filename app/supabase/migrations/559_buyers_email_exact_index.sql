-- 559: a sync looks signups up 150 emails at a time with
-- buyers.email = any(...).

create index if not exists buyers_ws_email_exact_idx on public.buyers (workspace_id, email) where email is not null;
