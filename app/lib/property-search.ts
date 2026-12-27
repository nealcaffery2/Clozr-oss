// Property Search, the browser half: calls to the property-search edge
// function, and what the bulk actions do with a selection.
//
// A result becomes a People record the way an imported row does: it is turned
// into an ImportRecord and goes through the import's own duplicate review
// (lib/import.ts reviewDuplicates, lib/import-dedupe.ts classify) and writer
// (runImport), so the same phone, record id or property address never makes a
// second seller. Clozr has no list table: a list is a tag on the seller, so
// "Add to list" tags the People records. Skip trace is People's own
// (components/BulkSkipTrace), run on the records once they exist.

import { parseMailingLine } from '../supabase/functions/_shared/property-data';
import { leadScore, signalsOf, type PsChips, type PsDetail, type PsQuery, type PsResult, type PsSort } from '../supabase/functions/_shared/property-search';
import type { TraceRecord } from './bulk-skip-trace';
import { tagSellers } from './crm-write';
import { reviewDuplicates, runImport, type ImportRecord } from './import';
import type { Action, Match } from './import-dedupe';
import { rowsToCsv } from './sheet-file';
import { SKIPTRACE_TAG } from './data-runs';
import type { Table } from './parse-table';
import { supabase } from './supabase';

export type { PsChips, PsDetail, PsEnum, PsFlag, PsMortgage, PsQuery, PsRange, PsResult, PsSale, PsSignal, PsSignalKind, PsSort, PsSortKey } from '../supabase/functions/_shared/property-search';
export { PS_ENUMS, PS_PAGE_DEFAULT, PS_SORTS, PS_TYPES, TAX_DELINQUENT_YEARS, isCountyOnly, leadScore } from '../supabase/functions/_shared/property-search';

/** What the screen holds: every filter as the edge function reads it. Empty strings are "not set". */
export type PsFilters = Partial<Omit<PsQuery, 'zips' | 'polygon'>> & { zips?: string[]; polygon?: [number, number][] | null };

export type Res<T> = { ok: true; data: T } | { ok: false; message: string };

async function call<T>(body: Record<string, unknown>): Promise<Res<T>> {
  if (!supabase) return { ok: false, message: 'Not connected.' };
  const { data, error } = await supabase.functions.invoke('property-search', { body });
  if (error) {
    const ctx = (error as { context?: Response }).context;
    const detail = ctx ? await ctx.clone().json().then((j: unknown) => (j as { error?: string } | null)?.error).catch(() => null) : null;
    return { ok: false, message: detail || error.message || 'Property Search did not answer.' };
  }
  return { ok: true, data: data as T };
}

/** One address suggestion. `reapi_id` is null when the vendor has no record behind it. */
export type Suggestion = { title: string; address: string; city: string | null; state: string | null; zip: string | null; reapi_id: string | null; lat: number | null; lng: number | null };

/** Address suggestions as the rep types; free, so it never touches the credit cap. */
export const autocomplete = (workspaceId: number, q: string) =>
  call<{ results: Suggestion[] }>({ workspace_id: workspaceId, action: 'autocomplete', q });

export const countSearch = (workspaceId: number, query: PsFilters) =>
  call<{ chips: PsChips; cached: boolean }>({ workspace_id: workspaceId, action: 'count', query });
export const pageSearch = (workspaceId: number, query: PsFilters, sort: PsSort | null, page: number, size: number) =>
  call<{ results: PsResult[]; total: number; page: number; size: number; cached: boolean; credits: Record<string, number> }>({ workspace_id: workspaceId, action: 'page', query, sort, page, size });
export const propertyDetail = (workspaceId: number, reapiId: string) =>
  call<{ detail: PsDetail; cached: boolean }>({ workspace_id: workspaceId, action: 'detail', reapi_id: reapiId });

/** Whether the filters name somewhere to look. Mirrors parseQuery, so the screen asks before the server refuses. */
export function hasPlace(f: PsFilters): boolean {
  return !!(f.reapi_id || (f.polygon && f.polygon.length > 2) || (f.lat != null && f.lng != null && f.radius_mi) || (f.address && f.radius_mi) || f.zips?.length || ((f.county || f.city) && f.state));
}

/** How many filters are on, the place aside. */
export function filterCount(f: PsFilters): number {
  const skip = new Set(['reapi_id', 'county', 'city', 'state', 'zips', 'lat', 'lng', 'radius_mi', 'polygon', 'apn', 'address']);
  return Object.entries(f).filter(([k, v]) => !skip.has(k) && v !== null && v !== undefined && v !== '' && v !== false).length;
}

// ---- an uploaded list -------------------------------------------------------------------

export const MATCH_BATCH = 100;
export const UPLOAD_MAX = 500;
export const matchAddresses = (workspaceId: number, addresses: string[]) =>
  call<{ matches: { input: string; result: PsResult | null }[]; stopped: string | null }>({ workspace_id: workspaceId, action: 'match', addresses });

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, '');
/**
 * The full addresses in an uploaded sheet, one per row. A column that already
 * holds the whole address wins; otherwise street, city, state and ZIP columns
 * are joined. Mailing columns are never read as the property. Rows with no
 * street are dropped, and so are repeats.
 */
export function addressesFromTable(t: Pick<Table, 'headers' | 'rows'>): string[] {
  const heads = t.headers.map(norm);
  const col = (...names: string[]) => { for (const n of names) { const i = heads.findIndex((h) => h === n); if (i >= 0) return i; } return -1; };
  const has = (re: RegExp) => heads.findIndex((h) => re.test(h) && !/mail|owner|email/.test(h));
  const full = col('fulladdress', 'propertyfulladdress', 'address1line', 'oneline');
  const street = full >= 0 ? full : [col('propertyaddress', 'address', 'street', 'streetaddress', 'siteaddress', 'situsaddress', 'addr', 'address1'), has(/address|street|situs/)].find((i) => i >= 0) ?? (heads.length === 1 ? 0 : -1);
  if (street < 0) return [];
  const city = [col('propertycity', 'city', 'sitecity'), has(/city/)].find((i) => i >= 0) ?? -1;
  const state = [col('propertystate', 'state', 'st'), has(/^state$|state$/)].find((i) => i >= 0) ?? -1;
  const zip = [col('propertyzip', 'zip', 'zipcode', 'postalcode'), has(/zip|postal/)].find((i) => i >= 0) ?? -1;
  const seen = new Set<string>(); const out: string[] = [];
  for (const row of t.rows) {
    const line1 = (row[street] ?? '').trim();
    if (!/\d/.test(line1) || line1.length < 5) continue;
    const tail = full >= 0 ? '' : [city >= 0 ? row[city] : '', [state >= 0 ? row[state] : '', zip >= 0 ? (row[zip] ?? '').trim().slice(0, 5) : ''].filter(Boolean).join(' ')].map((x) => (x ?? '').trim()).filter(Boolean).join(', ');
    const a = [line1, tail].filter(Boolean).join(', ').replace(/\s+/g, ' ');
    const k = a.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(a); }
  }
  return out;
}

// ---- my lists ---------------------------------------------------------------------------

/** The lists Property Search has filled: every tag on the People records it made, with how many carry it. */
export async function loadMyLists(workspaceId: number): Promise<{ tag: string; count: number }[] | null> {
  if (!supabase) return null;
  const { data, error } = await supabase.from('sellers').select('tags').eq('workspace_id', workspaceId).eq('source', SOURCE).is('archived_at', null).limit(1000);
  if (error) return null;
  const n = new Map<string, number>();
  for (const r of data ?? []) for (const t of r.tags ?? []) if (t !== SOURCE && t !== SKIPTRACE_TAG) n.set(t, (n.get(t) ?? 0) + 1);
  return [...n.entries()].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count);
}

// ---- People ---------------------------------------------------------------------------

export const SOURCE = 'Property Search';

/** A result as the row an import would carry. No owner on record means no name, and the row is not written. */
export function toImportRecord(r: PsResult): ImportRecord {
  const [first, second] = (r.owner_name ?? '').split(' & ');
  const mail = r.mailing ? parseMailingLine(r.mailing) : null;
  return {
    name: first ?? '', phone: null, phone2: null, email: null,
    addr: r.street, city: r.city, st: r.state, zip: r.zip,
    beds: r.beds, baths: r.baths, sqft: r.sqft, year: r.year_built, apn: null,
    asking: null, arv: null, rehab: null, offer: null,
    stage: null, motivation: null, source: SOURCE, tags: [], notes: null,
    created: null, source_id: `reapi:${r.id}`, photos: [],
    phoneKind: null, phoneDnc: false, otherPhones: [], otherEmails: [],
    owner2: second ?? null,
    mailing: mail ? { line1: mail.address, city: mail.city, st: mail.state, zip: mail.zip } : null,
    doNotMail: null, county: r.county, propertyType: r.property_use ?? r.property_type, lotSqft: r.lot_sqft,
    facts: {
      ...(r.value ? { est_value: r.value } : {}), ...(r.assessed_value ? { assessed_value: r.assessed_value } : {}),
      ...(r.est_equity != null ? { est_equity: r.est_equity } : {}), ...(r.mortgage_balance ? { loan_balance: r.mortgage_balance } : {}),
      ...(r.last_sale_date ? { last_sale_date: r.last_sale_date } : {}), ...(r.last_sale_price ? { last_sale_price: r.last_sale_price } : {}),
      ...(r.signals.some((x) => x.key === 'vacant') ? { vacant: true } : {}), ...(r.signals.some((x) => x.key === 'absentee' || x.key === 'out_of_state') ? { absentee: true } : {}),
      ...(r.signals.some((x) => x.key === 'owner_occupied') ? { owner_occupied: true } : {}),
    },
    extra: {},
    problem: r.owner_name ? null : 'No owner on record',
  };
}

export type PeoplePlan = {
  /** One per result, in order: create it, or skip it (null: it has no owner to name the record). */
  actions: (Action | null)[];
  /** Results already in People, with the seller they match. */
  known: { index: number; sellerId: number }[];
  /** Results that repeat an earlier one in the same selection, with that earlier row. */
  repeats: { index: number; of: number }[];
  create: number; noOwner: number;
};

/**
 * What to do with each result, given the import's duplicate review of them.
 * Only a result CLOZR has never seen is created. One it already has (matched
 * on record id, phone, email or the property's address, whoever's name is on
 * it) is left exactly as it is and reused, and a repeat inside the selection
 * rides on the first. Nothing here updates an existing record.
 */
export function planPeople(records: Pick<ImportRecord, 'problem'>[], matches: Match[]): PeoplePlan {
  const plan: PeoplePlan = { actions: [], known: [], repeats: [], create: 0, noOwner: 0 };
  records.forEach((r, index) => {
    const m = matches[index];
    if (m.kind === 'existing' || m.kind === 'conflict') { plan.known.push({ index, sellerId: m.id }); plan.actions.push('skip'); return; }
    if (r.problem) { plan.noOwner++; plan.actions.push(null); return; }
    if (m.kind === 'file') { plan.repeats.push({ index, of: m.row }); plan.actions.push('skip'); return; }
    plan.create++; plan.actions.push('create');
  });
  return plan;
}

export type PeoplePush = {
  /** Every result that is now a People record, new or already there. */
  sellers: { result: PsResult; sellerId: number; created: boolean }[];
  created: number; existing: number; noOwner: number; errors: string[];
};

/** Results into People, without duplicates. `tag` is the list they join; `assignee` owns the new records. */
export async function pushToPeople(workspaceId: number, userId: string | null, results: PsResult[], tag?: string | null): Promise<PeoplePush> {
  const seen = new Set<string>();
  const rows = results.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  const records = rows.map(toImportRecord);
  const review = await reviewDuplicates('sellers', workspaceId, records);
  const plan = planPeople(records, review.matches);
  const out: PeoplePush = { sellers: [], created: 0, existing: plan.known.length, noOwner: plan.noOwner, errors: [] };
  const idOf = new Map<number, number>(plan.known.map((k) => [k.index, k.sellerId]));
  if (plan.create) {
    const { result, report } = await runImport('sellers', workspaceId, userId, records, review, plan.actions, {
      label: SOURCE, assignees: userId ? [userId] : [], stage: null, buyerStatus: '', tags: [SOURCE], planId: null, applyToUpdated: false,
    });
    out.created = result.created; out.errors = result.errors;
    for (const row of report) if (row.result === 'created' && row.id) idOf.set(row.row - 1, row.id);
  }
  for (const rep of plan.repeats) { const id = idOf.get(rep.of); if (id) idOf.set(rep.index, id); }
  const made = new Set(plan.actions.map((a, i) => (a === 'create' ? i : -1)));
  rows.forEach((result, i) => { const sellerId = idOf.get(i); if (sellerId) out.sellers.push({ result, sellerId, created: made.has(i) }); });
  if (tag?.trim() && out.sellers.length) {
    const t = await tagSellers(out.sellers.map((s) => String(s.sellerId)), tag.trim());
    if (!t.ok) out.errors.push(t.message ?? 'The list tag did not save.');
  }
  return out;
}

/** A pushed result, traced at the house the way People traces a seller. */
export const traceRecordOf = (r: PsResult, sellerId: number): TraceRecord => ({
  kind: 'seller', dbId: sellerId, name: r.owner_name ?? r.street,
  address: r.zip || (r.city && r.state) ? { address: r.street, city: r.city ?? '', state: r.state ?? '', zip: (r.zip ?? '').slice(0, 5) } : null,
  mailing: r.mailing,
});

// ---- export ---------------------------------------------------------------------------

const cell = (v: string | number | null | undefined) => (v === null || v === undefined ? '' : String(v));

export function resultsCsv(rows: PsResult[]): string {
  return rowsToCsv([
    ['Address', 'City', 'State', 'ZIP', 'County', 'Owner', 'Owner type', 'Mailing address', 'Estimated value', 'Equity %', 'Estimated equity', 'Open mortgage balance',
      'Beds', 'Baths', 'Sqft', 'Lot sqft', 'Year built', 'Property type', 'Last sale date', 'Last sale price', 'Assessed value', 'Years owned', 'Signals', 'Latitude', 'Longitude', 'Property ID'],
    ...rows.map((r) => [
      r.street, r.city, r.state, r.zip, r.county, r.owner_name, r.owner_type, r.mailing, r.value, r.equity_pct, r.est_equity, r.mortgage_balance,
      r.beds, r.baths, r.sqft, r.lot_sqft, r.year_built, r.property_use ?? r.property_type, r.last_sale_date, r.last_sale_price, r.assessed_value, r.years_owned,
      r.badges.join('; '), r.lat, r.lng, r.id,
    ].map(cell)),
  ]);
}

// ---- formatting -----------------------------------------------------------------------

export const usd = (n: number | null | undefined) => (n == null ? null : '$' + Math.round(n).toLocaleString('en-US'));
export const shortUsd = (n: number | null | undefined) =>
  (n == null ? null : n >= 1e6 ? `$${(n / 1e6).toFixed(n >= 1e7 ? 0 : 2).replace(/\.?0+$/, '')}M` : n >= 1000 ? `$${Math.round(n / 1000)}k` : `$${Math.round(n)}`);
/** 40500 → "40.5K", as the chips read. */
export const compactCount = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 10000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K` : n.toLocaleString('en-US'));
export const shortDate = (s: string | null | undefined) => (s ? new Date(s + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : null);

// ---- the demo (no workspace): a handful of rows so the screen can be seen, never written anywhere ----

const demoRow = (i: number, o: Partial<PsResult> & Pick<PsResult, 'street' | 'lat' | 'lng' | 'value'>, flags: Record<string, unknown> = {}): PsResult => demoScored({
  id: String(9000000 + i), address: `${o.street}, San Antonio, TX ${o.zip ?? '78210'}`, city: 'San Antonio', state: 'TX', zip: '78210', county: 'Bexar',
  beds: 3, baths: 2, sqft: 1400, lot_sqft: 6500, year_built: 1955, property_type: 'SFR', property_use: 'Single Family Residence',
  owner_name: null, owner_type: null, mailing: null, equity_pct: null, est_equity: null, mortgage_balance: null,
  last_sale_date: null, last_sale_price: null, assessed_value: null, years_owned: null, badges: [], score: 0, signals: [], ...o,
}, flags);
function demoScored(r: PsResult, flags: Record<string, unknown>): PsResult {
  const signals = signalsOf({ ...flags, equityPercent: r.equity_pct, yearsOwned: r.years_owned });
  return { ...r, signals, score: leadScore(signals), badges: signals.map((x) => x.label) };
}
export const DEMO_RESULTS: PsResult[] = [
  demoRow(1, { street: '214 Example Ave', lat: 29.4012, lng: -98.4713, value: 212000, owner_name: 'Sample Owner One', owner_type: 'Individual', mailing: '88 Sample Rd, Dallas, TX 75201', equity_pct: 64, est_equity: 135680, mortgage_balance: 76320, last_sale_date: '2009-04-17', last_sale_price: 88000, years_owned: 17 }, { absenteeOwner: true, outOfStateAbsenteeOwner: false }),
  demoRow(2, { street: '1027 Placeholder St', lat: 29.4051, lng: -98.4662, value: 168500, beds: 2, baths: 1, sqft: 980, year_built: 1948, owner_name: 'Sample Holdings LLC', owner_type: 'Company', mailing: '500 Demo Pkwy Ste 4, Austin, TX 78701', equity_pct: 100, est_equity: 168500, last_sale_date: '2019-11-02', last_sale_price: 71000, years_owned: 7 }, { absenteeOwner: true, corporateOwned: true, vacant: true, freeClear: true, cashBuyer: true }),
  demoRow(3, { street: '39 Sample Ct', lat: 29.3978, lng: -98.4641, value: 254000, beds: 4, baths: 2, sqft: 1820, year_built: 1972, owner_name: 'Sample Owner Two & Sample Owner Three', owner_type: 'Individual', equity_pct: 41, est_equity: 104140, mortgage_balance: 149860, last_sale_date: '2015-08-21', last_sale_price: 139000, years_owned: 11 }, { ownerOccupied: true }),
  demoRow(4, { street: '806 Demo Blvd', lat: 29.4089, lng: -98.4735, value: 131000, beds: 3, baths: 1, sqft: 1100, year_built: 1939, owner_name: 'Sample Family Trust', owner_type: 'Trust', mailing: '12 Fixture Ln, Houston, TX 77002', equity_pct: 88, est_equity: 115280, mortgage_balance: 15720, last_sale_date: '1998-02-10', years_owned: 28 }, { absenteeOwner: true, outOfStateAbsenteeOwner: true, inherited: true, taxLien: true }),
  demoRow(5, { street: '1650 Fixture Dr', lat: 29.3931, lng: -98.4702, value: 189900, sqft: 1320, year_built: 1961, owner_name: 'Sample Owner Four', owner_type: 'Individual', equity_pct: 22, est_equity: 41778, mortgage_balance: 148122, last_sale_date: '2022-06-30', last_sale_price: 176000, years_owned: 4 }, { ownerOccupied: true, mlsActive: true }),
  demoRow(6, { street: '77 Mock Ln', lat: 29.4033, lng: -98.4588, value: 98000, beds: 2, baths: 1, sqft: 860, year_built: 1931, equity_pct: 100, est_equity: 98000 }, { vacant: true, freeClear: true, preForeclosure: true }),
];
export const DEMO_CHIPS: PsChips = { total: 6, absentee: 3, vacant: 2, high_equity: 3, free_clear: 2, tax_delinquent: 0, on_market: 1, cash_buyers: 1 };
