-- 547: Signr live watch: where a signer is in the document right now, so the
-- sender can see a seller on page 3 stuck on one field and call them.

alter table public.contract_signers add column if not exists live_page integer;
alter table public.contract_signers add column if not exists live_field text;
alter table public.contract_signers add column if not exists live_field_since timestamptz;
alter table public.contract_signers add column if not exists live_at timestamptz;
