// Readable links for CLOZR records, pure and testable
// (`npx tsx tools/slug-links.test.ts`).
//
//   submission  /app/people/{company}/{address}      offerpad/4106-sample-ridge-ct
//   deal        /app/deals/{address}[-{city}]        4106-sample-ridge-ct-sugar-land
//   buyer       /app/buyers/{name}                   dereck-kelley
//
// The id forms (`/app/people/s42/d7`, `/app/deals/d7`, `/app/buyers/b9`) stay
// valid forever: webhooks (webhook_record_url, migration 448), emails
// (functions/_shared/app-paths.ts) and every link already sent use them.
// A slug link is a second name for the same record, never a new id.

import type { Buyer, Deal, Person, Vendor } from './clozr-types';
import type { Route } from './routes';

/** Lowercase, ascii, hyphen separated, no leading or trailing hyphen, capped. */
export function slugify(raw: string | null | undefined, max = 60): string {
  const s = String(raw ?? '')
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/&/g, ' and ').replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return s.length > max ? s.slice(0, max).replace(/-+$/g, '') : s;
}

/** An id segment the router already owns: s42, d7, b9, v12, k3, p1, ap2. A slug may not look like one. */
const ID_LIKE = /^(?:ap|[sdbvkp])_?\d+$|^d_[a-z0-9_-]+$/;
export const isIdSegment = (seg: string): boolean => ID_LIKE.test(seg);

/** A segment that is safe to use as a slug (never an id, never a reserved word). */
const RESERVED = new Set(['deal-sheet', 'tc', 'dispo']);
export function safeSlug(raw: string | null | undefined, max = 60): string {
  const s = slugify(raw, max);
  if (!s) return '';
  return isIdSegment(s) || RESERVED.has(s) ? s + '-x' : s;
}

export type SubmissionKey = { company: string; address: string };
export type DealKey = { address: string; city?: string | null; zip?: string | null };

/** Company slug: the vendor or company name, else the seller's name. */
export const companySlug = (vendorOrCompany: string | null | undefined, sellerName?: string | null): string =>
  safeSlug(vendorOrCompany) || safeSlug(sellerName);

/** Address slug from properties.line1: "4106 Sample Ridge Ct" gives 4106-sample-ridge-ct. */
export const addressSlug = (line1: string | null | undefined): string => safeSlug(line1, 70);

/** Buyer slug from the buyer's name, else company. */
export const buyerSlug = (name: string | null | undefined, company?: string | null): string => safeSlug(name) || safeSlug(company);

/** The qualifier that is added on a collision, strongest first: city, zip, then the id. */
export function disambiguate<T>(
  hits: readonly T[], opts: { city?: (t: T) => string | null | undefined; zip?: (t: T) => string | null | undefined; id: (t: T) => string },
): Map<string, T> {
  // key → record for every record in `hits`, which all share one base slug.
  const out = new Map<string, T>();
  const taken = (k: string) => out.has(k);
  for (const t of hits) {
    const cands = [
      opts.city ? slugify(opts.city(t)) : '', opts.zip ? slugify(opts.zip(t)) : '',
    ].filter(Boolean);
    let key = '';
    for (const c of cands) { if (!taken(c) && hits.filter((h) => (opts.city ? slugify(opts.city(h)) : '') === c || (opts.zip ? slugify(opts.zip(h)) : '') === c).length === 1) { key = c; break; } }
    out.set(key || opts.id(t), t);
  }
  return out;
}

/**
 * Pick one record for a slug that names several. Newest active wins; archived
 * only when nothing active matches. `ambiguous` is true when more than one
 * active record shares the slug, so the page can offer a picker.
 */
export function pickBySlug<T>(
  hits: readonly T[], f: { archived: (t: T) => boolean; created: (t: T) => string | number | null | undefined },
): { hit: T | null; ambiguous: boolean; others: T[] } {
  const live = hits.filter((h) => !f.archived(h));
  const pool = live.length ? live : [...hits];
  const ts = (t: T) => { const v = f.created(t); return typeof v === 'number' ? v : Date.parse(String(v ?? '')) || 0; };
  const sorted = [...pool].sort((a, b) => ts(b) - ts(a));
  return { hit: sorted[0] ?? null, ambiguous: live.length > 1, others: sorted.slice(1) };
}

// ---- canonical links -------------------------------------------------------

export type LinkBase = '/app' | '/demo';
const at = (base: string, ...segs: string[]) => base + '/' + segs.join('/');

export type SubmissionLink = { sellerId: number | string | null; dealId: number | string; vendor?: string | null; sellerName?: string | null; line1?: string | null };
export type DealLink = { dealId: number | string; line1?: string | null; city?: string | null };
export type BuyerLink = { buyerId: number | string; name?: string | null; company?: string | null };

const n = (v: number | string | null | undefined, p: string) => { const m = String(v ?? '').match(/(\d{1,18})$/); return m ? p + m[1] : null; };

/**
 * The canonical link for a submission (a deal that has a seller): the slug
 * form when both parts exist, else `/people/s{id}/d{id}`, else `/deals/d{id}`.
 * `unique` says whether the company+address pair names one record; when it
 * does not, the id form is used so the link can never open the wrong house.
 */
export function submissionPath(l: SubmissionLink, opts: { base?: LinkBase; unique?: boolean } = {}): string {
  const base = opts.base ?? '/app';
  const d = n(l.dealId, 'd'); const s = n(l.sellerId, 's');
  if (!d) return at(base, 'people');
  const co = companySlug(l.vendor, l.sellerName); const ad = addressSlug(l.line1);
  if (s && co && ad && opts.unique !== false) return at(base, 'people', co, ad);
  return s ? at(base, 'people', s, d) : at(base, 'deals', d);
}

/** `/deals/{address}-{city}`; `/deals/d{id}` when no address or the slug is not unique. */
export function dealPath(l: DealLink, opts: { base?: LinkBase; unique?: boolean } = {}): string {
  const base = opts.base ?? '/app';
  const d = n(l.dealId, 'd');
  if (!d) return at(base, 'deals');
  const ad = addressSlug(l.line1);
  if (!ad || opts.unique === false) return at(base, 'deals', d);
  const city = slugify(l.city);
  return at(base, 'deals', city ? `${ad}-${city}`.slice(0, 90) : ad);
}

export function buyerPath(l: BuyerLink, opts: { base?: LinkBase; unique?: boolean } = {}): string {
  const base = opts.base ?? '/app';
  const b = n(l.buyerId, 'b');
  if (!b) return at(base, 'buyers');
  const sl = buyerSlug(l.name, l.company);
  return sl && opts.unique !== false ? at(base, 'buyers', sl) : at(base, 'buyers', b);
}

/** An absolute link: origin without a trailing slash plus a path from above. */
export const linkTo = (origin: string, path: string): string => String(origin ?? '').replace(/\/+$/, '') + path;

// ---- reading a slug path ---------------------------------------------------

export type SlugRoute =
  | { kind: 'submission'; company: string; address: string }
  | { kind: 'deal'; slug: string }
  | { kind: 'buyer'; slug: string }
  | { kind: 'person'; slug: string }
  | { kind: 'vendor'; slug: string };

/**
 * What a path that parsePath (lib/routes.ts) did not read as an id route
 * names, or null. `/people/{company}/{address}`, `/deals/{slug}`, `/buyers/{slug}`.
 * An id segment is never a slug, so this never competes with s42, d7, b9.
 */
export function parseSlugPath(pathname: string, base: string = '/app'): SlugRoute | null {
  if (pathname !== base && !pathname.startsWith(base + '/')) return null;
  const segs = pathname.slice(base.length).replace(/^\/|\/$/g, '').split('/');
  const ok = (s: string | undefined): s is string => !!s && /^[a-z0-9][a-z0-9-]{0,89}$/.test(s) && !isIdSegment(s);
  const [a, b, c] = segs;
  if (a === 'people' && segs.length === 3 && ok(b) && ok(c) && !RESERVED.has(c)) return { kind: 'submission', company: b, address: c };
  if (a === 'people' && segs.length === 2 && ok(b)) return { kind: 'person', slug: b };
  if (a === 'vendors' && segs.length === 2 && ok(b)) return { kind: 'vendor', slug: b };
  if (a === 'deals' && segs.length === 2 && ok(b)) return { kind: 'deal', slug: b };
  if (a === 'buyers' && segs.length === 2 && ok(b)) return { kind: 'buyer', slug: b };
  return null;
}

export type RecordLink = {
  route: Route; path: string; label: string;
  archived: boolean; created?: string | null; city?: string; zip?: string;
};

type RecordAddress = { screen: string; id: string | null; deal: string | null };
const routeKey = (r: RecordAddress) =>
  r.screen + ':' + (r.screen === 'dealSheet' ? r.deal ?? '' : (r.id ?? '') + ':' + (r.deal ?? ''));

/** A record's readable link exists only on these screens, under these paths: nothing else needs the index built. */
const LINKED_SCREENS = new Set(['person', 'vendor', 'dealSheet', 'buyer']);
const LINKED_PATH = /^\/app\/(?:people|vendors|deals|buyers)\//;
const BY_ROUTE_KEY = new Intl.Collator('en', { numeric: true });

/**
 * Built on the first lookup that can have an answer, not when the records
 * arrive: it slugs every seller, deal, buyer and vendor (about 400 ms on a
 * 26,000-buyer workspace), and it used to run on every data load on every
 * screen, the Inbox and the dialer included, which never read it.
 */
export function recordLinkIndex(records: { people: Person[]; archivedPeople?: Person[]; deals: Deal[]; buyers: Buyer[]; vendors?: Vendor[] }) {
  let built: ReturnType<typeof buildRecordLinks> | null = null;
  const index = () => (built ??= buildRecordLinks(records));
  return {
    path: (route: RecordAddress) => (LINKED_SCREENS.has(route.screen) ? index().byRecord.get(routeKey(route))?.path ?? null : null),
    resolve: (path: string) => (LINKED_PATH.test(path) ? index().byPath.get(path.replace(/\/$/, '')) ?? null : null),
  };
}

function buildRecordLinks(records: { people: Person[]; archivedPeople?: Person[]; deals: Deal[]; buyers: Buyer[]; vendors?: Vendor[] }) {
  const people = new Map([...records.people, ...(records.archivedPeople ?? [])].map((person) => [person.id, person]));
  const groups = new Map<string, RecordLink[]>();
  const add = (link: RecordLink) => {
    if (!parseSlugPath(link.path)) return;
    const group = groups.get(link.path);
    if (group) group.push(link);
    else groups.set(link.path, [link]);
  };
  const archivedPeople = new Set(records.archivedPeople?.map((person) => person.id));
  for (const person of people.values()) {
    const property = person.property;
    const slug = addressSlug(property?.addr);
    if (!/^s\d+$/.test(person.id) || !slug) continue;
    add({
      route: { screen: 'person', id: person.id, deal: null, tab: null },
      path: at('/app', 'people', slug),
      label: [property.addr, property.city, property.zip].filter(Boolean).join(', '),
      city: property.city, zip: property.zip, created: person.createdAt, archived: archivedPeople.has(person.id),
    });
  }
  for (const vendor of records.vendors ?? []) {
    const slug = safeSlug(vendor.name);
    if (!/^v\d+$/.test(vendor.id) || !slug) continue;
    add({
      route: { screen: 'vendor', id: vendor.id, deal: null, tab: null },
      path: at('/app', 'vendors', slug),
      label: vendor.name, city: vendor.city, archived: false,
    });
  }
  for (const d of records.deals) {
    if (!/^d\d+$/.test(d.id) || !/^s\d+$/.test(d.personId) || !d.addr) continue;
    const p = people.get(d.personId);
    if (!p) continue;
    const v = d.vendorSellers?.[0];
    const label = [d.addr, d.city, d.zip].filter(Boolean).join(', ');
    const common = { label, city: d.city, zip: d.zip, archived: !!d.archived, created: d.submittedAt ?? d.createdAt };
    add({ ...common, route: { screen: 'dealSheet', id: p.id, deal: d.id, tab: null }, path: dealPath({ dealId: d.id, line1: d.addr, city: d.city }) });
    add({ ...common, route: { screen: 'person', id: p.id, deal: d.id, tab: null }, path: submissionPath({
      sellerId: p.id, dealId: d.id, line1: d.addr, vendor: d.tracker?.leadSource || v?.company || v?.name, sellerName: p.name,
    }) });
  }
  for (const b of records.buyers) {
    if (!/^b\d+$/.test(b.id)) continue;
    add({ label: [b.name, b.company !== b.name && b.company].filter(Boolean).join(', '), created: b.createdAt,
      archived: b.stage === 'Archived' || b.status === 'Archived',
      route: { screen: 'buyer', id: b.id, deal: null, tab: null }, path: buyerPath({ buyerId: b.id, name: b.name, company: b.company }) });
  }

  const byRecord = new Map<string, RecordLink>();
  const byPath = new Map<string, { hit: RecordLink; choices: RecordLink[] }>();
  for (const [path, group] of groups) {
    group.sort((a, b) => BY_ROUTE_KEY.compare(routeKey(a.route), routeKey(b.route)));
    const picked = pickBySlug(group, { archived: (r) => r.archived, created: (r) => r.created });
    const hit = picked.hit!;
    const alternatives = group.filter((r) => r !== hit).map((r) => {
      // A deal's base already ends in its city. Qualify a same-city deal by ZIP first.
      const city = r.route.screen === 'person' ? slugify(r.city) : '';
      const zip = slugify(r.zip);
      const recordId = r.route.deal ?? r.route.id!;
      const suffixes = [
        city && group.filter((other) => slugify(other.city) === city).length === 1 ? city : '',
        zip && group.filter((other) => slugify(other.zip) === zip).length === 1 ? zip : '',
        recordId, recordId + '-x',
      ].filter(Boolean);
      const unique = suffixes.map((suffix) => path.slice(0, Math.min(path.length, path.lastIndexOf('/') + 91 - suffix.length - 1)).replace(/-+$/, '') + '-' + suffix)
        .find((candidate) => !groups.has(candidate) && !byPath.has(candidate));
      if (!unique) return r;
      const link = { ...r, path: unique };
      byPath.set(unique, { hit: link, choices: [] });
      byRecord.set(routeKey(link.route), link);
      return link;
    });
    byRecord.set(routeKey(hit.route), hit);
    byPath.set(path, { hit, choices: picked.ambiguous ? [hit, ...alternatives.filter((r) => !r.archived && r.path !== path)] : [] });
  }
  return { byRecord, byPath };
}
