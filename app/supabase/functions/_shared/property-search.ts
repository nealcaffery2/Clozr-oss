/**
 * Property Search (off-market): the pure half. What the screen sends becomes a
 * RealEstateAPI PropertySearch body here, and a PropertySearch row becomes a
 * result card. No network, no Deno: the edge function and the tests both import it.
 *
 * Parameter names are RealEstateAPI's, checked against
 * developer.realestateapi.com/reference/property-search-api on 2026-11-14:
 *   geo        county + state, city + state, zip (string or string[]),
 *              latitude + longitude + radius (0.1 to 100 miles), polygon [{ lat, lon }]
 *   specs      property_type (SFR MFR LAND CONDO MOBILE OTHER), beds_min/max, baths_min/max,
 *              building_size_min/max, lot_size_min/max (sqft), year_built_min/max,
 *              last_sale_date_min/max, last_sale_price_min/max
 *   owner      individual_owned, corporate_owned, trust_owned, absentee_owner
 *   signals    vacant, high_equity (over 39%), free_clear, mls_active, cash_buyer,
 *              tax_delinquent_year_min/max (there is no tax delinquent boolean)
 *   money      equity_percent + equity_percent_operator (lt lte gt gte), mortgage_min/max
 *   more       address + radius; in_state_owner, out_of_state_owner, reo (bank owned);
 *              pre_foreclosure, foreclosure, auction, death, inherited, judgment, quit_claim;
 *              mls_pending, mls_sold, mls_cancelled, price_reduced, investor_buyer;
 *              hoa, pool, garage, basement, attic, deck, patio, stories_min/max, units_min/max;
 *              open_mortgages_min/max, estimated_mortgage_payment_min/max, adjustable_rate,
 *              assumable, private_lender; value_min/max, years_owned_min/max;
 *              flood_zone, sewage, water_source, building_condition
 *   not there  owner name, owner occupied, zoning, interest rate and off-market have no
 *              documented search field, so the screen does not offer them
 *   modes      count: true (0 credits on paid plans), summary: true with count (0 credits,
 *              totals per lead type), size (max 250) + resultIndex, sort { field: asc | desc }
 * A returned record costs 1 credit; counts and summaries cost none.
 */

// deno-lint-ignore no-explicit-any
type Any = any;

export const PS_PAGE_MAX = 50;      // records a page may return, so a page never costs more than 50 credits
export const PS_PAGE_DEFAULT = 25;
export const PS_MAX_RESULTS = 2000; // how deep paging may go into one search
export const PS_CACHE_HOURS = 24;
/** "Tax delinquent" means a delinquent tax year this recent. */
export const TAX_DELINQUENT_YEARS = 5;

export const PS_TYPES = ['SFR', 'MFR', 'CONDO', 'MOBILE', 'LAND', 'OTHER'] as const;
export const PS_OWNER_TYPES = ['individual', 'corporate', 'trust', 'bank'] as const;

/** Yes-only filters: our key → RealEstateAPI's boolean. */
export const PS_FLAGS = {
  in_state_owner: 'in_state_owner', out_of_state_owner: 'out_of_state_owner',
  pre_foreclosure: 'pre_foreclosure', foreclosure: 'foreclosure', auction: 'auction', death: 'death', inherited: 'inherited', judgment: 'judgment', quit_claim: 'quit_claim',
  mls_pending: 'mls_pending', mls_sold: 'mls_sold', mls_cancelled: 'mls_cancelled', price_reduced: 'price_reduced', investor_buyer: 'investor_buyer',
  hoa: 'hoa', pool: 'pool', garage: 'garage', basement: 'basement', attic: 'attic', deck: 'deck', patio: 'patio',
  adjustable_rate: 'adjustable_rate', assumable: 'assumable', private_lender: 'private_lender', flood_zone: 'flood_zone',
} as const;
/** Number filters: our key → [RealEstateAPI's field, least, most]. */
export const PS_RANGES = {
  value_min: ['value_min', 0, 1e9], value_max: ['value_max', 0, 1e9],
  years_owned_min: ['years_owned_min', 0, 150], years_owned_max: ['years_owned_max', 0, 150],
  stories_min: ['stories_min', 1, 100], stories_max: ['stories_max', 1, 100],
  units_min: ['units_min', 1, 5000], units_max: ['units_max', 1, 5000],
  open_loans_min: ['open_mortgages_min', 0, 20], open_loans_max: ['open_mortgages_max', 0, 20],
  payment_min: ['estimated_mortgage_payment_min', 0, 1e6], payment_max: ['estimated_mortgage_payment_max', 0, 1e6],
} as const;
/** Pick-one filters, with the values RealEstateAPI documents. */
export const PS_ENUMS = {
  sewage: ['Municipal', 'Septic', 'Storm', 'Yes', 'None'],
  water_source: ['Commercial', 'Well', 'Private', 'Spring/Creek', 'Cistern', 'Yes - Type Unknown', 'None'],
  building_condition: ['EXCELLENT', 'GOOD', 'AVERAGE', 'FAIR', 'POOR', 'UNSOUND'],
} as const;
export type PsFlag = keyof typeof PS_FLAGS;
export type PsRange = keyof typeof PS_RANGES;
export type PsEnum = keyof typeof PS_ENUMS;
/** Our sort keys → the fields RealEstateAPI can sort on. Beds and baths are not sortable there. */
export const PS_SORTS = {
  value: 'estimated_value', equity: 'equity_percent', year_built: 'year_built', sqft: 'building_size',
  lot: 'lot_size', sale_date: 'last_sale_date', years_owned: 'years_owned',
} as const;
export type PsSortKey = keyof typeof PS_SORTS;
export type PsSort = { key: PsSortKey; dir: 'asc' | 'desc' };

export type PsQuery = { [K in PsFlag]: boolean } & { [K in PsRange]: number | null } & { [K in PsEnum]: string | null } & {
  reapi_id: string | null;
  /** A full address to measure radius_mi from, when there is no point. */
  address: string | null;
  apn: string | null;
  county: string | null; city: string | null; state: string | null; zips: string[];
  lat: number | null; lng: number | null; radius_mi: number | null;
  polygon: [number, number][] | null; // [lat, lng]
  property_type: (typeof PS_TYPES)[number] | null;
  beds_min: number | null; beds_max: number | null;
  baths_min: number | null; baths_max: number | null;
  sqft_min: number | null; sqft_max: number | null;
  lot_min: number | null; lot_max: number | null;
  year_min: number | null; year_max: number | null;
  sale_date_min: string | null; sale_date_max: string | null;
  sale_price_min: number | null; sale_price_max: number | null;
  owner_type: (typeof PS_OWNER_TYPES)[number] | null;
  absentee: boolean; vacant: boolean; high_equity: boolean; free_clear: boolean;
  tax_delinquent: boolean; on_market: boolean; cash_buyer: boolean;
  equity_pct_min: number | null;
  mortgage_min: number | null; mortgage_max: number | null;
};

const num = (v: unknown, min: number, max: number, int = true): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return int ? Math.round(n) : n;
};
const text = (v: unknown, max = 80): string | null => {
  const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '';
  return s || null;
};
const day = (v: unknown): string | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null);
const oneOf = <T extends string>(v: unknown, all: readonly T[]): T | null => (all.includes(v as T) ? (v as T) : null);
const round5 = (n: number) => Math.round(n * 1e5) / 1e5;

/** The screen's query, validated. Anything malformed is dropped; a search with no place to look is refused. */
export function parseQuery(b: Any): { query: PsQuery } | { error: string } {
  b = b && typeof b === 'object' ? b : {};
  const state = typeof b.state === 'string' && /^[A-Za-z]{2}$/.test(b.state.trim()) ? b.state.trim().toUpperCase() : null;
  const zips = [...new Set((Array.isArray(b.zips) ? b.zips : [b.zip]).map((z: unknown) => String(z ?? '').trim()).filter((z: string) => /^\d{5}$/.test(z)))].sort().slice(0, 20) as string[];
  let polygon: [number, number][] | null = null;
  if (Array.isArray(b.polygon)) {
    const pts = b.polygon.map((p: Any) => [num(p?.[0], -90, 90, false), num(p?.[1], -180, 180, false)]);
    if (pts.length < 3 || pts.length > 200 || pts.some((p: (number | null)[]) => p[0] === null || p[1] === null)) return { error: 'That shape is not valid. Draw it again.' };
    polygon = pts.map((p: number[]) => [round5(p[0]), round5(p[1])]);
  }
  const lat = num(b.lat, -90, 90, false); const lng = num(b.lng, -180, 180, false);
  const radius = num(b.radius_mi, 0.1, 100, false);
  const circle = lat !== null && lng !== null && radius !== null && !polygon;
  const address = !circle && !polygon && radius !== null ? text(b.address, 200) : null;
  const more = {
    ...Object.fromEntries((Object.keys(PS_FLAGS) as PsFlag[]).map((k) => [k, b[k] === true])),
    ...Object.fromEntries((Object.keys(PS_RANGES) as PsRange[]).map((k) => [k, num(b[k], PS_RANGES[k][1], PS_RANGES[k][2])])),
    ...Object.fromEntries((Object.keys(PS_ENUMS) as PsEnum[]).map((k) => [k, oneOf(b[k], PS_ENUMS[k] as readonly string[])])),
  } as { [K in PsFlag]: boolean } & { [K in PsRange]: number | null } & { [K in PsEnum]: string | null };
  const q: PsQuery = {
    ...more, address,
    reapi_id: /^\d{1,15}$/.test(String(b.reapi_id ?? '')) ? String(b.reapi_id) : null,
    apn: text(b.apn, 40),
    county: text(b.county)?.replace(/\s+county$/i, '') ?? null, city: text(b.city), state, zips,
    lat: circle ? round5(lat!) : null, lng: circle ? round5(lng!) : null, radius_mi: circle || address ? Math.round(radius! * 100) / 100 : null,
    polygon,
    property_type: oneOf(b.property_type, PS_TYPES),
    beds_min: num(b.beds_min, 0, 20), beds_max: num(b.beds_max, 0, 20),
    baths_min: num(b.baths_min, 0, 20), baths_max: num(b.baths_max, 0, 20),
    sqft_min: num(b.sqft_min, 0, 1e6), sqft_max: num(b.sqft_max, 0, 1e6),
    lot_min: num(b.lot_min, 0, 1e9), lot_max: num(b.lot_max, 0, 1e9),
    year_min: num(b.year_min, 1700, 2100), year_max: num(b.year_max, 1700, 2100),
    sale_date_min: day(b.sale_date_min), sale_date_max: day(b.sale_date_max),
    sale_price_min: num(b.sale_price_min, 0, 1e9), sale_price_max: num(b.sale_price_max, 0, 1e9),
    owner_type: oneOf(b.owner_type, PS_OWNER_TYPES),
    absentee: b.absentee === true, vacant: b.vacant === true, high_equity: b.high_equity === true, free_clear: b.free_clear === true,
    tax_delinquent: b.tax_delinquent === true, on_market: b.on_market === true, cash_buyer: b.cash_buyer === true,
    equity_pct_min: num(b.equity_pct_min, 1, 100),
    mortgage_min: num(b.mortgage_min, 0, 1e9), mortgage_max: num(b.mortgage_max, 0, 1e9),
  };
  if ((q.county || q.city) && !q.state && !q.zips.length) return { error: 'Add the state for that county or city.' };
  const placed = q.reapi_id || q.polygon || circle || address || q.zips.length || ((q.county || q.city) && q.state);
  if (!placed) return { error: 'Pick a county, city or ZIP, or draw an area on the map.' };
  return { query: q };
}

/**
 * The delinquent-year range as the docs name it. Live on 2026-11-14 this matched
 * nothing in two large counties (min alone, min and max, 8 years, strings), though
 * PropertyDetail records do carry taxDelinquentYear. Open question for RealEstateAPI.
 */
const taxYears = (now: Date) => ({ tax_delinquent_year_min: now.getUTCFullYear() - TAX_DELINQUENT_YEARS, tax_delinquent_year_max: now.getUTCFullYear() });

/** The PropertySearch body for a query, without a mode or paging. Only what is set is sent. */
export function searchBody(q: PsQuery, now = new Date()): Record<string, unknown> {
  if (q.reapi_id) return { ids: [Number(q.reapi_id)] };
  const o: Record<string, unknown> = {};
  const put = (k: string, v: unknown) => { if (v !== null && v !== undefined && v !== false && v !== '') o[k] = v; };
  if (q.polygon) o.polygon = q.polygon.map(([lat, lon]) => ({ lat, lon }));
  else if (q.lat !== null) { o.latitude = q.lat; o.longitude = q.lng; o.radius = q.radius_mi; }
  else if (q.address) { o.address = q.address; o.radius = q.radius_mi; }
  put('county', q.county); put('city', q.city); put('state', q.state);
  if (q.zips.length) o.zip = q.zips.length === 1 ? q.zips[0] : q.zips;
  put('apn', q.apn);
  put('property_type', q.property_type);
  put('beds_min', q.beds_min); put('beds_max', q.beds_max);
  put('baths_min', q.baths_min); put('baths_max', q.baths_max);
  put('building_size_min', q.sqft_min); put('building_size_max', q.sqft_max);
  put('lot_size_min', q.lot_min); put('lot_size_max', q.lot_max);
  put('year_built_min', q.year_min); put('year_built_max', q.year_max);
  put('last_sale_date_min', q.sale_date_min); put('last_sale_date_max', q.sale_date_max);
  put('last_sale_price_min', q.sale_price_min); put('last_sale_price_max', q.sale_price_max);
  if (q.owner_type) o[q.owner_type === 'bank' ? 'reo' : `${q.owner_type}_owned`] = true;
  put('absentee_owner', q.absentee); put('vacant', q.vacant); put('high_equity', q.high_equity); put('free_clear', q.free_clear);
  put('mls_active', q.on_market); put('cash_buyer', q.cash_buyer);
  if (q.tax_delinquent) Object.assign(o, taxYears(now));
  if (q.equity_pct_min !== null) { o.equity_percent = q.equity_pct_min; o.equity_percent_operator = 'gte'; }
  put('mortgage_min', q.mortgage_min); put('mortgage_max', q.mortgage_max);
  for (const k of Object.keys(PS_FLAGS) as PsFlag[]) put(PS_FLAGS[k], q[k]);
  for (const k of Object.keys(PS_RANGES) as PsRange[]) put(PS_RANGES[k][0], q[k]);
  for (const k of Object.keys(PS_ENUMS) as PsEnum[]) put(k, q[k]);
  return o;
}

/** The two free calls behind the chips: a count with the lead-type summary, and a count of the tax delinquent. */
export function countBodies(q: PsQuery, now = new Date()): { summary: Record<string, unknown>; tax: Record<string, unknown> } {
  const base = searchBody(q, now);
  return {
    summary: { ...base, count: true, summary: true },
    tax: { ...base, count: true, ...taxYears(now) },
  };
}

export function parseSort(v: Any): PsSort | null {
  const key = oneOf(v?.key, Object.keys(PS_SORTS) as PsSortKey[]);
  return key ? { key, dir: v?.dir === 'asc' ? 'asc' : 'desc' } : null;
}

/** One page of records. size is capped, and so is how deep a search can be paged. */
export function pageBody(q: PsQuery, sort: PsSort | null, page: number, size: number, now = new Date()): Record<string, unknown> {
  const s = Math.min(PS_PAGE_MAX, Math.max(1, Math.round(Number(size)) || PS_PAGE_DEFAULT));
  const p = Math.min(Math.max(0, Math.round(Number(page)) || 0), Math.floor((PS_MAX_RESULTS - 1) / s));
  const body: Record<string, unknown> = { ...searchBody(q, now), size: s, resultIndex: p * s };
  if (sort && !q.reapi_id) body.sort = { [PS_SORTS[sort.key]]: sort.dir };
  return body;
}

/** JSON with object keys in order, so the same search always reads the same. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** The cache key for one RealEstateAPI body: the same search, page and sort land on the same row. */
export async function cacheKey(body: Record<string, unknown>): Promise<string> {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical(body)));
  return [...new Uint8Array(bytes)].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export type PsChips = { total: number; absentee: number; vacant: number; high_equity: number; free_clear: number; tax_delinquent: number; on_market: number; cash_buyers: number };

const n0 = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.round(n) : 0; };

/** The chip totals from the summary count and the tax delinquent count. */
export function chipsFrom(summary: Any, tax: Any): PsChips {
  const s = summary?.summary ?? summary?.data?.summary ?? (summary?.data && !Array.isArray(summary.data) && typeof summary.data === 'object' ? summary.data : {});
  return {
    total: n0(summary?.resultCount ?? summary?.recordCount),
    absentee: n0(s.absenteeOwner), vacant: n0(s.vacant), high_equity: n0(s.highEquity), free_clear: n0(s.freeClear),
    tax_delinquent: n0(tax?.resultCount ?? tax?.recordCount),
    on_market: n0(s.mlsActive), cash_buyers: n0(s.cashBuyer),
  };
}

export type PsSignalKind = 'motivation' | 'opportunity' | 'context';
export type PsSignal = { key: string; label: string; kind: PsSignalKind; reason: string; points: number };

/**
 * What a record says about its owner, each signal tagged and scored. The
 * weights are Acme Homes' motivated-seller ranking (wiki: motivated seller list
 * ranking and scoring): distress signals stack as the strongest plus half of
 * each other one, then ownership modifiers are added. Only what RealEstateAPI
 * returns is scored: there is no code-violation, divorce or eviction flag here,
 * phones are not known yet, and a do-not-call flag is never part of it.
 */
export function signalsOf(r: Any): PsSignal[] {
  const out: PsSignal[] = [];
  const add = (on: unknown, key: string, label: string, kind: PsSignalKind, points: number, reason: string) => { if (on) out.push({ key, label, kind, reason, points }); };
  const equity = Number(r?.equityPercent); const years = Number(r?.yearsOwned);
  add(r?.preForeclosure === true || r?.foreclosure === true || r?.auction === true, 'foreclosure', r?.auction === true ? 'Auction scheduled' : 'Pre-foreclosure', 'motivation', 40,
    r?.auction === true ? 'A foreclosure auction is on record, so the owner is on a deadline.' : 'A foreclosure notice is on record, so the owner is on a deadline.');
  add(r?.death === true || r?.inherited === true, 'probate', r?.inherited === true ? 'Inherited' : 'Owner deceased', 'motivation', 30, 'The owner on the deed has died or the house passed to heirs, who often live elsewhere and want it sold.');
  add(r?.vacant === true, 'vacant', 'Vacant', 'motivation', 25, 'Nobody is living there, so it costs the owner money every month.');
  add(r?.taxLien === true || r?.taxDelinquent === true, 'tax', 'Tax delinquent', 'motivation', 18, 'Property taxes are behind.');
  add(r?.mlsFailed === true || r?.mlsCancelled === true, 'failed_listing', 'Failed listing', 'motivation', 12, 'It was listed and did not sell.');
  add(r?.judgment === true || r?.lien === true, 'lien', r?.judgment === true ? 'Judgment' : 'Lien', 'motivation', 8, 'A judgment or lien is recorded against the owner or the house.');
  add(r?.outOfStateAbsenteeOwner === true, 'out_of_state', 'Out of state owner', 'opportunity', 8, 'The owner gets mail in another state.');
  add(r?.absenteeOwner === true && r?.outOfStateAbsenteeOwner !== true, 'absentee', 'Absentee owner', 'opportunity', 4, 'The owner does not live in the house.');
  add(years >= 15, 'long_hold', 'Owned 15+ years', 'opportunity', 5, `Owned for ${years} years, so there is likely equity and deferred upkeep.`);
  add(equity >= 50, 'equity', 'High equity', 'opportunity', 5, `About ${Math.round(equity)}% equity, so there is room for a cash offer.`);
  add(r?.freeClear === true, 'free_clear', 'Free and clear', 'opportunity', 0, 'No open mortgage on record.');
  add(r?.ownerOccupied === true && r?.absenteeOwner !== true && r?.outOfStateAbsenteeOwner !== true, 'owner_occupied', 'Owner occupied', 'context', 0, 'The owner lives in the house.');
  add(r?.corporateOwned === true, 'company', 'Company owned', 'context', 0, 'A company holds title, so the decision maker has to be found.');
  add(r?.mlsActive === true || r?.mlsPending === true, 'on_market', r?.mlsPending === true ? 'Sale pending' : 'On market', 'context', 0, 'It is listed with an agent right now.');
  add(r?.cashBuyer === true || r?.investorBuyer === true, 'cash_buyer', r?.investorBuyer === true ? 'Investor bought' : 'Cash buyer', 'context', 0, 'The last purchase was cash, often an investor.');
  return out;
}

/** 0 to 100: the strongest distress signal, half of each other one, plus the ownership modifiers. */
export function leadScore(signals: PsSignal[]): number {
  const base = signals.filter((x) => x.kind === 'motivation').map((x) => x.points).sort((a, b) => b - a);
  const stacked = base.reduce((t, p, i) => t + (i === 0 ? p : p / 2), 0);
  const mods = signals.filter((x) => x.kind !== 'motivation').reduce((t, x) => t + x.points, 0);
  return Math.max(0, Math.min(100, Math.round(stacked + mods)));
}

export type PsResult = {
  id: string;
  /** The assessor's parcel number, when the source has one. */
  apn?: string | null;
  /** 0 to 100 from the stacked signals; `signals` says why. */
  score: number; signals: PsSignal[];
  address: string; street: string; city: string | null; state: string | null; zip: string | null; county: string | null;
  lat: number | null; lng: number | null;
  value: number | null; beds: number | null; baths: number | null; sqft: number | null; lot_sqft: number | null; year_built: number | null;
  property_type: string | null; property_use: string | null;
  owner_name: string | null; owner_type: 'Individual' | 'Company' | 'Trust' | null;
  mailing: string | null;
  equity_pct: number | null; est_equity: number | null; mortgage_balance: number | null;
  last_sale_date: string | null; last_sale_price: number | null;
  assessed_value: number | null; years_owned: number | null;
  badges: string[];
};

const posn = (v: unknown): number | null => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };
/** Entity words in an owner name: the API's corporateOwned misses partnerships and the like. */
const ENTITY = /\b(llc|lp|llp|lllp|inc|corp|corporation|ltd|company|holdings|properties|partners|partnership|bank|association|authority)\b/i;
const title = (s: string) => s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());


/** A PropertySearch row as a result card. Null when the row has no id or no street. */
export function mapResult(r: Any): PsResult | null {
  const id = String(r?.id ?? r?.propertyId ?? '').trim();
  const a = r?.address ?? {};
  const street = String(a.street ?? '').trim() || String(a.address ?? '').split(',')[0].trim();
  if (!id || !street) return null;
  const people = [[r.owner1FirstName, r.owner1LastName], [r.owner2FirstName, r.owner2LastName]]
    .map((p) => p.map((x) => String(x ?? '').trim()).filter(Boolean).join(' ')).filter(Boolean);
  const owner = [...new Set(people)].join(' & ') || null;
  const m = r?.mailAddress ?? {};
  const mailing = String(m.address ?? '').trim() || [m.street, [m.city, m.state, m.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null;
  const signals = signalsOf(r);
  return {
    id, apn: r.apn ? String(r.apn) : null, score: leadScore(signals), signals,
    address: [title(street), [a.city ? title(String(a.city)) : null, [a.state, a.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', '),
    street: title(street), city: a.city ? title(String(a.city)) : null, state: a.state ? String(a.state).toUpperCase() : null, zip: a.zip ? String(a.zip) : null,
    county: a.county ? String(a.county) : null,
    lat: posn(Math.abs(Number(r.latitude))) === null ? null : Number(r.latitude), lng: posn(Math.abs(Number(r.longitude))) === null ? null : Number(r.longitude),
    value: posn(r.estimatedValue), beds: posn(r.bedrooms), baths: posn(r.bathrooms), sqft: posn(r.squareFeet), lot_sqft: posn(r.lotSquareFeet), year_built: posn(r.yearBuilt),
    property_type: r.propertyType ? String(r.propertyType) : null, property_use: r.propertyUse ? String(r.propertyUse) : null,
    owner_name: owner ? title(owner) : null,
    owner_type: !owner ? null : /\btrust(ee)?\b/i.test(owner) ? 'Trust' : r.corporateOwned || ENTITY.test(owner) ? 'Company' : 'Individual',
    mailing,
    equity_pct: Number.isFinite(Number(r.equityPercent)) && r.equityPercent !== null ? Number(r.equityPercent) : null,
    est_equity: Number.isFinite(Number(r.estimatedEquity)) && r.estimatedEquity !== null ? Number(r.estimatedEquity) : null,
    mortgage_balance: posn(r.openMortgageBalance),
    last_sale_date: day(String(r.lastSaleDate ?? '').slice(0, 10)), last_sale_price: posn(r.lastSaleAmount),
    assessed_value: posn(r.assessedValue), years_owned: posn(r.yearsOwned),
    badges: signals.map((x) => x.label),
  };
}

export type PsMortgage = { amount: number | null; lender: string | null; date: string | null; rate: number | null; rate_type: string | null; loan_type: string | null; position: string | null };
export type PsSale = { date: string | null; price: number | null; buyer: string | null; seller: string | null; document: string | null };
export type PsDetail = {
  score: number; signals: PsSignal[];
  traits: { label: string; value: string }[];
  sales: PsSale[];
  subdivision: string | null; flood_zone: string | null;
  apn: string | null; lot_acres: number | null; zoning: string | null; legal: string | null;
  owner: { names: string[]; company: string | null; mailing: string | null; months_owned: number | null; occupied: boolean | null };
  value: { estimated: number | null; equity: number | null; equity_pct: number | null };
  mortgage: { balance: number | null; open: PsMortgage[] };
  last_sale: { date: string | null; price: number | null; buyer: string | null; seller: string | null; method: string | null; document: string | null } | null;
  tax: { year: number | null; amount: number | null; assessed: number | null; assessed_land: number | null; assessed_improvement: number | null; market: number | null; delinquent_year: number | null; lien: boolean };
};

const s0 = (v: unknown): string | null => { const s = String(v ?? '').trim(); return s || null; };
const fin = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** The owner, value, mortgage, last sale and tax blocks of a PropertyDetail record, for the record drawer. */
export function mapDetail(d: Any): PsDetail {
  const o = d?.ownerInfo ?? {}; const t = d?.taxInfo ?? {}; const l = d?.lotInfo ?? {}; const ls = d?.lastSale ?? null;
  const m = o.mailAddress ?? {};
  const names = [o.owner1FullName, o.owner2FullName].map(s0).filter((x): x is string => !!x);
  const pi = d?.propertyInfo ?? {};
  const yes = (v: unknown) => (v === true ? 'Yes' : null);
  const traits = ([
    ['Use', s0(pi.propertyUse) ?? s0(l.landUse)], ['Stories', posn(pi.stories)], ['Units', posn(pi.unitsCount)], ['Rooms', posn(pi.roomsCount)],
    ['Living area', posn(pi.livingSquareFeet) ? `${posn(pi.livingSquareFeet)!.toLocaleString('en-US')} sqft` : null],
    ['Condition', s0(pi.buildingCondition)], ['Construction', s0(pi.construction)], ['Roof', s0(pi.roofMaterial)],
    ['Heating', s0(pi.heatingType)], ['Cooling', s0(pi.airConditioningType)], ['Garage', s0(pi.garageType)], ['Parking spaces', posn(pi.parkingSpaces)],
    ['Basement', s0(pi.basementType)], ['Pool', yes(pi.pool)], ['HOA', yes(pi.hoa)], ['Fireplaces', posn(pi.fireplaces)],
    ['Sewer', s0(pi.utilitiesSewageUsage)], ['Water', s0(pi.utilitiesWaterSource)],
  ] as [string, string | number | null][]).filter(([, v]) => v !== null).map(([label, v]) => ({ label, value: String(v) }));
  // The detail record nests the owner flags; signalsOf reads them flat.
  const signals = signalsOf({ ...d, ...o, yearsOwned: posn(o.ownershipLength) ? o.ownershipLength / 12 | 0 : d?.yearsOwned, taxDelinquent: posn(t.taxDelinquentYear) !== null });
  return {
    score: leadScore(signals), signals, traits,
    sales: (Array.isArray(d?.saleHistory) ? d.saleHistory : []).slice(0, 12).map((x: Any) => ({
      date: day(String(x?.saleDate ?? x?.recordingDate ?? '').slice(0, 10)), price: posn(x?.saleAmount), buyer: s0(x?.buyerNames), seller: s0(x?.sellerNames), document: s0(x?.documentType),
    })),
    subdivision: s0(l.subdivision), flood_zone: d?.floodZone === true ? (s0(d?.floodZoneType) ?? 'Yes') : null,
    apn: s0(l.apn), lot_acres: posn(l.lotAcres), zoning: s0(l.zoning), legal: s0(l.legalDescription),
    owner: {
      names: [...new Set(names)].map(title), company: s0(o.companyName),
      mailing: s0(m.label) ?? s0(m.address) ?? ([s0(m.street), [s0(m.city), s0(m.state), s0(m.zip)].filter(Boolean).join(' ')].filter(Boolean).join(', ') || null),
      months_owned: posn(o.ownershipLength), occupied: typeof o.ownerOccupied === 'boolean' ? o.ownerOccupied : null,
    },
    value: { estimated: posn(d?.estimatedValue), equity: fin(d?.estimatedEquity), equity_pct: fin(d?.equityPercent) },
    mortgage: {
      balance: posn(d?.openMortgageBalance) ?? posn(d?.estimatedMortgageBalance),
      open: (Array.isArray(d?.currentMortgages) ? d.currentMortgages : []).slice(0, 6).map((x: Any) => ({
        amount: posn(x?.amount), lender: s0(x?.lenderName), date: day(String(x?.recordingDate ?? x?.documentDate ?? '').slice(0, 10)),
        rate: posn(x?.interestRate), rate_type: s0(x?.interestRateType), loan_type: s0(x?.loanType), position: s0(x?.position),
      })),
    },
    last_sale: ls && (ls.saleDate || ls.recordingDate || ls.saleAmount) ? {
      date: day(String(ls.saleDate ?? ls.recordingDate ?? '').slice(0, 10)), price: posn(ls.saleAmount),
      buyer: s0(ls.buyerNames), seller: s0(ls.sellerNames), method: s0(ls.purchaseMethod), document: s0(ls.documentType),
    } : null,
    tax: {
      year: posn(t.year), amount: posn(t.taxAmount), assessed: posn(t.assessedValue), assessed_land: posn(t.assessedLandValue),
      assessed_improvement: posn(t.assessedImprovementValue), market: posn(t.marketValue), delinquent_year: posn(t.taxDelinquentYear), lien: d?.taxLien === true,
    },
  };
}

/** A harvested county row (table county_tax_delinquent), as Property Search reads it. */
export type CountyTax = { source: string; account: string; street: string; city: string | null; state: string; county: string; zip: string | null; status: string | null; sale_date: string | null; amount_due: number | null; adjudged_value: number | null };

/** "Harris County" and "harris" both read as HARRIS, the way the harvester stores it. */
export const countyKey = (county: unknown): string => String(county ?? '').toUpperCase().replace(/\bCOUNTY\b/g, ' ').replace(/[^A-Z]+/g, ' ').trim();

/** A result card with the county's own delinquency on it: the signal, its points and the reason. */
export function withCountyTax(r: PsResult, t: Pick<CountyTax, 'status' | 'sale_date' | 'amount_due'>): PsResult {
  const reason = ['On the county tax sale list', t.sale_date ? `for ${t.sale_date}` : '', t.amount_due ? `with $${Math.round(t.amount_due).toLocaleString('en-US')} owed` : ''].filter(Boolean).join(' ') + '.';
  const tax: PsSignal = { key: 'tax', label: 'Tax sale scheduled', kind: 'motivation', points: 18, reason };
  const signals = [...r.signals.filter((x) => x.key !== 'tax'), tax];
  return { ...r, signals, score: leadScore(signals), badges: signals.map((x) => x.label) };
}

/** True for a card built from the county's row alone: there is no RealEstateAPI record behind it to open. */
export const isCountyOnly = (id: string): boolean => id.startsWith('county:');

/**
 * A county row as a result card, for a house RealEstateAPI could not find.
 * Nothing is dropped: the address, the amount owed and the sale date still show.
 */
export function countyOnly(t: CountyTax): PsResult {
  const zip = t.zip ? String(t.zip).slice(0, 5) : null;
  const street = title(t.street); const city = t.city ? title(t.city) : null;
  const base: PsResult = {
    id: `county:${t.source}:${t.account}`, apn: t.account, score: 0, signals: [],
    address: [street, [city, [t.state, zip].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', '),
    street, city, state: t.state, zip, county: title(t.county),
    lat: null, lng: null, value: posn(t.adjudged_value), beds: null, baths: null, sqft: null, lot_sqft: null, year_built: null,
    property_type: null, property_use: null, owner_name: null, owner_type: null, mailing: null,
    equity_pct: null, est_equity: null, mortgage_balance: null, last_sale_date: null, last_sale_price: null,
    assessed_value: posn(t.adjudged_value), years_owned: null, badges: [],
  };
  return withCountyTax(base, t);
}
