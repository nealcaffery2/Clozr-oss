// The underwriter's offer band: high = COMPR's offer (the MAO), low = high
// − $20k. A person who types the low or the high on the CLOZR record holds
// that number ("Hand Held") for as long as the rehab, ARV and MAO it was typed
// against stand: deals.offer_hand_basis keeps them (migration 570). When any
// of the three moves after that (a COMPR run, a slider, a sync), the hold
// drops and the band follows the new MAO again, with an activity note saying
// so. Each side is held on its own, so a hand-set high still pulls an
// untouched low along with it; one basis covers both, so a release frees both.
// Migration 570's trigger applies the same rule to writers that do not come
// through here (imports, Podio's sync).
//
// Pure and runtime-neutral: the browser (lib/offer-band.ts), crm-write's
// COMPR sync and the compr-underwrite function all write the band through
// these, so the card and the deal row agree.

export const OFFER_BAND_GAP = 20_000;

/** The rehab, ARV and MAO a hand-set side was typed against. A null is "not known then". */
export type HandBasis = { mao: number | null; arv: number | null; rehab: number | null };

export type BandInput = {
  /** COMPR's offer (deals.mao). */
  mao?: number | null;
  /** The ARV and rehab arriving with this MAO. Left off: not known, so not compared. */
  arv?: number | null;
  rehab?: number | null;
  /** The stored low (deals.wholesale_offer). */
  low?: number | null;
  /** The stored high (deals.institutional_offer). */
  high?: number | null;
  /** A person set the low (deals.offer_low_set_at is not null). */
  lowSet?: boolean;
  /** A person set the high (deals.offer_high_set_at is not null). */
  highSet?: boolean;
  /** What a hand-set side was typed against (deals.offer_hand_basis). */
  basis?: HandBasis | null;
};

/** A hold that just dropped: what was held, and which number moved. */
export type HandRelease = {
  low: number | null;
  high: number | null;
  changed: { key: keyof HandBasis; from: number; to: number }[];
};

export type Band = {
  mao: number | null;
  low: number | null;
  high: number | null;
  /** The low shown is the one a person typed. */
  lowSet: boolean;
  /** The high shown is the one a person typed. */
  highSet: boolean;
  /** deals.offer_hand_basis to store: null once nothing is held. */
  basis: HandBasis | null;
  /** Set when a hand-held side was let go on this write. */
  released: HandRelease | null;
};

const money = (n: number | null | undefined): number | null =>
  typeof n === 'number' && Number.isFinite(n) ? Math.round(n) : null;

const BASIS_KEYS = ['rehab', 'arv', 'mao'] as const;

/**
 * The band to show and store. With a MAO, the high is the MAO unless a person
 * set it, and the low is the high − $20k unless a person set it. A side a
 * person set is held only while its basis matches the numbers arriving: a
 * rehab, ARV or MAO known on both sides that differs lets it go (both sides).
 * A blank in the basis takes the number arriving (it was not known when the
 * side was typed), and a row with no basis yet is held and given one.
 * Without a MAO nothing is released; the stored figures stand (an older row
 * COMPR wrote low and high swapped on is put right), and a lone figure gets
 * its partner $20k away.
 */
export function offerBand(i: BandInput): Band {
  const mao = money(i.mao);
  const storedLow = money(i.low);
  const storedHigh = money(i.high);
  let highSet = !!i.highSet && storedHigh != null;
  let lowSet = !!i.lowSet && storedLow != null;

  const now: HandBasis = { mao, arv: money(i.arv), rehab: money(i.rehab) };
  const was = i.basis ?? null;
  let released: HandRelease | null = null;
  if ((lowSet || highSet) && was && mao != null && mao >= 0) {
    const changed = BASIS_KEYS.flatMap((key) => {
      const from = money(was[key]);
      const to = now[key];
      return from != null && to != null && from !== to ? [{ key, from, to }] : [];
    });
    if (changed.length) {
      released = { low: lowSet ? storedLow : null, high: highSet ? storedHigh : null, changed };
      lowSet = false;
      highSet = false;
    }
  }
  const basis = lowSet || highSet
    ? { mao: money(was?.mao) ?? now.mao, arv: money(was?.arv) ?? now.arv, rehab: money(was?.rehab) ?? now.rehab }
    : null;

  if (mao != null && mao >= 0) {
    const high = highSet ? storedHigh : mao;
    const low = lowSet ? storedLow : Math.max(0, (high ?? mao) - OFFER_BAND_GAP);
    return { mao, low, high, lowSet, highSet, basis, released };
  }

  let low = storedLow;
  let high = storedHigh;
  if (!lowSet && !highSet && low != null && high != null && low > high) [low, high] = [high, low];
  if (high != null && low == null) low = Math.max(0, high - OFFER_BAND_GAP);
  else if (low != null && high == null && !lowSet) { high = low; low = Math.max(0, high - OFFER_BAND_GAP); }
  return { mao: null, low, high, lowSet, highSet, basis, released };
}

/**
 * A person typed (or cleared) the low or the high. Typing holds that side
 * against the rehab, ARV and MAO on the deal now (the basis returned);
 * clearing it hands the side back to COMPR, so the next figure is derived
 * again. The other side keeps whoever owned it.
 */
export function editOfferBand(cur: BandInput, which: 'low' | 'high', amount: number | null): Band {
  const n = money(amount);
  const next: BandInput = which === 'high'
    ? { ...cur, high: n, highSet: n != null }
    : { ...cur, low: n, lowSet: n != null };
  return offerBand({ ...next, basis: { mao: money(cur.mao), arv: money(cur.arv), rehab: money(cur.rehab) } });
}

/** The deal columns for a band. Null figures are left off, so a write never blanks one. */
export function offerBandColumns(b: Band): { wholesale_offer?: number; institutional_offer?: number } {
  return {
    ...(b.low != null ? { wholesale_offer: b.low } : {}),
    ...(b.high != null ? { institutional_offer: b.high } : {}),
  };
}

/**
 * The hold columns for a write: a held side keeps its set_at (`now` when it
 * had none), a free side is cleared, and the basis goes with them.
 */
export function handHoldColumns(
  b: Band, cur: { offer_low_set_at?: string | null; offer_high_set_at?: string | null } | null | undefined, now: string,
): { offer_low_set_at: string | null; offer_high_set_at: string | null; offer_hand_basis: HandBasis | null } {
  return {
    offer_low_set_at: b.lowSet ? cur?.offer_low_set_at ?? now : null,
    offer_high_set_at: b.highSet ? cur?.offer_high_set_at ?? now : null,
    offer_hand_basis: b.basis,
  };
}

/** A held side above the MAO: allowed, and the record shows it red. */
export function heldOverMao(b: Band): { low: boolean; high: boolean } {
  const over = (set: boolean, n: number | null) => set && n != null && b.mao != null && n > b.mao;
  return { low: over(b.lowSet, b.low), high: over(b.highSet, b.high) };
}

const usd = (n: number | null) => (n == null ? '—' : '$' + n.toLocaleString('en-US'));
const BASIS_WORD: Record<keyof HandBasis, string> = { mao: 'MAO', arv: 'ARV', rehab: 'rehab' };

/**
 * The activity title for a hold that dropped: "Hand held $85,000 released:
 * rehab changed $70,000 -> $75,000, offer now $57,000 (low $37,000)".
 * Migration 570's trigger writes the same words.
 */
export function handReleaseNote(b: Band): string | null {
  const r = b.released;
  if (!r) return null;
  const held = r.low != null && r.high != null ? `${usd(r.low)} / ${usd(r.high)}` : r.high != null ? usd(r.high) : `low ${usd(r.low)}`;
  const moved = r.changed.map((c) => `${BASIS_WORD[c.key]} changed ${usd(c.from)} -> ${usd(c.to)}`).join(', ');
  return `Hand held ${held} released: ${moved}, offer now ${usd(b.high)} (low ${usd(b.low)})`;
}

/** The band a deal row already carries, read for a COMPR write that is about to change its MAO. */
export function bandOfRow(row: {
  mao?: number | string | null; arv?: number | string | null; rehab?: number | string | null;
  wholesale_offer?: number | string | null; institutional_offer?: number | string | null;
  offer_low_set_at?: string | null; offer_high_set_at?: string | null;
  offer_hand_basis?: { mao?: number | string | null; arv?: number | string | null; rehab?: number | string | null } | null;
} | null | undefined): BandInput {
  const num = (v: number | string | null | undefined) => (v == null || v === '' ? null : Number(v));
  const b = row?.offer_hand_basis;
  return {
    mao: num(row?.mao),
    arv: num(row?.arv),
    rehab: num(row?.rehab),
    low: num(row?.wholesale_offer),
    high: num(row?.institutional_offer),
    lowSet: !!row?.offer_low_set_at,
    highSet: !!row?.offer_high_set_at,
    basis: b ? { mao: num(b.mao), arv: num(b.arv), rehab: num(b.rehab) } : null,
  };
}
