/**
 * POST /property-search: off-market property search over RealEstateAPI
 * PropertySearch, for the Property Search screen.
 *
 * The key (REAL_ESTATE_API_API_KEY) stays here; the caller's JWT decides the
 * workspace. The query rules are in _shared/property-search.ts and the client
 * and credit ledger are shared (_shared/reapi.ts), so one monthly credit cap
 * covers them.
 *
 * Body: { workspace_id, action, ... }
 *   autocomplete { q }                     → { results }                             address suggestions, 0 credits
 *   count  { query }                       → { chips, cached }                       two count calls, 0 credits
 *   page   { query, sort?, page?, size? }  → { results, total, page, size, cached, credits }
 *                                            1 credit per record returned, at most 50 a page
 *   detail { reapi_id }                    → { detail, cached, credits }             1 credit, cached 30 days
 *   match  { addresses: string[] }         → { matches: { input, result | null }[], credits }
 *                                            an uploaded list: each full address looked up once (1 credit a hit, cached), 100 a call
 *
 * A count or a page already answered in the last 24 hours comes from
 * property_search_cache and costs nothing. A refused key, empty credits or a
 * rate limit is an error, never an empty result.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { corsFor, jsonWith, memberRole, rateLimit, tooMany } from '../_shared/security.ts';
import { type CreditCtx, ReapiError, cachedDetail, overBudget, putCache, reapi, spend } from '../_shared/reapi.ts';
import { type CountyTax, type PsQuery, type PsResult, PS_CACHE_HOURS, PS_PAGE_DEFAULT, cacheKey, chipsFrom, countBodies, countyKey, countyOnly, mapDetail, mapResult, pageBody, parseQuery, parseSort, withCountyTax } from '../_shared/property-search.ts';

// deno-lint-ignore no-explicit-any
type Any = any;

const MATCH_MAX = 100; // addresses one upload call may look up

async function cached(ctx: CreditCtx, key: string): Promise<Any | null> {
  const since = new Date(Date.now() - PS_CACHE_HOURS * 36e5).toISOString();
  const { data } = await ctx.admin.from('property_search_cache').select('payload').eq('workspace_id', ctx.ws).eq('key', key).gte('fetched_at', since).maybeSingle();
  return data?.payload ?? null;
}
async function keep(ctx: CreditCtx, key: string, kind: 'count' | 'page', payload: Any) {
  await ctx.admin.from('property_search_cache').upsert({ workspace_id: ctx.ws, key, kind, payload, fetched_at: new Date().toISOString(), fetched_by: ctx.userId }, { onConflict: 'workspace_id,key' });
  // Old answers go when a new one is written: nothing reads them past the expiry.
  await ctx.admin.from('property_search_cache').delete().eq('workspace_id', ctx.ws).lt('fetched_at', new Date(Date.now() - 7 * 864e5).toISOString());
}

/** Each address looked up as one PropertySearch record, four at a time. A refused key or empty credits stops the rest; what was matched is still returned. */
async function matchAll(ctx: CreditCtx, inputs: string[]): Promise<{ matches: { input: string; result: Any }[]; stop: ReapiError | null }> {
  const matches: { input: string; result: Any }[] = new Array(inputs.length);
  let next = 0; let stop: ReapiError | null = null;
  await Promise.all(Array.from({ length: Math.min(4, inputs.length) }, async () => {
    while (next < inputs.length && !stop) {
      const i = next++; const input = inputs[i];
      const body = { address: input, size: 1 };
      const key = await cacheKey(body);
      let row = await cached(ctx, key);
      if (!row) {
        try {
          const j = await reapi('PropertySearch', body);
          const rows: Any[] = Array.isArray(j?.data) ? j.data : [];
          await spend(ctx, 'search', rows.length);
          row = { results: rows.map(mapResult).filter(Boolean).slice(0, 1) };
          await keep(ctx, key, 'page', row);
        } catch (e) {
          if (e instanceof ReapiError && e.status !== 502) { stop = e; }
          row = { results: [] };
        }
      }
      matches[i] = { input, result: row.results?.[0] ?? null };
    }
  }));
  return { matches: matches.filter(Boolean), stop: stop as ReapiError | null };
}

// County tax records (table county_tax_delinquent, filled by tools/tax-harvest) come
// first for anything tax delinquent; RealEstateAPI's own filter is the fallback.
// A missing table or an empty county reads as "no county data", never as an error.

/** The county a search is scoped to, when it is scoped to exactly one. */
const taxPlace = (q: PsQuery) => (q.county && q.state && !q.reapi_id ? { state: String(q.state).toUpperCase(), county: countyKey(q.county) } : null);

async function countyTaxCount(ctx: CreditCtx, q: PsQuery): Promise<number> {
  const at = taxPlace(q); if (!at) return 0;
  const { count } = await ctx.admin.from('county_tax_delinquent').select('account', { count: 'exact', head: true }).eq('state', at.state).eq('county', at.county);
  return count ?? 0;
}

/** Marks the cards whose address is on a county list. */
async function tagCountyTax(ctx: CreditCtx, results: PsResult[]): Promise<PsResult[]> {
  if (!results.length) return results;
  // The tax account first, then the address in USPS short form: both rules live in county_tax_lookup (migration 491).
  const { data } = await ctx.admin.rpc('county_tax_lookup', { p: results.map((r) => ({ street: r.street, zip: r.zip, apn: r.apn ?? null, state: r.state, county: countyKey(r.county) })) });
  const by = new Map<number, Any>((data ?? []).map((t: Any) => [t.idx, t]));
  return results.map((r, i) => (by.has(i) ? withCountyTax(r, by.get(i)) : r));
}

Deno.serve(async (req) => {
  const cors = corsFor(req);
  const json = jsonWith(cors);
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const url = Deno.env.get('SUPABASE_URL')!;
  const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: req.headers.get('authorization') ?? '' } }, auth: { persistSession: false } });
  const { data: who } = await asCaller.auth.getUser();
  if (!who?.user) return json({ error: 'sign in first' }, 401);

  let b: Any;
  try { b = await req.json(); } catch { return json({ error: 'body is not valid JSON' }, 400); }
  const ws = Number(b?.workspace_id);
  if (!Number.isInteger(ws) || ws <= 0) return json({ error: 'workspace_id is required' }, 422);
  if (!(await memberRole(asCaller, ws, who.user.id))) return json({ error: 'not a member of that workspace' }, 403);

  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const ctx: CreditCtx = { ws, userId: who.user.id, admin, credits: {}, runId: null };
  const rl = await rateLimit(admin, `property-search:${who.user.id}`, 90, 60);
  if (!rl.allowed) return tooMany(cors, rl);
  const action = String(b.action ?? '');

  try {
    // The address box: free, so it spends no credits.
    if (action === 'autocomplete') {
      const q = String(b.q ?? '').trim().slice(0, 120);
      if (q.length < 3) return json({ results: [] });
      const j = await reapi('AutoComplete', { search: q, search_types: ['A'] });
      const results = (Array.isArray(j?.data) ? j.data : []).slice(0, 8).map((d: Any) => ({
        title: String(d?.title ?? d?.address ?? ''), address: String(d?.street ?? d?.address ?? ''),
        city: d?.city ?? null, state: d?.state ?? null, zip: d?.zip ?? null, reapi_id: d?.id != null ? String(d.id) : null,
        lat: Number(d?.latitude) || null, lng: Number(d?.longitude) || null,
      }));
      return json({ results });
    }

    if (action === 'detail') {
      const id = String(b.reapi_id ?? '');
      if (!/^\d{1,15}$/.test(id)) return json({ error: 'reapi_id is required' }, 422);
      let d = await cachedDetail(ctx, id);
      const hit = !!d;
      if (!d) {
        const block = await overBudget(ctx); if (block) return json({ error: block }, 402);
        d = (await reapi('PropertyDetail', { id: Number(id) }))?.data ?? null;
        if (!d) return json({ error: 'RealEstateAPI has no record for that property.' }, 404);
        await spend(ctx, 'detail', 1);
        await putCache(ctx, [{ reapi_id: id, detail: d }]);
      }
      return json({ detail: mapDetail(d), cached: hit, credits: ctx.credits });
    }

    if (action === 'match') {
      const inputs: string[] = [...new Set((Array.isArray(b.addresses) ? b.addresses : []).map((a: unknown) => String(a ?? '').trim().replace(/\s+/g, ' ').slice(0, 200)).filter((a: string) => a.length > 7))].slice(0, MATCH_MAX) as string[];
      if (!inputs.length) return json({ error: 'addresses is required' }, 422);
      const block = await overBudget(ctx); if (block) return json({ error: block }, 402);
      const { matches, stop } = await matchAll(ctx, inputs);
      return json({ matches, stopped: stop ? stop.message : null, credits: ctx.credits });
    }

    if (action !== 'count' && action !== 'page') return json({ error: 'unknown action' }, 422);
    const parsed = parseQuery(b.query);
    if ('error' in parsed) return json({ error: parsed.error }, 422);
    const q = parsed.query;

    if (action === 'count') {
      if (q.reapi_id) return json({ error: 'A count needs an area, not one property.' }, 422);
      const bodies = countBodies(q);
      const key = await cacheKey(bodies.summary);
      const hit = await cached(ctx, key);
      if (hit) return json({ chips: hit, cached: true });
      const countyTax = await countyTaxCount(ctx, q);
      let chips;
      if (q.tax_delinquent && countyTax) {
        // The county list is the result set: its houses are looked up one by one on the page.
        chips = { ...chipsFrom({}, {}), total: countyTax, tax_delinquent: countyTax };
      } else {
        const [summary, tax] = await Promise.all([reapi('PropertySearch', bodies.summary), reapi('PropertySearch', bodies.tax)]);
        chips = chipsFrom(summary, tax);
        if (countyTax) chips.tax_delinquent = countyTax;
        await spend(ctx, 'count', 2);
      }
      await keep(ctx, key, 'count', chips);
      return json({ chips, cached: false });
    }

    const body = pageBody(q, parseSort(b.sort), Number(b.page) || 0, Number(b.size) || PS_PAGE_DEFAULT);
    const size = body.size as number;
    const page = (body.resultIndex as number) / size;
    const at = q.tax_delinquent ? taxPlace(q) : null;
    if (at) {
      // ponytail: the county list ignores the search's other filters (beds, value, owner). Filter the matched records here if that matters.
      const { data: listed, count } = await admin.from('county_tax_delinquent').select('source,account,street,city,state,county,zip,status,sale_date,amount_due,adjudged_value', { count: 'exact' })
        .eq('state', at.state).eq('county', at.county).order('amount_due', { ascending: false, nullsFirst: false }).order('account').range(page * size, page * size + size - 1);
      if (count) {
        const block = await overBudget(ctx); if (block) return json({ error: block }, 402);
        const rows = (listed ?? []) as CountyTax[];
        // No house is dropped and no wrong house is shown. RealEstateAPI's address search is fuzzy
        // ("190 PR 917" came back as "190 Sample Cir"), so an address match only counts when the
        // database confirms it against a county row by tax account or normalised address
        // (county_tax_lookup). Unconfirmed, the tax account is tried as a parcel number; failing
        // that, the county's own row is the card.
        const { matches, stop } = await matchAll(ctx, rows.map((t) => [t.street, t.city, [t.state, String(t.zip ?? '').slice(0, 5)].filter(Boolean).join(' ')].filter(Boolean).join(', ')));
        const cand: Any[] = rows.map((_, i) => matches[i]?.result ?? null);
        const { data: confirmed } = await admin.rpc('county_tax_lookup', { p: cand.map((r) => (r ? { street: r.street, zip: r.zip, apn: r.apn ?? null, state: r.state, county: countyKey(r.county) } : {})) });
        const ok = new Set((confirmed ?? []).map((x: Any) => x.idx));
        const found: Any[] = cand.map((r, i) => (r && ok.has(i) ? r : null));
        if (!stop) {
          const acct = (v: unknown) => String(v ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          await Promise.all(rows.map(async (t, i) => {
            if (found[i]) return;
            try {
              const j = await reapi('PropertySearch', { apn: t.account, county: t.county, state: t.state, size: 1 });
              const hit = (Array.isArray(j?.data) ? j.data : []).map(mapResult).filter(Boolean)[0];
              if (hit) await spend(ctx, 'search', 1);
              if (hit && acct(hit.apn) === acct(t.account)) found[i] = hit;
            } catch { /* the county row still shows */ }
          }));
        }
        const results = rows.map((t, i) => (found[i] ? withCountyTax(found[i], t) : countyOnly(t)));
        return json({ results, total: count, page, size, cached: false, credits: ctx.credits });
      }
    }
    const key = await cacheKey(body);
    const hit = await cached(ctx, key);
    if (hit) return json({ ...hit, results: await tagCountyTax(ctx, hit.results ?? []), page, size, cached: true, credits: {} });
    const block = await overBudget(ctx); if (block) return json({ error: block }, 402);
    const j = await reapi('PropertySearch', body);
    const rows: Any[] = Array.isArray(j?.data) ? j.data : [];
    // RealEstateAPI bills a credit for every record it returns, mapped or not.
    await spend(ctx, 'search', rows.length);
    const payload = { results: rows.map(mapResult).filter(Boolean), total: Number(j?.resultCount) || rows.length };
    await keep(ctx, key, 'page', payload);
    return json({ ...payload, results: await tagCountyTax(ctx, payload.results as PsResult[]), page, size, cached: false, credits: ctx.credits });
  } catch (e) {
    if (e instanceof ReapiError) return json({ error: e.message }, e.status);
    console.error('property-search', (e as Error).message);
    return json({ error: 'Property Search could not finish that. Try again.' }, 500);
  }
});
