-- 551: Parties can sign outside Signr; internal completion skips stage moves.

ALTER TABLE public.contracts
  ADD COLUMN IF NOT EXISTS has_offline_signers boolean NOT NULL DEFAULT false;
