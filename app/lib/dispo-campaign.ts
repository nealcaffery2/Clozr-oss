// Dispo campaigns from the browser's side: what the builder reads, the AI
// intros, launch, results, and the "send due texts now" fallback.
//
// The rules (levels, probability, facts, fallbacks, splitting, timing) live in
// supabase/functions/_shared/dispo-rules.ts, shared with the edge functions.
// Sending on a schedule is server-side (migration 53 + dispo-campaign-tick).

import { isRealtor, realtorInMarket, realtorMarketBlock, type RealtorBuyer } from '../supabase/functions/_shared/dispo-realtor-market';
export { isRealtor, realtorInMarket };
import { BULK_BUYER_SOURCE, isBuyerProspect } from './prospect-lists';
import { BLACKLIST_MESSAGE, loadBlocked, type BlacklistDb } from './blacklist';
import { supabase } from './supabase';
import { mirrorDispoPlan, setDispoPlanActive } from './plans';
import { talkr, TalkrError, toE164, type MeDto } from './talkr';
import { carrierCheck, carrierReport } from './carrier-safe';
import { phoneTail } from './bell-events';
import type { PriorSend } from './blast-dupes';
import type {
  BuyerAutomationRuleRow, DispoCampaignRow, DispoMessageRow, DispoRecipientRow, Json,
} from './database.types';
import {
  type BuyerFacts, type BuyerStats, type ClosedDealRow, type DealFacts, type GeniusRunRow, type PurchaseSource,
  buyerFacts, purchasesFor,
} from '../supabase/functions/_shared/dispo-rules';
import { type Rates, DEFAULT_RATES } from './dispo-funds';
import { blastPrice, moneyOrNull } from './dispo-price';

type Result<T> = { ok: true; data: T } | { ok: false; message: string };
const NO_DB = { ok: false as const, message: 'Campaigns run on a signed-in workspace.' };
const PAGE = 1000;

// ---- hand-off from the Buyers bulk bar and the Matches tab ---------------------
const prefillKey = (dealId: number) => `clozr:campaign:${dealId}`;

/** Remember buyers to include when this deal's builder next opens. */
export function prefillCampaign(dealId: number, buyerIds: number[]): void {
  try {
    const have = takePrefill(dealId, false);
    sessionStorage.setItem(prefillKey(dealId), JSON.stringify(Array.from(new Set([...have, ...buyerIds]))));
  } catch { /* storage blocked: the builder just opens without them */ }
}
export function takePrefill(dealId: number, clear = true): number[] {
  try {
    const raw = sessionStorage.getItem(prefillKey(dealId));
    if (clear) sessionStorage.removeItem(prefillKey(dealId));
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.map(Number).filter(Number.isFinite) : [];
  } catch { return []; }
}

// ---- what the builder reads ------------------------------------------------------
export type CampaignBuyer = {
  id: number; name: string; company: string | null; phone: string | null; email: string | null;
  status: string; vip: boolean; vetted: boolean; blacklisted: boolean; preferredChannel: string; wantsFollowUps: boolean;
  tags: string[]; markets: string[]; strategies: string[]; priceMin: number | null; priceMax: number | null;
  cities: string[]; zips: string[]; buyerType: string | null; notes: string | null; source: string | null; lastActivityAt: string | null;
  criteria?: RealtorBuyer['criteria'];
  /** An AI agent is working this buyer (active or paused): campaigns leave them out (migration 185). */
  onAgent?: boolean;
};
export type MatchLite = { deal_id: number; buyer_id: number; score: number; reasons: string[]; status: string; sent_at: string | null; replied_at: string | null; updated_at: string };

export type CampaignData = {
  deal: DealFacts & {
    id: number; price: number | null; updatedAt: string; sellerId: number | null; state?: string | null;
    /** offer_amount. Null when the contract is not set. */
    contract: number | null;
    /** deals.marketed_price. Null when unset, in which case price is the contract plus the spread. */
    marketedPrice: number | null;
  };
  buyers: CampaignBuyer[];
  matches: MatchLite[];
  offers: { buyer_id: number; deal_id: number | null; amount: number | null; sent_at: string }[];
  closed: ClosedDealRow[];
  runs: GeniusRunRow[];
  inbound: { buyer_id: number; occurred_at: string }[];
  photos: { id: number; name: string; url: string }[];
  templates: { id: number; name: string; channel: 'sms' | 'email'; category: string | null; subject: string | null; body_text: string; body_html: string | null }[];
  gmail: { id: number; email: string; user_id: string }[];
};

/**
 * Every row, a page at a time: the first page alone, then four pages at once
 * while pages keep coming back full (15,000 buyers was fifteen requests one
 * after another). Rows stay in order.
 */
async function all<T>(make: () => { range: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }> }): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0, wave = 1; ; wave = 4) {
    const pages = await Promise.all(Array.from({ length: wave }, (_, i) => make().range(from + i * PAGE, from + (i + 1) * PAGE - 1)));
    for (const r of pages) {
      if (r.error) throw new Error(r.error.message);
      rows.push(...(r.data ?? []));
      if ((r.data ?? []).length < PAGE) return rows;
    }
    from += wave * PAGE;
  }
}

/**
 * One read per deal at a time: the builder and the quick campaign opening
 * together share it. Nothing is kept once it lands, so a buyer blacklisted a
 * moment ago is never planned from a stale copy.
 */
const campaignCache = new Map<string, { at: number; p: Promise<Result<CampaignData>> }>();
/** Drop the cached builder data (after a launch, or when the deal's buyers change). */
export function forgetCampaignData(dealId?: number) {
  for (const k of campaignCache.keys()) if (dealId == null || k.endsWith(':' + dealId)) campaignCache.delete(k);
}

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export function loadCampaignData(workspaceId: number, dealId: number): Promise<Result<CampaignData>> {
  const key = `${workspaceId}:${dealId}`;
  const hit = campaignCache.get(key);
  if (hit) return hit.p;
  const p = readCampaignData(workspaceId, dealId).finally(() => { if (campaignCache.get(key)?.p === p) campaignCache.delete(key); });
  campaignCache.set(key, { at: Date.now(), p });
  return p;
}

/** Refresh this deal's scores without re-reading workspace-wide histories. */
export async function refreshCampaignMatches(workspaceId: number, data: CampaignData): Promise<CampaignData> {
  if (!supabase) return data;
  const sb = supabase;
  const dealId = data.deal.id;
  const mine = data.matches.filter((m) => m.deal_id === dealId);
  const newest = mine.reduce((max, m) => Math.max(max, Date.parse(m.updated_at)), 0);
  if (mine.length && newest >= Date.parse(data.deal.updatedAt) && newest >= Date.now() - 86_400_000) return data;
  const { matchDeal } = await import('./crm-write');
  const result = await matchDeal(dealId);
  if (!result.ok) return data;
  try {
    const matches = await all<MatchLite>(() => sb.from('deal_buyer_matches')
      .select('deal_id, buyer_id, score, reasons, status, sent_at, replied_at, updated_at')
      .eq('workspace_id', workspaceId).eq('deal_id', dealId).order('id'));
    return { ...data, matches: [...data.matches.filter((m) => m.deal_id !== dealId), ...matches] };
  } catch {
    return data;
  }
}

async function readCampaignData(workspaceId: number, dealId: number): Promise<Result<CampaignData>> {
  if (!supabase) return NO_DB;
  const sb = supabase;
  try {
    const { data: d, error } = await sb.from('deals').select('id, seller_id, property_id, marketed_price, offer_amount, updated_at').eq('id', dealId).eq('workspace_id', workspaceId).maybeSingle();
    if (error || !d) return { ok: false, message: error?.message ?? 'Deal not found.' };
    const [propR, buyers, matches, offers, closedRaw, runsR, inbound, photosR, templatesR, gmailR, agentsR] = await Promise.all([
      d.property_id ? sb.from('properties').select('line1, city, state, zip, lat, lng, sqft, beds, baths, property_type').eq('id', d.property_id).maybeSingle() : Promise.resolve({ data: null }),
      all<Any>(() => sb.from('buyers').select('id, name, company, phone, email, status, vip, vetted_at, blacklisted_at, preferred_channel, wants_follow_ups, tags, markets, criteria, buyer_type, notes, source, last_activity_at').eq('workspace_id', workspaceId).isDistinct('source', BULK_BUYER_SOURCE).order('id')),
      all<MatchLite>(() => sb.from('deal_buyer_matches').select('deal_id, buyer_id, score, reasons, status, sent_at, replied_at, updated_at').eq('workspace_id', workspaceId).order('id')),
      all<Any>(() => sb.from('offers').select('buyer_id, deal_id, amount, sent_at').eq('workspace_id', workspaceId).eq('direction', 'inbound').not('buyer_id', 'is', null).order('id')),
      all<Any>(() => sb.from('deals').select('buyer_id, closed_on, stage, property_id').eq('workspace_id', workspaceId).not('buyer_id', 'is', null).order('id')),
      sb.from('discover_runs').select('deal_id, candidates').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(20),
      all<Any>(() => sb.from('communications').select('buyer_id, occurred_at').eq('workspace_id', workspaceId).eq('direction', 'inbound').not('buyer_id', 'is', null).order('id')),
      sb.from('deal_files').select('id, name, url, source').eq('deal_id', dealId).eq('kind', 'photo').not('url', 'is', null).order('id'),
      sb.from('message_templates').select('id, name, channel, category, subject, body_text, body_html').eq('workspace_id', workspaceId).is('archived_at', null).in('audience', ['buyer', 'general']).order('name'),
      sb.from('google_accounts').select('id, email, user_id, status, gmail_send').eq('workspace_id', workspaceId),
      // Buyers an AI agent is working: one thing reaches a buyer at a time (migration 185).
      all<Any>(() => sb.from('ai_agent_enrollments' as never).select('record_id').eq('workspace_id', workspaceId).eq('record_kind', 'buyer').in('status', ['active', 'paused']).order('id')),
    ]);
    const onAgent = new Set((agentsR as Any[]).map((x) => Number(x.record_id)));
    const closedDeals = (closedRaw as Any[]).filter((x) => x.closed_on || x.stage === 'Closed');
    const propIds = Array.from(new Set(closedDeals.map((x) => x.property_id).filter(Boolean)));
    const props = propIds.length ? ((await sb.from('properties').select('id, line1, city, zip, lat, lng, sqft').in('id', propIds)).data ?? []) : [];
    const pById = new Map((props as Any[]).map((p) => [p.id, p]));
    const p = (propR as { data: Any | null }).data;
    return {
      ok: true,
      data: {
        deal: {
          id: d.id, sellerId: d.seller_id, updatedAt: d.updated_at,
          price: blastPrice(d.marketed_price, d.offer_amount),
          contract: moneyOrNull(d.offer_amount), marketedPrice: moneyOrNull(d.marketed_price),
          address: p?.line1 ?? '', city: p?.city ?? null, state: p?.state ?? null, zip: p?.zip ?? null, lat: p?.lat ?? null, lng: p?.lng ?? null,
          sqft: p?.sqft ?? null, beds: p?.beds ?? null, baths: p?.baths ?? null, propertyType: p?.property_type ?? null,
        },
        buyers: (buyers as Any[]).map((b) => ({ ...toCampaignBuyer(b), onAgent: onAgent.has(Number(b.id)) })),
        matches: matches as MatchLite[],
        offers: offers as CampaignData['offers'],
        closed: closedDeals.map((x) => { const pp = pById.get(x.property_id) as Any | undefined; return { buyer_id: x.buyer_id, closed_on: x.closed_on, line1: pp?.line1 ?? null, city: pp?.city ?? null, zip: pp?.zip ?? null, lat: pp?.lat ?? null, lng: pp?.lng ?? null, sqft: pp?.sqft ?? null }; }),
        runs: ((runsR as { data: Any[] | null }).data ?? []) as GeniusRunRow[],
        inbound: inbound as CampaignData['inbound'],
        photos: (((photosR as { data: Any[] | null }).data ?? []) as Any[])
          .filter((x) => /^https:\/\//.test(x.url) && !/\/storage\/v1\/object\/(?:sign|authenticated)\//i.test(x.url))
          .sort((a, b) => Number(b.source === 'compr') - Number(a.source === 'compr'))
          .map((x) => ({ id: x.id, name: x.name, url: x.url })),
        templates: ((templatesR as { data: Any[] | null }).data ?? []) as CampaignData['templates'],
        gmail: (((gmailR as { data: Any[] | null }).data ?? []) as Any[]).filter((a) => a.status === 'active' && a.gmail_send).map((a) => ({ id: a.id, email: a.email, user_id: a.user_id })),
      },
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** A buyers row (or a search_free_agent_buyers row) as the builder reads it. */
function toCampaignBuyer(b: Any): CampaignBuyer {
  const c = (b.criteria ?? {}) as Any;
  const prefs = Array.isArray(c.location_prefs) ? (c.location_prefs as Any[]).filter((x) => !x.restricted) : [];
  return {
    id: b.id, name: b.name, company: b.company, phone: b.phone, email: b.email, status: b.status ?? 'Active',
    vip: !!b.vip, vetted: !!b.vetted_at, blacklisted: !!b.blacklisted_at, preferredChannel: b.preferred_channel ?? 'email_and_sms',
    wantsFollowUps: b.wants_follow_ups !== false, tags: b.tags ?? [], markets: b.markets ?? [],
    strategies: Array.isArray(c.strategies) ? c.strategies : [], priceMin: c.price?.min ?? null, priceMax: c.price?.max ?? null,
    cities: [...prefs.filter((x) => x.type === 'city').map((x) => String(x.name)), ...(c.locations?.cities ?? [])],
    zips: [...prefs.filter((x) => x.type === 'zip').map((x) => String(x.name)), ...(c.locations?.zips ?? [])],
    buyerType: b.buyer_type, criteria: c, notes: b.notes, source: b.source, lastActivityAt: b.last_activity_at,
  };
}

// ---- realtors as a segment of a push -----------------------------------------------
// ---- buyer prospects as a segment of a push ------------------------------------------
/** The area-code buy-box list (a state from the phone's area code) and Buyers › Buyer Prospects. */
export const isProspectBuyer = (b: Pick<CampaignBuyer, 'tags' | 'buyerType' | 'status' | 'source'>) =>
  !isRealtor(b) && (b.tags.some((t) => t.trim().toLowerCase() === 'area-code-buybox') || isBuyerProspect(b.tags, b.status, b.source));

/**
 * Buys where the deal is: its state among their markets, or its city or zip.
 * A state is all most prospects say, so they score under the match cutoff
 * and join a push as their own segment instead.
 */
export function prospectInMarket(b: Pick<CampaignBuyer, 'markets' | 'cities' | 'zips'>, deal: Pick<DealFacts, 'city' | 'zip'> & { state?: string | null }): boolean {
  const st = (deal.state ?? '').trim().toUpperCase();
  if (st && b.markets.some((m) => m.trim().toUpperCase() === st)) return true;
  const city = (deal.city ?? '').trim().toLowerCase();
  const zip = (deal.zip ?? '').trim();
  if (city && [...b.markets, ...b.cities].some((m) => m.toLowerCase().includes(city))) return true;
  return !!zip && b.zips.some((z) => z.trim() === zip);
}

/** How many free-agent realtors one push reads at most. Pages of 100 through search_free_agent_buyers (migration 96). */
export const REALTOR_CAP = 500;

/**
 * Realtors who work this deal's market: the workspace's own Realtors list
 * (already in `data.buyers`) plus the free-agent corpus, which the shell never
 * loads, searched by the deal's city and state. The corpus is capped at REALTOR_CAP.
 */
export async function loadMarketRealtors(
  workspaceId: number, data: CampaignData,
): Promise<Result<{ realtors: CampaignBuyer[]; corpusTotal: number; capped: boolean }>> {
  const own = data.buyers.filter((b) => isRealtor(b) && realtorInMarket(b, data.deal));
  const city = (data.deal.city ?? '').trim();
  const state = (data.deal.state ?? '').trim().toUpperCase();
  if (!supabase || !city || !state) return { ok: true, data: { realtors: own, corpusTotal: 0, capped: false } };
  const seen = new Set(own.map((b) => b.id));
  const found: CampaignBuyer[] = [];
  let total = 0;
  for (let offset = 0; offset < REALTOR_CAP; offset += 100) {
    const { data: page, error } = await supabase.rpc('search_free_agent_buyers_geo', { p_workspace_id: workspaceId, p_q: '', p_city: city, p_state: state, p_limit: 100, p_offset: offset });
    if (error) {
      if (!offset) return { ok: false, message: `Could not search the realtor list: ${error.message}` };
      break;
    }
    const payload = (page && typeof page === 'object' && !Array.isArray(page) ? page : {}) as { total?: number; rows?: unknown };
    const rows = Array.isArray(payload.rows) ? (payload.rows as Any[]) : [];
    total = Number(payload.total ?? 0);
    for (const r of rows) {
      const b = toCampaignBuyer({ ...r, buyer_type: r.buyer_type ?? 'realtors' });
      if (!seen.has(b.id) && realtorInMarket(b, data.deal)) { seen.add(b.id); found.push(b); }
    }
    if (rows.length < 100) break;
  }
  return { ok: true, data: { realtors: [...own, ...found], corpusTotal: total, capped: total > REALTOR_CAP } };
}

/**
 * Buyers handed to the builder (Buyers › Build campaign) that its pool does not
 * hold: realtors lassoed on the map come from the free-agent corpus, which the
 * pool leaves out. Read by id, 200 to a request, at most 5,000.
 */
export async function loadCampaignBuyersByIds(workspaceId: number, ids: number[]): Promise<CampaignBuyer[]> {
  if (!supabase || !ids.length) return [];
  const sb = supabase;
  const want = Array.from(new Set(ids)).slice(0, 5000);
  const chunks: number[][] = [];
  for (let i = 0; i < want.length; i += 200) chunks.push(want.slice(i, i + 200));
  const pages = await Promise.all(chunks.map((c) => sb.from('buyers')
    .select('id, name, company, phone, email, status, vip, vetted_at, blacklisted_at, preferred_channel, wants_follow_ups, tags, markets, criteria, buyer_type, notes, source, last_activity_at')
    .eq('workspace_id', workspaceId).in('id', c)));
  return pages.flatMap((r) => (r.data ?? []) as Any[]).map((r) => toCampaignBuyer(r.source === BULK_BUYER_SOURCE ? { ...r, buyer_type: r.buyer_type ?? 'realtors' } : r));
}

/** A buyer's stats, purchases and facts for this deal, from the loaded rows. */
/** Matches, offers and closings by buyer, built once per load: profileOf ran three full scans per buyer. */
type ByBuyer = { matches: Map<number, MatchLite[]>; offered: Map<number, Set<number>>; closed: Map<number, number> };
const byBuyerCache = new WeakMap<CampaignData, ByBuyer>();
function byBuyer(data: CampaignData): ByBuyer {
  const hit = byBuyerCache.get(data);
  if (hit) return hit;
  const idx: ByBuyer = { matches: new Map(), offered: new Map(), closed: new Map() };
  for (const m of data.matches) { const l = idx.matches.get(m.buyer_id); if (l) l.push(m); else idx.matches.set(m.buyer_id, [m]); }
  for (const o of data.offers) if (o.deal_id != null) { const s = idx.offered.get(o.buyer_id) ?? new Set<number>(); s.add(o.deal_id); idx.offered.set(o.buyer_id, s); }
  for (const c of data.closed) idx.closed.set(c.buyer_id, (idx.closed.get(c.buyer_id) ?? 0) + 1);
  byBuyerCache.set(data, idx);
  return idx;
}

export function profileOf(b: CampaignBuyer, data: CampaignData, now = new Date()): { stats: BuyerStats; purchases: PurchaseSource[]; facts: BuyerFacts; lastSentThisDeal: string | null; match: MatchLite | null } {
  const idx = byBuyer(data);
  const mine = idx.matches.get(b.id) ?? [];
  const sent = mine.filter((m) => m.sent_at);
  const offeredDeals = idx.offered.get(b.id) ?? new Set<number>();
  const purchases = purchasesFor({ id: b.id, name: b.name, company: b.company, notes: b.notes, source: b.source }, data.closed, data.runs, data.deal.id);
  const match = mine.find((m) => m.deal_id === data.deal.id) ?? null;
  return {
    stats: {
      dealsSent: sent.length, dealsReplied: sent.filter((m) => m.replied_at).length, dealsOffered: offeredDeals.size,
      closed: idx.closed.get(b.id) ?? 0, purchases: purchases.length,
      vip: b.vip, vetted: b.vetted, score: match?.score ?? null,
    },
    purchases,
    facts: buyerFacts({ name: b.name, strategies: b.strategies, buyerType: b.buyerType }, purchases, data.deal, now),
    lastSentThisDeal: match?.sent_at ?? null,
    match,
  };
}

// ---- AI ------------------------------------------------------------------------------
export type AiOptions = { tone: string; emoji: 'never' | 'sometimes' | 'frequently'; instructions: string; avoid: string[] };
export type AiResult = { buyer_id: number; text: string | null; reason?: string };

async function invokeError(error: { message: string }): Promise<string> {
  try {
    const ctx = (error as { context?: Response }).context;
    if (ctx) return ((await ctx.json()) as { error?: string }).error ?? error.message;
  } catch { /* keep the transport message */ }
  return error.message;
}

/** Personalized texts, 20 buyers per call. `onProgress` gets the running count. */
export async function writeWithAi(
  workspaceId: number, dealId: number, buyerIds: number[], kind: 'intro' | 'followup', options: AiOptions,
  templates: Record<number, string> = {}, onProgress?: (done: number) => void,
): Promise<Result<AiResult[]>> {
  if (!supabase) return NO_DB;
  const out: AiResult[] = [];
  for (let i = 0; i < buyerIds.length; i += 20) {
    const ids = buyerIds.slice(i, i + 20);
    const { data, error } = await supabase.functions.invoke('dispo-intro', {
      body: { workspace_id: workspaceId, deal_id: dealId, buyer_ids: ids, kind, options, templates: Object.fromEntries(ids.filter((id) => templates[id]).map((id) => [id, templates[id]])) },
    });
    if (error) return out.length ? { ok: true, data: out.concat(ids.map((id) => ({ buyer_id: id, text: null, reason: 'AI unavailable' }))) } : { ok: false, message: await invokeError(error) };
    out.push(...(((data as { results?: AiResult[] })?.results) ?? []));
    onProgress?.(out.length);
  }
  return { ok: true, data: out };
}

// ---- launch -------------------------------------------------------------------------
/** Maximum accepted by dispo_campaign_launch. */
export const CAMPAIGN_RECIPIENT_LIMIT = 2000;

export type PlannedMessage = {
  /** rvm and ai_call: migration 192, sent by the tick as a voicemail drop and an AI agent call. */
  channel: 'sms' | 'email' | 'rvm' | 'ai_call'; kind: 'intro' | 'brief' | 'followup'; seq: number;
  subject: string | null; body: string; body_html: string | null; media_urls: string[]; send_at: string; only_if_no_reply: boolean;
};
export type PlannedRecipient = { buyer_id: number; level: number; probability: number | null; messages: PlannedMessage[] };

export async function launchCampaign(
  workspaceId: number, dealId: number, settings: Json,
  delivery: { from_phone_number_id: string | null; from_phone: string | null; email_account_id: number | null; from_name: string | null; timezone: string; starts_at: string; email_provider?: 'resend' | 'gmail'; email_sender_id?: number | null },
  recipients: PlannedRecipient[],
): Promise<Result<number>> {
  forgetCampaignData(dealId);
  if (!supabase) return NO_DB;
  const { data, error } = await supabase.rpc('dispo_campaign_launch', {
    p_workspace_id: workspaceId, p_deal_id: dealId, p_settings: settings, p_delivery: delivery as unknown as Json, p_recipients: recipients as unknown as Json,
  });
  if (error) return { ok: false, message: error.message };
  const id = Number(data);
  // Sequence unifier PR C: mirror the blast into the canonical model. Delivery
  // stays here on dispo-campaign-tick; the mirror plan is marked legacy so
  // plan-tick never enrolls or sends it (no double-send). Best effort.
  void mirrorDispoPlan(workspaceId, id, dealId, recipients.map((r) => r.buyer_id), recipients[0]?.messages.find((m) => m.channel === 'sms')?.body ?? '');
  return { ok: true, data: id };
}

// ---- results --------------------------------------------------------------------------
export type CampaignResults = { campaigns: DispoCampaignRow[]; recipients: DispoRecipientRow[]; messages: (Pick<DispoMessageRow, 'id' | 'campaign_id' | 'recipient_id' | 'buyer_id' | 'channel' | 'kind' | 'status' | 'send_at' | 'sent_at' | 'last_error' | 'body' | 'media_urls'> & { subject?: string | null; communication_id?: number | null; /** The address an email went out from (its communications row). */ from_email?: string | null; /** The line a text went out from: a blast rotates across the sender's lines. */ from_phone?: string | null })[]; offers: number };

export async function loadResults(workspaceId: number, dealId: number): Promise<Result<CampaignResults>> {
  if (!supabase) return NO_DB;
  const sb = supabase;
  try {
    const campaigns = await all<DispoCampaignRow>(() => sb.from('dispo_campaigns').select('*')
      .eq('workspace_id', workspaceId).eq('deal_id', dealId).order('created_at', { ascending: false }).order('id', { ascending: false }));
    if (!campaigns.length) return { ok: true, data: { campaigns: [], recipients: [], messages: [], offers: 0 } };
    const ids = campaigns.map((c) => c.id);
    type MessageWithSender = CampaignResults['messages'][number] & { sender: { from_email: string | null; from_phone: string | null } | null };
    const [recipients, rawMessages, dealOffers] = await Promise.all([
      all<DispoRecipientRow>(() => sb.from('dispo_campaign_recipients').select('*').in('campaign_id', ids).order('id')),
      all<MessageWithSender>(() => ({ range: (from, to) => sb.from('dispo_campaign_messages')
        .select('id, campaign_id, recipient_id, buyer_id, channel, kind, status, send_at, sent_at, last_error, subject, body, media_urls, communication_id, sender:communications!dispo_campaign_messages_communication_id_fkey(from_email, from_phone)')
        .in('campaign_id', ids).order('id').range(from, to).overrideTypes<MessageWithSender[], { merge: false }>() })),
      all<{ buyer_id: number | null }>(() => sb.from('offers').select('buyer_id').eq('deal_id', dealId)
        .eq('direction', 'inbound').not('buyer_id', 'is', null).order('id')),
    ]);
    const messages = rawMessages.map(({ sender, ...message }) => sender ? { ...message, ...sender } : message);
    const reached = new Set(recipients.map((r) => r.buyer_id));
    const count = dealOffers.filter((o) => o.buyer_id != null && reached.has(o.buyer_id)).length;
    return { ok: true, data: { campaigns: campaigns as DispoCampaignRow[], recipients, messages, offers: count } };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/**
 * Every blast message this deal already sent or delivered, from anyone on the
 * team, with the sender's first name ("you" for `me`) for the launch warning
 * (lib/blast-dupes.ts).
 */
export async function loadPriorSends(workspaceId: number, dealId: number, me: string | null): Promise<Result<PriorSend[]>> {
  if (!supabase) return NO_DB;
  const sb = supabase;
  try {
    const { data: cs, error } = await sb.from('dispo_campaigns').select('id, created_by').eq('workspace_id', workspaceId).eq('deal_id', dealId);
    if (error) throw new Error(error.message);
    if (!cs?.length) return { ok: true, data: [] };
    const sends = await all<{ buyer_id: number; campaign_id: number; sent_at: string | null }>(() => sb.from('dispo_campaign_messages').select('buyer_id, campaign_id, sent_at').in('campaign_id', cs.map((c) => c.id)).in('status', ['sent', 'delivered']).order('id'));
    const users = [...new Set(cs.map((c) => c.created_by).filter((u): u is string => !!u && u !== me))];
    const names = new Map<string, string>();
    if (users.length) {
      const { data } = await sb.from('workspace_members').select('user_id, profiles(full_name)').eq('workspace_id', workspaceId).in('user_id', users);
      for (const m of (data ?? []) as unknown as { user_id: string; profiles: { full_name: string | null } | null }[]) {
        const first = (m.profiles?.full_name ?? '').trim().split(/\s+/)[0];
        if (first) names.set(m.user_id, first);
      }
    }
    const byOf = new Map(cs.map((c) => [c.id, c.created_by && c.created_by === me ? 'you' : names.get(c.created_by ?? '') ?? null]));
    return { ok: true, data: sends.map((s) => ({ ...s, by: byOf.get(s.campaign_id) ?? null })) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

export type BlastBalance = {
  available: number;
  balance: number;
  currency: string;
  floor: number;
  rates: Rates;
};

/** The Telnyx balance and the rates a blast is priced at. The key stays on the server. */
export async function loadBlastBalance(workspaceId: number): Promise<Result<BlastBalance>> {
  if (!supabase) return NO_DB;
  const { data, error } = await supabase.functions.invoke('telnyx-billing', { body: { action: 'blast_balance', workspace_id: workspaceId } });
  if (error) return { ok: false, message: error.message };
  const d = (data ?? {}) as { error?: string; available?: number; balance?: number; currency?: string; floor?: number; rates?: Partial<Rates> };
  if (d.error || typeof d.available !== 'number') return { ok: false, message: d.error || 'Telnyx balance unread' };
  return {
    ok: true,
    data: {
      available: d.available,
      balance: typeof d.balance === 'number' ? d.balance : d.available,
      currency: d.currency || 'USD',
      floor: typeof d.floor === 'number' ? d.floor : 5,
      rates: { ...DEFAULT_RATES, ...d.rates },
    },
  };
}

export async function setCampaignStatus(id: number, status: DispoCampaignRow['status']): Promise<Result<null>> {
  if (!supabase) return NO_DB;
  // A stop says who and when, so a campaign that went quiet can be traced.
  const by = status === 'cancelled' ? (await supabase.auth.getSession()).data.session?.user.id ?? null : null;
  const { error } = await supabase.from('dispo_campaigns').update(status === 'cancelled' ? { status, stopped_at: new Date().toISOString(), stopped_by: by } : { status }).eq('id', id);
  if (!error && status === 'cancelled') await supabase.from('dispo_campaign_messages').update({ status: 'cancelled', last_error: 'campaign cancelled' }).eq('campaign_id', id).eq('status', 'queued');
  // Keep the canonical mirror plan (PR C) in step; running → active, else off.
  if (!error) void setDispoPlanActive(id, status === 'running');
  return error ? { ok: false, message: error.message } : { ok: true, data: null };
}

// ---- lines and the workspace's blasts ---------------------------------------------------

/**
 * The lines a blast with no number picked texts from: every Talkr line
 * assigned to the sender, one line per buyer (dispo-campaign-tick through
 * plan-tick/lines.ts loadLines). Every one is the sender's, so replies land
 * in the sender's own Inbox.
 */
export const rotationLines = (me: Pick<MeDto, 'id' | 'org_numbers'>) => me.org_numbers.filter((n) => n.assigned_user_id === me.id);

/** Texts sent per line, busiest first. */
export function lineCounts(messages: Pick<CampaignResults['messages'][number], 'channel' | 'sent_at' | 'from_phone'>[]): { phone: string; sent: number }[] {
  const by = new Map<string, number>();
  for (const m of messages) if (m.channel === 'sms' && m.sent_at && m.from_phone) by.set(m.from_phone, (by.get(m.from_phone) ?? 0) + 1);
  return [...by].map(([phone, sent]) => ({ phone, sent })).sort((a, b) => b.sent - a.sent);
}

export type Blast = {
  id: number; deal_id: number; status: DispoCampaignRow['status']; created_at: string; created_by: string | null;
  /** The deal's street, or "Deal 5367" when it has no property. */
  address: string;
  /** The deal's stage (deals.stage), null when unread. */
  stage: string | null;
  recipients: number; replied: number; sent: number; queued: number; total: number;
};

/**
 * The workspace's deal blasts, newest first: the Campaigns screen (with
 * progress) and the Inbox's deal filter (without, which only needs addresses).
 */
export async function loadBlasts(workspaceId: number, limit = 40, progress = true): Promise<Result<Blast[]>> {
  if (!supabase) return NO_DB;
  const sb = supabase;
  try {
    const { data: cs, error } = await sb.from('dispo_campaigns').select('id, deal_id, status, created_at, created_by').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(limit);
    if (error) return { ok: false, message: error.message };
    const camps = (cs ?? []) as Pick<DispoCampaignRow, 'id' | 'deal_id' | 'status' | 'created_at' | 'created_by'>[];
    if (!camps.length) return { ok: true, data: [] };
    const ids = camps.map((c) => c.id);
    const dealIds = [...new Set(camps.map((c) => c.deal_id))];
    const [{ data: deals }, recipients, messages] = await Promise.all([
      sb.from('deals').select('id, property_id, stage').in('id', dealIds),
      progress ? all<{ campaign_id: number; replied_at: string | null }>(() => sb.from('dispo_campaign_recipients').select('campaign_id, replied_at').in('campaign_id', ids).order('id')) : [],
      progress ? all<{ campaign_id: number; status: string; sent_at: string | null }>(() => sb.from('dispo_campaign_messages').select('campaign_id, status, sent_at').in('campaign_id', ids).order('id')) : [],
    ]);
    const propIds = [...new Set(((deals ?? []) as { property_id: number | null }[]).map((d) => d.property_id).filter((x): x is number => x != null))];
    const { data: props } = propIds.length ? await sb.from('properties').select('id, line1, city').in('id', propIds) : { data: [] };
    const street = new Map(((props ?? []) as { id: number; line1: string | null; city: string | null }[]).map((p) => [p.id, [p.line1, p.city].filter(Boolean).join(', ')]));
    const addrOf = new Map(((deals ?? []) as { id: number; property_id: number | null }[]).map((d) => [d.id, (d.property_id != null && street.get(d.property_id)) || `Deal ${d.id}`]));
    const stageOf = new Map(((deals ?? []) as { id: number; stage: string | null }[]).map((d) => [d.id, d.stage]));
    return {
      ok: true,
      data: camps.map((c) => {
        const rs = recipients.filter((r) => r.campaign_id === c.id);
        const ms = messages.filter((m) => m.campaign_id === c.id);
        return {
          ...c, address: addrOf.get(c.deal_id) ?? `Deal ${c.deal_id}`, stage: stageOf.get(c.deal_id) ?? null,
          recipients: rs.length, replied: rs.filter((r) => r.replied_at).length,
          sent: ms.filter((m) => m.sent_at).length, queued: ms.filter((m) => m.status === 'queued').length, total: ms.length,
        };
      }),
    };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** A deal stage after which its blasts' inbox is put away: a buyer is signed, or the deal is over. */
export const BLAST_DONE_STAGES: readonly string[] = ['Buyer Under Contract', 'In Escrow', 'Closed', 'Terminated'];

/** One buyer a deal's blasts texted, with the last text either way. */
export type BlastThread = {
  convId: string; phone: string; buyerId: number; name: string;
  /** The last text, theirs or ours. */
  at: string; body: string; theyLast: boolean;
  lastTheirsAt: string; lastTheirsText: string;
};

/**
 * One deal's inbox: every buyer its blasts texted, newest activity first,
 * read from CLOZR's own rows (recipients, then their texts since the first
 * blast). Talkr's thread list stops at the newest 60, so after a 400-text
 * blast a buyer who wrote back an hour ago was no longer on it (2026-10-23).
 */
export async function loadBlastThreads(dealId: number): Promise<Result<BlastThread[]>> {
  if (!supabase) return NO_DB;
  const sb = supabase;
  try {
    const { data: cs, error } = await sb.from('dispo_campaigns').select('id, created_at').eq('deal_id', dealId);
    if (error) return { ok: false, message: error.message };
    const camps = (cs ?? []) as { id: number; created_at: string }[];
    if (!camps.length) return { ok: true, data: [] };
    const rs = await all<{ buyer_id: number; phone: string | null; talkr_conversation_id: string | null }>(
      () => sb.from('dispo_campaign_recipients').select('buyer_id, phone, talkr_conversation_id').in('campaign_id', camps.map((c) => c.id)).not('talkr_conversation_id', 'is', null).order('id'));
    const since = camps.map((c) => c.created_at).sort()[0];
    const ids = [...new Set(rs.map((r) => r.buyer_id))];
    const texts: { buyer_id: number | null; direction: string | null; occurred_at: string; body: string | null }[] = [];
    const names = new Map<number, string>();
    // ponytail: 200 buyers per read keeps the URL short; one RPC if a blast ever reaches thousands.
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const [t, b] = await Promise.all([
        all<(typeof texts)[number]>(() => sb.from('communications').select('buyer_id, direction, occurred_at, body')
          .in('buyer_id', chunk).eq('channel', 'sms').gte('occurred_at', since).order('occurred_at', { ascending: false }).order('id')),
        all<{ id: number; name: string | null; company: string | null }>(() => sb.from('buyers').select('id, name, company').in('id', chunk).order('id')),
      ]);
      texts.push(...t);
      for (const x of b) names.set(x.id, x.name?.trim() || x.company?.trim() || '');
    }
    const byBuyer = new Map<number, typeof texts>();
    for (const t of texts) { if (t.buyer_id == null) continue; const l = byBuyer.get(t.buyer_id) ?? []; l.push(t); byBuyer.set(t.buyer_id, l); }
    const byPhone = new Map<string, BlastThread>();
    for (const r of rs) {
      const mine = byBuyer.get(r.buyer_id) ?? [];
      const last = mine[0];
      if (!last || !r.phone) continue;
      const theirs = mine.find((t) => t.direction === 'inbound');
      const row: BlastThread = {
        convId: r.talkr_conversation_id as string, phone: r.phone, buyerId: r.buyer_id,
        name: names.get(r.buyer_id) || r.phone,
        at: last.occurred_at, body: last.body ?? '', theyLast: last.direction === 'inbound',
        lastTheirsAt: theirs?.occurred_at ?? '', lastTheirsText: theirs?.body ?? '',
      };
      // One row per number: the same buyer on two of the deal's blasts is one thread.
      const k = phoneTail(r.phone);
      const had = byPhone.get(k);
      if (!had || Date.parse(row.at) > Date.parse(had.at)) byPhone.set(k, row);
    }
    return { ok: true, data: [...byPhone.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) };
  } catch (e) {
    return { ok: false, message: (e as Error).message };
  }
}

/** A rep's read of a buyer on this deal: interested / not interested (the match status the automations read). */
export async function markInterest(dealId: number, buyerId: number, recipientId: number | null, interested: boolean): Promise<Result<null>> {
  if (!supabase) return NO_DB;
  const { error } = await supabase.from('deal_buyer_matches').update({ status: interested ? 'interested' : 'not_interested' }).eq('deal_id', dealId).eq('buyer_id', buyerId);
  if (error) return { ok: false, message: error.message };
  if (recipientId) {
    await supabase.from('dispo_campaign_recipients').update({ status: interested ? 'interested' : 'not_interested' }).eq('id', recipientId);
    await supabase.from('dispo_campaign_messages').update({ status: 'cancelled', last_error: interested ? 'marked interested' : 'marked not interested' }).eq('recipient_id', recipientId).eq('kind', 'followup').eq('status', 'queued');
  }
  return { ok: true, data: null };
}

/**
 * The fallback when server texting is not configured: send this campaign's
 * due texts from this browser, as the signed-in rep. Same claim (queued →
 * sending) as the server, so the two can never double-send.
 */
export async function sendDueTexts(workspaceId: number, campaign: DispoCampaignRow): Promise<Result<{ sent: number; failed: string[] }>> {
  if (!supabase) return NO_DB;
  const sb = supabase;
  if (campaign.status !== 'running') return { ok: false, message: 'Resume the campaign before sending texts.' };
  const { data: due, error: dueError } = await sb.from('dispo_campaign_messages').select('id, recipient_id, buyer_id, body, media_urls, only_if_no_reply')
    .eq('campaign_id', campaign.id).eq('channel', 'sms').eq('status', 'queued').lte('send_at', new Date().toISOString()).order('send_at').limit(200);
  if (dueError) return { ok: false, message: dueError.message };
  if (!due?.length) return { ok: true, data: { sent: 0, failed: [] } };
  const buyerIds = [...new Set(due.flatMap((m) => m.buyer_id == null ? [] : [m.buyer_id]))];
  const [buyers, deal] = await Promise.all([
    buyerIds.length ? sb.from('buyers').select('id, tags, buyer_type, source, markets, criteria').in('id', buyerIds) : { data: [], error: null },
    sb.from('deals').select('property_id').eq('id', campaign.deal_id).maybeSingle(),
  ]);
  if (buyers.error || deal.error) return { ok: false, message: 'Could not verify the campaign market.' };
  const location = deal.data?.property_id
    ? await sb.from('properties').select('city, state, zip').eq('id', deal.data.property_id).maybeSingle()
    : { data: null, error: null };
  if (location.error) return { ok: false, message: 'Could not verify the campaign market.' };
  const profiles = new Map((buyers.data ?? []).map((buyer) => [buyer.id, { ...buyer, buyerType: buyer.buyer_type } as RealtorBuyer]));
  let sent = 0; const failed: string[] = [];
  for (const m of due ?? []) {
    const current = await sb.from('dispo_campaigns').select('status').eq('id', campaign.id).maybeSingle();
    if (current.error) return { ok: false, message: current.error.message };
    if (current.data?.status !== 'running') break;
    const { data: r } = await sb.from('dispo_campaign_recipients').select('id, phone, status, replied_at, offered_at').eq('id', m.recipient_id).maybeSingle();
    const claim = await sb.from('dispo_campaign_messages').update({ status: 'sending' }).eq('id', m.id).eq('status', 'queued').select('id');
    if (!claim.data?.length) continue;
    if (!r || ['opted_out', 'stopped'].includes(r.status) || (m.only_if_no_reply && (r.replied_at || r.offered_at || r.status !== 'active'))) {
      await sb.from('dispo_campaign_messages').update({ status: 'skipped', last_error: 'buyer replied, offered or opted out' }).eq('id', m.id);
      continue;
    }
    const gate = await loadBlocked(sb as unknown as BlacklistDb, { buyerIds: [m.buyer_id] });
    if (!gate.ok) { await sb.from('dispo_campaign_messages').update({ status: 'queued', last_error: gate.message }).eq('id', m.id); failed.push(gate.message); continue; }
    if (m.buyer_id != null && gate.blocked.buyers.has(m.buyer_id)) { await sb.from('dispo_campaign_messages').update({ status: 'skipped', last_error: BLACKLIST_MESSAGE }).eq('id', m.id); continue; }
    const profile = m.buyer_id == null ? null : profiles.get(m.buyer_id);
    const marketBlock = profile ? realtorMarketBlock(profile, location.data ?? {}) : null;
    if (marketBlock) { await sb.from('dispo_campaign_messages').update({ status: 'skipped', last_error: marketBlock }).eq('id', m.id); continue; }
    const to = toE164(r.phone);
    if (!to) { await sb.from('dispo_campaign_messages').update({ status: 'failed', last_error: 'no textable number' }).eq('id', m.id); continue; }
    // The carrier check (lib/carrier-safe): reworded, or skipped with the reason when a carrier would block it.
    const carrier = carrierCheck(m.body);
    if (carrier.blocked) { await sb.from('dispo_campaign_messages').update({ status: 'skipped', last_error: `carrier would block it: ${carrierReport(carrier)}` }).eq('id', m.id); continue; }
    try {
      const res = await talkr.sendMessage({ to_number: to, body: carrier.text, ...(m.media_urls?.length ? { media_urls: m.media_urls } : {}), ...(campaign.from_phone_number_id ? { from_phone_number_id: campaign.from_phone_number_id } : {}) });
      const { data: comm } = await sb.from('communications').upsert({
        workspace_id: workspaceId, buyer_id: m.buyer_id, channel: 'sms', direction: 'outbound', occurred_at: new Date().toISOString(),
        to_phone: to, body: carrier.text, status: res.message.status || 'queued', source: 'talkr', source_id: 'msg:' + res.message.id,
      }, { onConflict: 'workspace_id,source,source_id' }).select('id').maybeSingle();
      await sb.rpc('dispo_message_sent', { p_message_id: m.id, p_provider_id: res.message.id, p_communication_id: comm?.id ?? null, p_status: 'sent', p_conversation_id: res.conversation_id });
      sent++;
    } catch (err) {
      const code = err instanceof TalkrError ? err.code : '';
      const back = code === 'quiet_hours' || code === 'unreachable';
      await sb.from('dispo_campaign_messages').update({ status: back ? 'queued' : code === 'suppressed' ? 'skipped' : 'failed', last_error: (err as Error).message }).eq('id', m.id);
      failed.push((err as Error).message);
      if (back) break;
    }
  }
  return { ok: true, data: { sent, failed } };
}

// ---- buyer automations ------------------------------------------------------------------
export type RuleKey = BuyerAutomationRuleRow['rule'];
export const RULES: { rule: RuleKey; label: (n: number, pct: number) => string; n: number; pct?: number; tag: string; unit: string }[] = [
  { rule: 'no_response', label: (n) => `Not responded to the last ${n} deals sent`, n: 3, tag: 'unresponsive', unit: 'deals' },
  { rule: 'not_interested', label: (n) => `Not interested in the last ${n} deals sent`, n: 3, tag: 'not-interested', unit: 'deals' },
  { rule: 'not_sent', label: (n) => `Not sent a deal in the last ${n} days`, n: 30, tag: 'not-sent-recently', unit: 'days' },
  { rule: 'active_again', label: (n) => `${n} days from being an active buyer again`, n: 7, tag: 'active-again-soon', unit: 'days' },
  { rule: 'no_status', label: (n) => `Responding but no buyer status for the last ${n} deals`, n: 3, tag: 'needs-status', unit: 'deals' },
  { rule: 'lowball', label: (n, pct) => `Offered ≤ ${pct}% of asking on ${n} offers in a row`, n: 3, pct: 80, tag: 'lowballer', unit: 'offers' },
];

export async function loadRules(workspaceId: number): Promise<Result<BuyerAutomationRuleRow[]>> {
  if (!supabase) return NO_DB;
  const { data, error } = await supabase.from('buyer_automation_rules').select('*').eq('workspace_id', workspaceId);
  return error ? { ok: false, message: error.message } : { ok: true, data: (data ?? []) as BuyerAutomationRuleRow[] };
}

export async function saveRule(workspaceId: number, r: Pick<BuyerAutomationRuleRow, 'rule' | 'enabled' | 'n' | 'pct' | 'tag' | 'remove_when_false'>): Promise<Result<null>> {
  if (!supabase) return NO_DB;
  const { error } = await supabase.from('buyer_automation_rules').upsert({ workspace_id: workspaceId, ...r }, { onConflict: 'workspace_id,rule' });
  return error ? { ok: false, message: error.message } : { ok: true, data: null };
}

export async function runRules(workspaceId: number): Promise<Result<number>> {
  if (!supabase) return NO_DB;
  const { data, error } = await supabase.rpc('buyer_automations_apply', { p_workspace_id: workspaceId });
  return error ? { ok: false, message: error.message } : { ok: true, data: Number(data ?? 0) };
}
