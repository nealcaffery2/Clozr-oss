// Offer Bot rules: who gets skipped, the daily cap, what a template's fields
// and a cover email's tags resolve to for one listing, and how a pasted CSV or
// a feed record becomes a listing row.
//
// No I/O. The browser (preview) and the offer-bot function (send) both run
// this, so what a rep previews is what goes out. tools/offer-bot.test.ts.

import { docVars, type DocCompany, type Vars } from './doc-vars.ts';
import { bindValue, type FieldDef } from './pdf-fields.ts';

// deno-lint-ignore no-explicit-any
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export type OfferListing = {
  address: string; city?: string | null; state?: string | null; zip?: string | null;
  list_price?: number | null; days_on_market?: number | null; mls_number?: string | null; legal_description?: string | null;
  agent_name?: string | null; agent_email?: string | null; agent_phone?: string | null;
  brokerage?: string | null; listing_status?: string | null; beds?: number | null; baths?: number | null; sqft?: number | null;
  property_type?: string | null; photo_url?: string | null; lat?: number | null; lng?: number | null;
  offer_price?: number | null;
};
/** What a feed, a paste or a CSV hands over: a listing plus where it came from. */
export type ListingInput = OfferListing & { source: string; source_id?: string | null };

export type SigningProfile = {
  buyer_entity?: string | null; default_emd?: number | null;
  signature_name?: string | null; initials?: string | null;
  signature_png?: string | null; initials_png?: string | null;
  /** Standing terms printed in the contract's other-agreements box. */
  special_terms?: string | null;
};
export type OfferRep = { name?: string | null; email?: string | null; phone?: string | null };

/** Offers one rep may send in any 24 hours, unless workspaces.settings.offer_bot.daily_cap says otherwise. */
export const DAILY_CAP = 50;
export const capFor = (settings: unknown): number => {
  const n = Number((settings as { offer_bot?: { daily_cap?: unknown } } | null)?.offer_bot?.daily_cap);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : DAILY_CAP;
};
/** `countedWithMine` is the rep's queued and sent rows in the window, this one included. */
export const overCap = (countedWithMine: number, cap: number): boolean => countedWithMine > cap;

const EMAIL = /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/;
export const validEmail = (v: unknown): boolean => EMAIL.test(String(v ?? '').trim());

export type SkipReason = 'no_price' | 'no_email';
export const SKIP_LABEL: Record<SkipReason, string> = { no_price: 'No offer price', no_email: 'No agent email' };
/** Why a row is left out of a send, or null when it can go. */
export function skipReason(l: Pick<OfferListing, 'offer_price' | 'agent_email'>): SkipReason | null {
  if (!(Number(l.offer_price) > 0)) return 'no_price';
  if (!validEmail(l.agent_email)) return 'no_email';
  return null;
}

/** "$185,000", "185000.00", 185000 → 185000; anything else null. */
export function toNumber(v: unknown): number | null {
  if (v == null || v === '') return null;
  const n = Number(String(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) ? n : null;
}

const fullAddress = (l: OfferListing): string =>
  [l.address, [l.city, [l.state, l.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');

/**
 * Every variable an offer template can bind, for one listing. The doc-vars
 * keys a contract template already uses resolve too (property.address,
 * offer.amount, deal.purchase_price, buyer.entity), so an existing PSA works
 * as an offer template without remapping.
 */
export function offerVars(l: OfferListing, profile: SigningProfile, company: DocCompany, today: string): Vars {
  const entity = (profile.buyer_entity ?? '').trim() || company.legal || company.name || null;
  const base = docVars({
    prop: { line1: l.address, city: l.city, state: l.state, zip: l.zip },
    deal: { offer_amount: l.offer_price },
    offer: { amount: l.offer_price, terms: { emd: profile.default_emd } },
    buyer: { name: entity, company: entity },
  }, company, { date: today });
  const text = (v: unknown) => ({ value: v == null || String(v).trim() === '' ? null : String(v).trim(), type: 'text' as const });
  const emd = { value: profile.default_emd ?? null, type: 'money' as const };
  return {
    ...base,
    // What the editor's auto-detect binds on a purchase contract (lib/pdf-autodetect RULES), answered for an offer:
    // we are the buying company, the earnest money is the profile's, the legal description is the listing's.
    'deal.inhouse_emd': emd, 'deal.buyer_emd': emd,
    'property.legal_description': text(l.legal_description),
    ...(profile.buyer_entity?.trim() ? { 'company.entity': text(entity) } : {}),
    // The buyer's printed name is the buying entity; the person signing for it is the signature drawn above it.
    ...(entity ? { 'company.signer': text(entity) } : {}),
    // An offer is dated the day it goes out.
    'deal.contract_date': { value: today, type: 'date' },
    ...(profile.special_terms?.trim() ? { 'deal.special_terms': text(profile.special_terms) } : {}),
    'listing.address': text(fullAddress(l)),
    'listing.price': { value: l.list_price ?? null, type: 'money' },
    'listing.days_on_market': { value: l.days_on_market ?? null, type: 'number' },
    'listing.mls_number': text(l.mls_number),
    'listing.legal_description': text(l.legal_description),
    'listing.agent_name': text(l.agent_name),
    'listing.agent_email': text(l.agent_email),
    'listing.agent_phone': text(l.agent_phone),
    'offer.buyer_entity': text(entity),
  };
}

export type TemplateRole = { role: string; party?: string | null };
/**
 * The roles whose signature boxes the profile signs: ours. A template marks
 * our side party 'company'; 'buyer' is the other side's buyer (an assignee, an
 * end buyer), so it is ours only when no role is the company's. A template
 * with one role is signed by that role.
 */
export function stampRoles(roles: TemplateRole[]): Set<string> {
  const of = (party: string) => roles.filter((r) => r.party === party).map((r) => r.role);
  const ours = of('company').length ? of('company') : of('buyer');
  return new Set(ours.length ? ours : roles.length === 1 ? [roles[0].role] : []);
}

/**
 * A template's fields with their values for one listing: bound variables
 * from the listing, the profile's signature and initials on the buying
 * side's boxes with today as the date signed. The seller's boxes stay empty.
 */
export function fillFields(fields: FieldDef[], roles: TemplateRole[], vars: Vars, profile: SigningProfile, today: string): Array<FieldDef & { value: string | null }> {
  const ours = stampRoles(roles);
  return fields.map((f) => {
    let value: string | null;
    if (f.type === 'signature') value = ours.has(f.role) ? profile.signature_png ?? null : null;
    else if (f.type === 'initials') value = ours.has(f.role) ? profile.initials_png ?? null : null;
    else if (f.type === 'date_signed') value = ours.has(f.role) ? today : null;
    else value = bindValue(f.type, f.variable_key, vars) ?? (f.default_value?.trim() || null);
    return { ...f, value };
  });
}

const usd = (n: number | null | undefined): string => (n == null ? '' : `$${Math.round(n).toLocaleString('en-US')}`);

/** The cover email's merge tags for one listing. Keys match lib/message-templates MERGE_FIELDS. */
export function emailFields(l: OfferListing, profile: SigningProfile, rep: OfferRep, company: DocCompany): Record<string, string> {
  const agent = (l.agent_name ?? '').trim();
  return {
    first_name: agent.split(/\s+/)[0] ?? '', name: agent, agent_name: agent,
    address: l.address, full_address: fullAddress(l), city: l.city ?? '', state: l.state ?? '', zip: l.zip ?? '',
    asking_price: usd(l.list_price), list_price: usd(l.list_price), offer: usd(l.offer_price),
    earnest_money: usd(profile.default_emd), buyer_entity: (profile.buyer_entity ?? '').trim() || company.legal || company.name || '',
    days_on_market: l.days_on_market == null ? '' : String(l.days_on_market),
    rep_name: rep.name ?? '', rep_email: rep.email ?? '', rep_phone: rep.phone ?? '', company: company.name ?? '',
  };
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** `{{tag}}` and `{tag}` filled from `fields`; a tag nobody defined stays as typed, so a typo is visible. */
export function fillTags(body: string, fields: Record<string, string>, html = false): string {
  return body.replace(/\{\{\s*([a-z_]+)\s*\}\}|\{([a-z_]+)\}/g, (m, a: string | undefined, b: string | undefined) => {
    const v = fields[a ?? b ?? ''];
    return v == null ? m : html ? esc(v) : v;
  });
}

export function renderOfferEmail(t: { subject: string | null; body_html: string | null; body_text: string }, fields: Record<string, string>): { subject: string; html: string | null; text: string } {
  return {
    subject: fillTags(t.subject ?? '', fields).replace(/[\r\n]+/g, ' ').trim(),
    html: t.body_html ? fillTags(t.body_html, fields, true) : null,
    text: fillTags(t.body_text, fields),
  };
}

/** One CSV line into cells: quoted cells, doubled quotes, commas inside quotes. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c; }
    else if (c === '"') quoted = true;
    else if (c === ',' || c === '\t') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const HEADERS: Array<[keyof OfferListing, RegExp]> = [
  ['agent_email', /e-?mail/], ['agent_phone', /phone|cell|mobile/], ['brokerage', /broker|office/], ['agent_name', /agent|realtor|contact/],
  ['legal_description', /legal/], ['mls_number', /mls/], ['days_on_market', /dom|days/],
  ['offer_price', /offer/], ['list_price', /price|asking|list/], ['listing_status', /status/],
  ['beds', /bed/], ['baths', /bath/], ['sqft', /sq ?ft|square|living/], ['property_type', /type/], ['photo_url', /photo|image/],
  ['lat', /^lat/], ['lng', /^(lng|lon)/],
  ['city', /city/], ['state', /^st$|state/], ['zip', /zip|postal/], ['address', /address|street|property/],
];
const NUMERIC = new Set<keyof OfferListing>(['list_price', 'offer_price', 'days_on_market', 'beds', 'baths', 'sqft', 'lat', 'lng']);

/**
 * A pasted sheet into listings. With a header row the columns are matched by
 * name; without one a line is "address, agent email" and whatever else is on
 * it is ignored. Lines with no address are reported, not guessed at.
 */
export function parseListings(text: string, source = 'csv'): { rows: ListingInput[]; skipped: number } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return { rows: [], skipped: 0 };
  const first = cells(lines[0]);
  const hasHeader = !first.some(validEmail) && first.some((h) => /address|street|property/i.test(h));
  const cols: Array<keyof OfferListing | null> = hasHeader
    ? first.map((h) => HEADERS.find(([, re]) => re.test(h.toLowerCase()))?.[0] ?? null)
    : [];
  const rows: ListingInput[] = [];
  let skipped = 0;
  for (const line of lines.slice(hasHeader ? 1 : 0)) {
    const c = cells(line);
    const row: Record<string, unknown> = { source };
    if (hasHeader) {
      cols.forEach((key, i) => { if (key && c[i] && row[key] == null) row[key] = NUMERIC.has(key) ? toNumber(c[i]) : c[i]; });
    } else {
      const at = c.findIndex(validEmail);
      row.address = (at === -1 ? c : c.slice(0, at)).filter(Boolean).join(', ');
      if (at !== -1) row.agent_email = c[at];
    }
    if (String(row.address ?? '').length < 3) { skipped++; continue; }
    if (row.agent_email && !validEmail(row.agent_email)) row.agent_email = null;
    rows.push(row as ListingInput);
  }
  return { rows, skipped };
}

/** One RealEstateAPI MLSSearch record (v2) as a listing; null when it has no address. */
export function fromReapi(rec: unknown): ListingInput | null {
  const r = (rec ?? {}) as Record<string, Any>;
  const l = (r.listing ?? r) as Record<string, Any>;
  const a = (l.address ?? l.public?.address ?? {}) as Record<string, Any>;
  const address = String(a.unparsedAddress ?? a.address ?? a.street ?? [a.streetNumber, a.streetName, a.streetSuffix].filter(Boolean).join(' ') ?? '').trim();
  if (address.length < 3) return null;
  const agent = (l.listingAgent ?? {}) as Record<string, Any>;
  const email = String(agent.email ?? l.listingAgentEmailAddress ?? '').trim();
  return {
    source: 'realestateapi', source_id: String(r.listingId ?? r.id ?? l.mlsNumber ?? '') || null,
    address, city: a.city ?? null, state: a.stateOrProvince ?? a.state ?? null, zip: a.zipCode ?? a.postalCode ?? a.zip ?? null,
    list_price: toNumber(l.leadTypes?.mlsListingPrice ?? l.listPrice ?? l.public?.listingAmount),
    days_on_market: toNumber(l.leadTypes?.mlsDaysOnMarket ?? l.daysOnMarket),
    mls_number: l.mlsNumber ? String(l.mlsNumber) : null,
    agent_name: String(agent.fullName ?? [agent.firstName, agent.lastName].filter(Boolean).join(' ') ?? '').trim() || null,
    agent_email: validEmail(email) ? email : null,
    agent_phone: agent.phone ? String(agent.phone) : null,
    brokerage: String(l.listingOffice?.name ?? '').trim() || null,
    listing_status: String(l.standardStatus ?? l.status ?? 'active').toLowerCase(),
    beds: toNumber(l.bedroomsTotal ?? l.bedrooms ?? l.property?.bedroomsTotal), baths: toNumber(l.bathroomsTotal ?? l.bathrooms ?? l.property?.bathroomsTotal),
    sqft: toNumber(l.livingArea ?? l.property?.livingArea), property_type: String(l.propertyType ?? l.property?.propertyType ?? '').trim() || null,
    photo_url: (Array.isArray(l.media?.photosList) ? l.media.photosList[0]?.highRes ?? l.media.photosList[0]?.midRes : l.media?.primaryListingImageUrl) ?? null,
    lat: toNumber(l.coordinates?.latitude ?? a.latitude), lng: toNumber(l.coordinates?.longitude ?? a.longitude),
  };
}

// ------------------------------------------------------------ Listing Search
export type ListingFilters = {
  /** 'active' | 'pending' | '' for any. */
  status?: string; city?: string; state?: string; zip?: string;
  /** Miles around `center`, when both are set. */
  radius_mi?: number | null; center?: { lat: number; lng: number } | null;
  dom_min?: number | null; dom_max?: number | null; price_min?: number | null; price_max?: number | null;
  beds_min?: number | null; baths_min?: number | null; property_type?: string;
};

/** Great-circle miles between two points. */
export function milesBetween(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

const has = (hay: unknown, needle?: string) => !needle?.trim() || String(hay ?? '').toLowerCase().includes(needle.trim().toLowerCase());
const atLeast = (v: number | null | undefined, min?: number | null) => min == null || (v != null && v >= min);
const atMost = (v: number | null | undefined, max?: number | null) => max == null || (v != null && v <= max);

/** Does a listing pass the search? A row missing the fact a filter asks about does not pass that filter. */
export function matchesFilters(l: OfferListing, f: ListingFilters): boolean {
  if (f.status && (l.listing_status ?? 'active').toLowerCase() !== f.status) return false;
  if (!has(l.city, f.city) || !has(l.zip, f.zip)) return false;
  if (f.state?.trim() && (l.state ?? '').trim().toLowerCase() !== f.state.trim().toLowerCase()) return false;
  if (f.radius_mi && f.center && !(l.lat != null && l.lng != null && milesBetween(f.center, { lat: l.lat, lng: l.lng }) <= f.radius_mi)) return false;
  if (!atLeast(l.days_on_market, f.dom_min) || !atMost(l.days_on_market, f.dom_max)) return false;
  if (!atLeast(l.list_price, f.price_min) || !atMost(l.list_price, f.price_max)) return false;
  if (!atLeast(l.beds, f.beds_min) || !atLeast(l.baths, f.baths_min)) return false;
  return has(l.property_type, f.property_type);
}
export const filterCount = (f: ListingFilters): number =>
  [f.status, f.city, f.state, f.zip, f.radius_mi && f.center, f.dom_min, f.dom_max, f.price_min, f.price_max, f.beds_min, f.baths_min, f.property_type].filter((v) => !!v).length;

/** An offer at `pct` percent of list, to the nearest $500; null with no list price. */
export function pctOfList(listPrice: number | null | undefined, pct: number): number | null {
  if (!(Number(listPrice) > 0) || !(pct > 0) || pct > 150) return null;
  return Math.max(500, Math.round((Number(listPrice) * pct) / 100 / 500) * 500);
}

export type ListingQuery = ListingFilters & { limit?: number };

/** The feed's request body for a search, or null when the search names no place. Pure, so the mapping is tested. */
export function reapiBody(q: ListingQuery): Record<string, unknown> | null {
  const where = q.radius_mi && q.center ? { latitude: q.center.lat, longitude: q.center.lng, radius: Math.min(Math.max(q.radius_mi, 0.1), 100) }
    : q.zip?.trim() ? { zip: q.zip.trim() }
    : q.city?.trim() && q.state?.trim() ? { city: q.city.trim(), state: q.state.trim().toUpperCase() } : null;
  if (!where) return null;
  const opt = (k: string, v: unknown) => (v == null || v === '' ? {} : { [k]: v });
  return {
    ...where,
    ...(q.status === 'pending' ? { pending: true } : { active: true, latest_only: true }),
    ...opt('days_on_market_min', q.dom_min), ...opt('days_on_market_max', q.dom_max),
    ...opt('listing_price_min', q.price_min), ...opt('listing_price_max', q.price_max),
    ...opt('bedrooms_min', q.beds_min), ...opt('bathrooms_min', q.baths_min), ...opt('property_type', q.property_type?.trim()),
    // One record per listing returned, so the page is capped.
    size: Math.min(Math.max(q.limit ?? 50, 1), 100),
  };
}
