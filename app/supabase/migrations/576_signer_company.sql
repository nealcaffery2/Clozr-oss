-- 576: a signer's company (Signr new document: "Company" beside name, email,
-- phone).

alter table public.contract_signers add column if not exists company text;
notify pgrst, 'reload schema';
