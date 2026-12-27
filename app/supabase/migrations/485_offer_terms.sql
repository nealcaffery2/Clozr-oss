-- 485: Offer Bot: the rep's standing terms, printed on every offer.

alter table public.offer_signing_profiles
  add column if not exists special_terms text not null default '' check (char_length(special_terms) <= 2000);
