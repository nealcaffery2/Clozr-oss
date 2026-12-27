// The price a buyer is allowed to see on a dispo blast, a brief, or a bulk send.
//
// Campaign 14 (deal 6446, 17 Nov 2026) went out at the contract, $225,000,
// because an empty marketed price fell through to offer_amount. The floor is
// one number, DISPO_MIN_SPREAD, and the SQL in migration 496 repeats it.
// A marketed price, when one is set, is the blast price. Otherwise the blast
// price is the contract plus this spread. Never the contract alone, and never
// the contract plus a fee that lands under the floor.

/** Dollars the blast price must clear above the contract (offer_amount). */
export const DISPO_MIN_SPREAD = 20_000;

/** A positive dollar amount. Zero, blank and junk count as unset. */
export function moneyOrNull(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[$,\s]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export function formatUsd(n: number): string {
  return Math.round(n).toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
}

/**
 * Blast price. The marketed price when it is set, otherwise the contract plus
 * DISPO_MIN_SPREAD. Null when neither is set. A marketed price under the floor
 * is still returned: the send is blocked, and the screen shows the real number.
 */
export function blastPrice(marketedPrice: number | null | undefined, contract: number | null | undefined): number | null {
  const marketed = moneyOrNull(marketedPrice);
  if (marketed != null) return marketed;
  const offer = moneyOrNull(contract);
  if (offer == null) return null;
  return offer + DISPO_MIN_SPREAD;
}

/** True when the blast price is the contract-plus-spread fallback. */
export function usesSpreadFallback(marketedPrice: number | null | undefined, contract: number | null | undefined): boolean {
  return moneyOrNull(marketedPrice) == null && moneyOrNull(contract) != null;
}

export type BlastPriceBlock =
  | { ok: true; price: number; contract: number }
  | { ok: false; reason: string };

/** Missing contract, or a blast price under the contract plus the spread. */
export function blastPriceBlock(marketedPrice: number | null | undefined, contract: number | null | undefined): BlastPriceBlock {
  const offer = moneyOrNull(contract);
  if (offer == null) return { ok: false, reason: 'Contract price is missing. Set the offer amount before this goes out.' };
  const price = blastPrice(marketedPrice, offer)!;
  const floor = offer + DISPO_MIN_SPREAD;
  if (price < floor) {
    return { ok: false, reason: `Blast price is ${formatUsd(price)}. The floor is ${formatUsd(floor)}, the contract plus ${formatUsd(DISPO_MIN_SPREAD)}.` };
  }
  return { ok: true, price, contract: offer };
}

const DOLLAR = /\$\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?\s*([kKmM])?/g;
const COMMA = /(?<!\$)\b(\d{1,3}(?:,\d{3})+)(?:\.(\d+))?\b/g;
const SUFFIX = /(?<!\$)\b(\d+(?:\.\d+)?)\s*([kKmM])\b/g;

function figure(whole: string, frac: string | undefined, suffix: string | undefined): number | null {
  const base = Number(whole.replace(/,/g, ''));
  if (!Number.isFinite(base)) return null;
  const cents = frac ? Number('0.' + frac) : 0;
  if (!Number.isFinite(cents)) return null;
  const mult = !suffix ? 1 : suffix.toLowerCase() === 'm' ? 1_000_000 : 1_000;
  const n = (base + cents) * mult;
  if (!(n > 0)) return null;
  return Math.round(n);
}

function plainMoneyText(raw: string): string {
  return raw.replace(/&dollar;|&#36;/gi, '$').replace(/<[^>]+>/g, ' ');
}

/** Dollar figures in copy: $225,000, $225k, 225,000, 225k. Years and bare counts are not figures. */
export function dollarFigures(...parts: Array<string | null | undefined>): number[] {
  const text = parts.filter((p): p is string => !!p).map(plainMoneyText).join('\n');
  const out: number[] = [];
  const take = (re: RegExp, frac: boolean) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) {
      const n = frac ? figure(m[1], m[2], m[3]) : figure(m[1], undefined, m[2]);
      if (n != null) out.push(n);
    }
  };
  take(DOLLAR, true);
  take(COMMA, false);
  take(SUFFIX, false);
  return out;
}

/**
 * The first dollar figure at or below the contract. Figures under half the
 * contract (earnest money, a typical rehab) are left alone.
 */
export function dollarAtOrBelowContract(contract: number, ...parts: Array<string | null | undefined>): number | null {
  const offer = moneyOrNull(contract);
  if (offer == null) return null;
  const half = offer * 0.5;
  for (const n of dollarFigures(...parts)) {
    if (n < half) continue;
    if (n <= offer) return n;
  }
  return null;
}

export type BlastCopy = { subject?: string | null; body?: string | null; bodyHtml?: string | null };

/**
 * Why this blast must not go out. Null when the price clears the floor and
 * the copy does not name a dollar figure at or below the contract.
 */
export function dispoSendBlock(
  input: { marketedPrice?: number | null; contract?: number | null } & BlastCopy,
): string | null {
  const deal = blastPriceBlock(input.marketedPrice, input.contract);
  if (!deal.ok) return deal.reason;
  const hit = dollarAtOrBelowContract(deal.contract, input.subject, input.body, input.bodyHtml);
  if (hit == null) return null;
  return `The message names ${formatUsd(hit)}, which is at or below the contract of ${formatUsd(deal.contract)}.`;
}

/** The deal check, then each message. The first reason wins. */
export function copiesBlock(
  marketedPrice: number | null | undefined,
  contract: number | null | undefined,
  copies: BlastCopy[],
): string | null {
  const deal = blastPriceBlock(marketedPrice, contract);
  if (!deal.ok) return deal.reason;
  for (const c of copies) {
    const hit = dollarAtOrBelowContract(deal.contract, c.subject, c.body, c.bodyHtml);
    if (hit != null) return `The message names ${formatUsd(hit)}, which is at or below the contract of ${formatUsd(deal.contract)}.`;
  }
  return null;
}
