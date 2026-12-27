-- 570: Hand Held offers: a typed low or high is held only while the rehab,
-- ARV and MAO it was typed against stand.

alter table public.deals add column if not exists offer_hand_basis jsonb;

comment on column public.deals.offer_hand_basis is
  'The {mao, arv, rehab} a hand-set low or high (offer_low_set_at / offer_high_set_at) was typed against. A change to any known one releases the hold back to the MAO. Null when nothing is held.';

update public.deals
   set offer_hand_basis = jsonb_build_object('mao', round(mao), 'arv', round(arv), 'rehab', round(rehab))
 where offer_hand_basis is null
   and (offer_low_set_at is not null or offer_high_set_at is not null);

create or replace function public.deals_offer_hand_release()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  b jsonb := new.offer_hand_basis;
  low_held boolean := new.offer_low_set_at is not null and new.wholesale_offer is not null;
  high_held boolean := new.offer_high_set_at is not null and new.institutional_offer is not null;
  m numeric := round(new.mao);
  moved text[] := '{}';
  k text;
  was numeric;
  cur numeric;
  held text;
  hi numeric;
  lo numeric;
  note text;
begin
  if b is null or not (low_held or high_held) then return new; end if;
  if m is not null and m >= 0 then
    foreach k in array array['rehab', 'arv', 'mao'] loop
      was := round((b ->> k)::numeric);
      cur := round(case k when 'rehab' then new.rehab when 'arv' then new.arv else new.mao end);
      if was is not null and cur is not null and was <> cur then
        moved := moved || (case k when 'mao' then 'MAO' when 'arv' then 'ARV' else 'rehab' end
                           || ' changed ' || public.dispo_usd(was) || ' -> ' || public.dispo_usd(cur));
      end if;
    end loop;
  end if;

  if cardinality(moved) = 0 then
    -- Still held: a blank in the basis takes the number now.
    new.offer_hand_basis := jsonb_build_object(
      'mao', coalesce(round((b ->> 'mao')::numeric), m),
      'arv', coalesce(round((b ->> 'arv')::numeric), round(new.arv)),
      'rehab', coalesce(round((b ->> 'rehab')::numeric), round(new.rehab)));
    return new;
  end if;

  held := case
    when low_held and high_held then public.dispo_usd(new.wholesale_offer) || ' / ' || public.dispo_usd(new.institutional_offer)
    when high_held then public.dispo_usd(new.institutional_offer)
    else 'low ' || public.dispo_usd(new.wholesale_offer)
  end;
  hi := case when new.institutional_offer is distinct from old.institutional_offer and new.institutional_offer is not null
             then round(new.institutional_offer) else m end;
  lo := case when new.wholesale_offer is distinct from old.wholesale_offer and new.wholesale_offer is not null
             then round(new.wholesale_offer) else greatest(0, hi - 20000) end;
  new.institutional_offer := hi;
  new.wholesale_offer := lo;
  new.offer_low_set_at := null;
  new.offer_high_set_at := null;
  new.offer_hand_basis := null;

  note := 'Hand held ' || held || ' released: ' || array_to_string(moved, ', ')
          || ', offer now ' || public.dispo_usd(hi) || ' (low ' || public.dispo_usd(lo) || ')';
  insert into public.activity (workspace_id, entity_type, entity_id, kind, title, body, actor_id)
  values (new.workspace_id, 'deal', new.id, 'offer', note,
          'Low ' || public.dispo_usd(lo) || ' · high ' || public.dispo_usd(hi) || ' · MAO ' || public.dispo_usd(m) || '.',
          auth.uid());
  return new;
end $$;

create or replace trigger deals_offer_hand_release
  before update of mao, arv, rehab on public.deals
  for each row
  when (new.offer_hand_basis is not null and (new.offer_low_set_at is not null or new.offer_high_set_at is not null))
  execute function public.deals_offer_hand_release();
