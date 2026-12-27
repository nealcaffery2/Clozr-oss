-- 393: an owner setting for the hosted AI agent.
--
-- compr_agent_settings is not part of the open-source release, so this only
-- runs where the table exists.
alter table if exists public.compr_agent_settings
  add column if not exists outreach_without_consent_at timestamptz,
  add column if not exists outreach_without_consent_note text;
