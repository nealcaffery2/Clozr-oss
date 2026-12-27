// The website's "Accept my offer": what a request must carry and what goes on
// the purchase agreement. Pure, so tools/site-contract.test.ts can pin it.

export type SiteAccept = {
  externalId: string;
  name: string; email: string | null; phone: string | null;
  line1: string; city: string | null; state: string; zip: string | null;
  price: number; closeDate: string;
  /** Printed in the agreement's Other Agreements box. */
  otherAgreements: string | null;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 864e5;
// The site offers 7 to 60 days out. The server is looser on purpose: a seller
// who opens the page late at night in another time zone is not refused over
// a one-day difference, and a title-driven date a little past 60 still goes.
export const CLOSE_MIN_DAYS = 3;
export const CLOSE_MAX_DAYS = 120;

const str = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function readAccept(body: unknown, now = new Date()): SiteAccept | { error: string } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const seller = (b.seller && typeof b.seller === 'object' ? b.seller : {}) as Record<string, unknown>;
  const prop = (b.property && typeof b.property === 'object' ? b.property : {}) as Record<string, unknown>;

  const externalId = str(b.external_id, 120);
  if (!/^[A-Za-z0-9:_-]{6,120}$/.test(externalId)) return { error: 'external_id is required' };

  const name = str(seller.name, 120);
  if (name.length < 2 || !/[A-Za-z]/.test(name)) return { error: 'the seller name as it should appear on the agreement is required' };
  const email = str(seller.email, 200).toLowerCase();
  if (email && !EMAIL.test(email)) return { error: 'that email does not look right' };
  const digits = str(seller.phone, 40).replace(/\D/g, '');
  const phone = digits.length >= 10 ? digits.slice(-10) : null;
  if (!email && !phone) return { error: 'an email or a phone number is required' };

  const line1 = str(prop.line1, 200);
  const state = str(prop.state, 2).toUpperCase();
  if (!line1 || !/^[A-Z]{2}$/.test(state)) return { error: 'the property street and state are required' };

  const price = Math.round(Number(b.price));
  if (!Number.isFinite(price) || price < 1000 || price > 50_000_000) return { error: 'price is out of range' };

  const closeDate = str(b.close_date, 10);
  const t = /^\d{4}-\d{2}-\d{2}$/.test(closeDate) ? Date.parse(`${closeDate}T12:00:00Z`) : NaN;
  if (Number.isNaN(t)) return { error: 'close_date must be YYYY-MM-DD' };
  const days = (t - now.getTime()) / DAY;
  if (days < CLOSE_MIN_DAYS - 1 || days > CLOSE_MAX_DAYS) return { error: `the closing date must be ${CLOSE_MIN_DAYS} to ${CLOSE_MAX_DAYS} days out` };

  return {
    externalId, name, email: email || null, phone,
    line1, city: str(prop.city, 80) || null, state, zip: str(prop.zip, 10) || null,
    price, closeDate, otherAgreements: str(b.other_agreements, 600) || null,
  };
}

export const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;
export function longDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00Z`);
  return d.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}
export function fullAddress(a: Pick<SiteAccept, 'line1' | 'city' | 'state' | 'zip'>): string {
  return [a.line1, a.city, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
}

/** What is typed onto the agreement. These win over the record's own values. */
export function acceptTokens(a: SiteAccept, now = new Date()): { name: string; value: string }[] {
  return [
    { name: 'seller.name', value: a.name },
    { name: 'property.address', value: fullAddress(a) },
    { name: 'deal.purchase_price', value: money(a.price) },
    { name: 'deal.close_date', value: longDate(a.closeDate) },
    { name: 'deal.contract_date', value: longDate(now.toISOString().slice(0, 10)) },
    ...(a.otherAgreements ? [{ name: 'deal.special_terms', value: a.otherAgreements }] : []),
  ];
}

/** Tags that let a second tap on Accept find the agreement the first one made. */
export function acceptTags(a: SiteAccept): string[] {
  return ['website-accept', `offer:${a.externalId}`, `price:${a.price}`, `close:${a.closeDate}`, `terms:${termsKey(a.otherAgreements)}`];
}
// Short fingerprint of the extra terms, so changed terms make a new agreement.
function termsKey(s: string | null): string {
  let h = 5381;
  for (const c of s ?? '') h = ((h * 33) ^ c.charCodeAt(0)) >>> 0;
  return s ? h.toString(36) : 'none';
}
export function sameTerms(tags: unknown, a: SiteAccept): boolean {
  const t = Array.isArray(tags) ? tags.map(String) : [];
  // Agreements made before extra terms existed carry no terms tag: they match only a request without terms.
  const terms = t.find((x) => x.startsWith('terms:')) ?? 'terms:none';
  return t.includes(`price:${a.price}`) && t.includes(`close:${a.closeDate}`) && terms === `terms:${termsKey(a.otherAgreements)}`;
}

/** Which ingest keys may create an agreement: the website's own, or one switched on by hand. */
export function mayCreate(src: { name?: string | null; settings?: unknown }): boolean {
  const s = (src.settings && typeof src.settings === 'object' ? src.settings : {}) as { site_contracts?: unknown };
  if (s.site_contracts === false) return false;
  return src.name === 'zapier' || s.site_contracts === true;
}
