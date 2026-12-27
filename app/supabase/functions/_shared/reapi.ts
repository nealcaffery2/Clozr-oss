/**
 * The one RealEstateAPI client (REAL_ESTATE_API_API_KEY, server side only) and
 * the credit ledger around it. skip-trace and property-search both use the ledger; property-search calls
 * through here, so a refused key, empty credits and the workspace's monthly cap
 * read the same everywhere.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

// deno-lint-ignore no-explicit-any
type Any = any;

const REAPI = 'https://api.realestateapi.com/v2';

export class ReapiError extends Error { constructor(msg: string, public status = 502) { super(msg); } }

/** The key, or a 503 that says how to connect it. */
export function reapiKey(): string {
  const k = (Deno.env.get('REAL_ESTATE_API_API_KEY') ?? '').trim();
  if (!k) throw new ReapiError('RealEstateAPI is not connected: set the REAL_ESTATE_API_API_KEY secret on the Supabase project.', 503);
  return k;
}

/** One RealEstateAPI call. Throws on anything but a 2xx so a dead key never reads as an empty neighbourhood. */
export async function reapi(path: 'PropertySearch' | 'PropertyDetail' | 'SkipTrace' | 'AutoComplete', body: Record<string, unknown>): Promise<Any> {
  const res = await fetch(`${REAPI}/${path}`, {
    method: 'POST',
    headers: { 'x-api-key': reapiKey(), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  if (res.status === 401 || res.status === 403) throw new ReapiError('RealEstateAPI rejected the key: check REAL_ESTATE_API_API_KEY on the Supabase project.', 503);
  if (res.status === 402) throw new ReapiError('RealEstateAPI is out of credits: top up the account at realestateapi.com, then try again.', 402);
  if (res.status === 429) throw new ReapiError('RealEstateAPI is rate limiting this account right now. Try again in a minute.', 429);
  if (res.status === 404 && path === 'PropertyDetail') return null;
  if (!res.ok) throw new ReapiError(`RealEstateAPI answered ${res.status} on ${path}.`);
  return await res.json();
}

/**
 * Every row a query matches. PostgREST caps a response at 1,000 rows whatever
 * .limit() says, so a bare read of a big list silently stops matching
 * after the first thousand. Pages until a short page, up to `max`.
 */
export async function allRows(q: (from: number, to: number) => PromiseLike<{ data: Any[] | null }>, max = 50000): Promise<Any[]> {
  const out: Any[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data } = await q(from, from + 999);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export type CreditKind = 'search' | 'detail' | 'skiptrace' | 'count' | 'vision' | 'deeds' | 'scrape';
export type CreditCtx = { ws: number; userId: string | null; admin: SupabaseClient; credits: Record<string, number>; runId: number | null };

export async function spend(ctx: CreditCtx, kind: CreditKind, units: number) {
  if (!units) return;
  ctx.credits[kind] = (ctx.credits[kind] ?? 0) + units;
  await ctx.admin.from('genius_credit_log').insert({ workspace_id: ctx.ws, run_id: ctx.runId, kind, units, created_by: ctx.userId });
}

/** The workspace's monthly credit cap (workspaces.settings.genius_monthly_credit_cap), and what this month has used. */
export async function budget(ctx: CreditCtx): Promise<{ cap: number | null; used: number }> {
  const { data: w } = await ctx.admin.from('workspaces').select('settings').eq('id', ctx.ws).maybeSingle();
  const cap = Number((w?.settings as Any)?.genius_monthly_credit_cap);
  const start = new Date(); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
  const data = await allRows((a, b) => ctx.admin.from('genius_credit_log').select('units').eq('workspace_id', ctx.ws)
    .in('kind', ['search', 'detail', 'skiptrace', 'vision', 'deeds', 'scrape']).gte('created_at', start.toISOString()).order('id').range(a, b));
  const used = data.reduce((a: number, r: { units: number }) => a + (r.units ?? 0), 0);
  return { cap: Number.isFinite(cap) && cap > 0 ? cap : null, used };
}

export async function overBudget(ctx: CreditCtx): Promise<string | null> {
  const b = await budget(ctx);
  return b.cap !== null && b.used >= b.cap
    ? `This workspace has used its Genius credits for the month (${b.used.toLocaleString('en-US')} of ${b.cap.toLocaleString('en-US')}). An owner can raise the cap in Settings.`
    : null;
}

export const DETAIL_TTL_DAYS = 30;

/** A PropertyDetail (or any record filed under a key) this workspace paid for in the last 30 days. */
export async function cachedDetail(ctx: Pick<CreditCtx, 'ws' | 'admin'>, id: string): Promise<Any | null> {
  const since = new Date(Date.now() - DETAIL_TTL_DAYS * 864e5).toISOString();
  const { data } = await ctx.admin.from('genius_property_cache').select('detail').eq('workspace_id', ctx.ws).eq('reapi_id', id).gte('fetched_at', since).maybeSingle();
  return data?.detail ?? null;
}
export async function putCache(ctx: Pick<CreditCtx, 'ws' | 'admin'>, rows: { reapi_id: string; detail: Any }[]) {
  if (!rows.length) return;
  await ctx.admin.from('genius_property_cache').upsert(rows.map((r) => ({ workspace_id: ctx.ws, ...r, fetched_at: new Date().toISOString() })), { onConflict: 'workspace_id,reapi_id' });
}
