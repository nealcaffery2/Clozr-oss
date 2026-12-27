// What a Closed or Terminated deal tells Compr: the capture bodies for
// POST underwriting.example.com/api/calibration/capture (Compr's closed_deal_outcomes,
// which its ARV, rehab and offer calibration learns from). Pure, so the
// compr-underwrite function, the deal sheet and tools/compr-outcome.test.ts
// share one copy.

// A link pasted as markdown ([report](https://…/r/app-1787687900523)) or with a
// trailing bracket kept "](https:" in the id, and Compr 404'd it.
import { isComprPhotoUrl } from './compr-url.ts';

export const LEAD_IN_URL = /\/r\/([^/?#)\]\s"'<>]+)/;
const LEAD_IN_PHOTO = /[?&]lead_id=([^&#]+)/;

// COMPR's share link puts the address in front of the lead id
// (/r/3907-hall-dr-spring-hope-nc-27882-clozr-w11-d4257-2026-10-07) and its API
// only knows the id, so a slug sent as a lead id is a 404: no photos, no hero,
// a report frame that fails to load. The ids CLOZR sends, COMPR's own app runs
// and Podio's end the slug.
// A same-day re-run on another house adds -p<property id> (compr-underwrite).
const LEAD_AT_END = /-(clozr-w\d+-[ds]\d+-\d{4}-\d{2}-\d{2}(?:-p\d+)?|app-\d{10,}|podio-\d+-[a-z0-9]+)$/;

/** A COMPR lead id without the address slug its share link puts in front. */
export function comprLeadId(raw: string): string {
  return LEAD_AT_END.exec(raw)?.[1] ?? raw;
}

/** The COMPR lead id in a report link (/r/<lead id>), or null. */
export function comprLeadIdInUrl(link: string | null | undefined): string | null {
  const raw = LEAD_IN_URL.exec(link ?? '')?.[1];
  return raw ? comprLeadId(decodeURIComponent(raw)) : null;
}

/**
 * COMPR lead ids a deal points at: its report links (underwriting_url, then a
 * Podio submission's "Ai Compr Tool" link in compr_report_url), then the lead
 * behind the hero photo we saved.
 */
export function comprLeadIds(deal: { underwriting_url?: string | null; compr_report_url?: string | null; hero_image_url?: string | null }): string[] {
  const out: string[] = [];
  const add = (id: string | null | undefined) => { if (id && !out.includes(id)) out.push(id); };
  for (const link of [deal.underwriting_url, deal.compr_report_url]) {
    if (/thecompr\.(?:com|ai)/i.test(link ?? '')) add(comprLeadIdInUrl(link));
  }
  const photoLead = LEAD_IN_PHOTO.exec(deal.hero_image_url ?? '')?.[1];
  if (isComprPhotoUrl(deal.hero_image_url ?? '') && photoLead) add(comprLeadId(decodeURIComponent(photoLead)));
  return out;
}

export type OutcomeDeal = {
  stage: string; underwriting_url?: string | null; hero_image_url?: string | null;
  offer_amount: number | null; sold_price: number | null; assignment_fee: number | null;
  closed_on: string | null; close_date: string | null;
  terminated_on: string | null; termination_reason: string | null; stage_entered_at?: string | null;
};

/**
 * What CLOZR adds to every capture body so Compr can cross-reference it: the
 * deal it came from, the house it is (Compr flags a report on a different
 * house), the team's own numbers and the data flaws found on the deal (Compr
 * keeps a flagged deal out of its accuracy figures). Compr ignores the keys
 * until it reads them, so they are safe to send ahead of it.
 */
export type OutcomeFeedback = {
  source_system: 'clozr';
  source_deal_id: string;
  address?: string;
  zip?: string;
  team?: { arv?: number; rehab?: number; offer?: number };
  flags?: string[];
};

export type CaptureBody = (
  | { stage: 'purchase_close'; lead_id: string; actual_purchase_price: number; closing_date: string }
  | { stage: 'disposition_close'; lead_id: string; actual_disposition_price: number; disposition_date: string; buyer_type: 'other'; assignment_fee: number }
  | { stage: 'terminated'; lead_id: string; termination_date: string; termination_reason?: string; deal_stage_final: string }
) & Partial<OutcomeFeedback>;

/** Only a deal that ended goes to Compr. */
export const isOutcomeStage = (stage: string | null | undefined) => stage === 'Closed' || stage === 'Terminated';

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};
const day = (v: string | null | undefined) => (v ? v.slice(0, 10) : null);

/**
 * The capture bodies for a deal, addressed to its first Compr lead (the
 * caller may retry the others), or why it cannot be sent. Closed sends the
 * purchase (under contract price, closed on) and, once there is a sold
 * price, the disposition; Terminated sends the termination.
 *
 * `underwriteLeadIds` are the lead_ids CLOZR itself sent when it asked for
 * the underwrite (compr_underwrites: the deal's, else the seller's latest).
 * They go first, since Compr resolves exactly that id (or its external_id);
 * the ids read off the deal's report link and photo follow as fallbacks.
 */
export function outcomePayloads(deal: OutcomeDeal, underwriteLeadIds: string[] = [], feedback?: OutcomeFeedback): { ok: true; leadIds: string[]; payloads: CaptureBody[] } | { ok: false; reason: string } {
  const built = corePayloads(deal, underwriteLeadIds);
  if (!built.ok || !feedback) return built;
  return { ...built, payloads: built.payloads.map((p) => ({ ...p, ...feedback })) };
}

function corePayloads(deal: OutcomeDeal, underwriteLeadIds: string[]): { ok: true; leadIds: string[]; payloads: CaptureBody[] } | { ok: false; reason: string } {
  const leadIds: string[] = [];
  for (const id of [...underwriteLeadIds, ...comprLeadIds(deal)]) if (id && !leadIds.includes(id)) leadIds.push(id);
  if (!leadIds.length) return { ok: false, reason: 'This deal has no Compr underwrite, so Compr has nothing to match the outcome to.' };
  const lead_id = leadIds[0];

  if (deal.stage === 'Terminated') {
    const date = day(deal.terminated_on) ?? day(deal.stage_entered_at);
    if (!date) return { ok: false, reason: 'Set the Terminated on date first.' };
    const why = (deal.termination_reason ?? '').trim().slice(0, 2000);
    return { ok: true, leadIds, payloads: [{ stage: 'terminated', lead_id, termination_date: date, ...(why ? { termination_reason: why } : {}), deal_stage_final: 'Terminated' }] };
  }
  if (deal.stage !== 'Closed') return { ok: false, reason: 'Only a Closed or Terminated deal goes to Compr.' };

  const price = num(deal.offer_amount);
  if (price == null || price <= 0) return { ok: false, reason: 'Set the under contract price first.' };
  const date = day(deal.closed_on) ?? day(deal.close_date);
  if (!date) return { ok: false, reason: 'Set the Closed on date first.' };
  const payloads: CaptureBody[] = [{ stage: 'purchase_close', lead_id, actual_purchase_price: price, closing_date: date }];
  const sold = num(deal.sold_price);
  if (sold != null && sold > 0) {
    // Clozr does not type its buyers; Compr derives the exit from the money.
    payloads.push({ stage: 'disposition_close', lead_id, actual_disposition_price: sold, disposition_date: date, buyer_type: 'other', assignment_fee: num(deal.assignment_fee) ?? sold - price });
  }
  return { ok: true, leadIds, payloads };
}

// ── Pipeline: a deal at any stage ────────────────────────────────────────────
/** A deal's stage once the seller has signed. */
const SIGNED_STAGES = new Set(['Under Contract Seller', 'Ready To Market', 'Buyer Under Contract', 'In Escrow', 'Closed', 'Terminated']);

export type PipelineDeal = {
  stage: string | null; asking_price: number | string | null; offer_amount: number | string | null;
  contract_date: string | null; lead_source?: string | null; source?: string | null;
};

/**
 * What Compr learns pricing from on a deal that may never finish (Compr's
 * capture stage 'pipeline', its migration 242): the seller's ask, our offer,
 * and the contract when one was signed. deals.offer_amount is the offer until
 * the seller signs and the contract price after. Null when the deal has
 * neither an ask nor an offer: there is nothing to learn from it yet.
 */
export function pipelinePayload(d: PipelineDeal, feedback: OutcomeFeedback): Record<string, unknown> | null {
  const pos = (v: unknown) => { const n = num(v as number | string | null); return n != null && n > 0 ? n : null; };
  const ask = pos(d.asking_price);
  const offer = pos(d.offer_amount);
  if (ask == null && offer == null) return null;
  const signed = !!d.contract_date || SIGNED_STAGES.has(d.stage ?? '');
  const src = (d.lead_source ?? '').trim() || (d.source ?? '').trim();
  return {
    stage: 'pipeline',
    ...(ask != null ? { seller_ask: ask } : {}),
    ...(offer != null ? { offer_made: offer } : {}),
    ...(signed && offer != null ? { contract_price: offer } : {}),
    ...(day(d.contract_date) ? { contract_date: day(d.contract_date) } : {}),
    ...(d.stage ? { deal_stage_current: d.stage } : {}),
    ...(src ? { lead_source: src.slice(0, 200) } : {}),
    ...feedback,
  };
}

/** A capture body with the lead id left out: what decides whether a resend is needed. */
export function payloadKey(p: Record<string, unknown> | null | undefined): string {
  if (!p) return '';
  const { lead_id: _l, ...rest } = p;
  return JSON.stringify(Object.keys(rest).sort().map((k) => [k, rest[k]]));
}

// ── Team data flaws ──────────────────────────────────────────────────────────
// Compr can only learn from a deal whose numbers are right. These are the
// mistakes found in the closed book on 2026-10-09: the same house closed twice
// (Deal Tracker import beside Podio's, 11 pairs), a fee larger than the spread,
// a sold price under the purchase, close dates a month apart, a Closed deal
// with a terminated date. Each is a flag on the deal's capture body and a line in the
// weekly report, so the team fixes the record and Compr discounts it meanwhile.

export type FlawDeal = OutcomeDeal & {
  id: number;
  line1?: string | null; state?: string | null; zip?: string | null;
  /** The day of each Compr run this deal hangs on (leadIdDay). */
  underwritten_at?: string[];
  has_compr?: boolean;
};

export type Flaw = { deal_id: number; flag: string; detail: string };

/** Street number and first street word, so "132 132 Quiet Cove" and "132 Enchanted Cv." match. */
export function addressKey(line1: string | null | undefined): string | null {
  const words = (line1 ?? '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
  while (words.length > 1 && words[0] === words[1]) words.shift();
  const [num, ...rest] = words;
  if (!num || !/^\d+$/.test(num)) return null;
  const street = rest.find((w) => !/^(n|s|e|w|ne|nw|se|sw|north|south|east|west)$/.test(w)) ?? rest[0];
  return street ? `${num} ${street}` : null;
}

/**
 * The day a Compr run happened, read off its lead id: CLOZR's ids end in the
 * date, COMPR app ids are epoch milliseconds, Podio ids end in base-36
 * milliseconds. Null for anything else. The ledger's created_at cannot say
 * this: report links were backfilled into it weeks after their runs.
 */
export function leadIdDay(id: string | null | undefined): string | null {
  const s = id ?? '';
  const iso = /-(\d{4}-\d{2}-\d{2})(?:-p\d+)?$/.exec(s)?.[1];
  if (iso) return iso;
  const app = /^app-(\d{12,14})$/.exec(s)?.[1];
  const podio = /^podio-\d+-([a-z0-9]{6,9})$/.exec(s)?.[1];
  const ms = app ? Number(app) : podio ? parseInt(podio, 36) : NaN;
  if (!Number.isFinite(ms) || ms < Date.UTC(2024, 0, 1) || ms > Date.UTC(2100, 0, 1)) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86_400_000;
const money = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`;

/** Every flaw on these deals, by deal. `today` is YYYY-MM-DD. */
export function dealFlaws(deals: FlawDeal[], today: string): Flaw[] {
  const out: Flaw[] = [];
  const add = (deal_id: number, flag: string, detail: string) => out.push({ deal_id, flag, detail });

  const closedByHouse = new Map<string, FlawDeal[]>();
  for (const d of deals) {
    const key = d.stage === 'Closed' ? addressKey(d.line1) : null;
    if (key) closedByHouse.set(key, [...(closedByHouse.get(key) ?? []), d]);
  }

  for (const d of deals) {
    const buy = num(d.offer_amount);
    const sold = num(d.sold_price);
    const fee = num(d.assignment_fee);
    const closed = day(d.closed_on) ?? day(d.close_date);
    if (d.stage === 'Closed') {
      // A house bought again months later is a new deal; two closes weeks apart are one deal entered twice.
      const twins = (closedByHouse.get(addressKey(d.line1) ?? '') ?? []).filter((t) => {
        const other = day(t.closed_on) ?? day(t.close_date);
        return t.id !== d.id && (!closed || !other || daysApart(closed, other) <= 120);
      });
      if (twins.length) add(d.id, 'duplicate_deal', `Same house closed as deal ${twins.map((t) => t.id).join(', ')}.`);
      if (buy != null && sold != null && sold < buy) add(d.id, 'sold_below_purchase', `Sold ${money(sold)} is under the purchase ${money(buy)}.`);
      // A fee under the spread is the spread net of closing costs; a fee over
      // it cannot happen, so the purchase, the sold price or the fee is wrong
      // (often a price drop that never reached the purchase price).
      else if (buy != null && sold != null && fee != null && fee - (sold - buy) > Math.max(2500, fee * 0.1)) {
        add(d.id, 'fee_over_spread', `Fee ${money(fee)} is more than sold minus purchase, ${money(sold - buy)}.`);
      }
      if (d.closed_on && d.close_date && daysApart(d.closed_on, d.close_date) > 14) add(d.id, 'close_dates_disagree', `Closed on ${day(d.closed_on)}, close date ${day(d.close_date)}.`);
      if (closed && closed > today) add(d.id, 'close_date_in_future', `Close date ${closed} has not happened.`);
      if (d.terminated_on) add(d.id, 'closed_with_terminated_date', `Closed, yet terminated on ${day(d.terminated_on)}.`);
      if (sold == null) add(d.id, 'no_sold_price', 'Closed with no sold price, so Compr never learns the buyer price.');
    }
    if (d.stage === 'Terminated') {
      if (!(d.termination_reason ?? '').trim()) add(d.id, 'no_termination_reason', 'Terminated with no reason.');
    }
    if (!d.state) add(d.id, 'no_state', 'The property has no state.');
    if (!d.has_compr) add(d.id, 'no_compr_underwrite', 'No Compr report, so Compr cannot learn from this deal.');
    else if (d.stage === 'Closed' && closed && d.underwritten_at?.length && d.underwritten_at.every((t) => t.slice(0, 10) > closed)) {
      add(d.id, 'underwrite_after_close', 'Compr ran only after the close, so the comps already include it; not a prediction.');
    }
  }
  return out;
}
