// Post-call analysis: the typed fields an agent asks ElevenLabs to fill after
// every call (platform_settings.data_collection), and what CLOZR does with the
// answers (the record, the timeline, a callback task). Pure: no I/O, so
// voice-agent-analysis.test.ts runs under tsx or deno.
//
// ElevenLabs shapes (API reference read 2026-11-14):
//   platform_settings.data_collection: map id -> { type: boolean|string|integer|number, description, enum? }
//     https://elevenlabs.io/docs/eleven-agents/api-reference/agents/update
//     https://elevenlabs.io/docs/eleven-agents/customization/agent-analysis/data-collection
//   post-call webhook: data.analysis.data_collection_results[id].value
//     https://elevenlabs.io/docs/eleven-agents/workflows/post-call-webhooks
import { sellerStageGroup } from '../../../lib/stages.ts';

export const ANALYSIS_TYPES = ['selector', 'text', 'yes_no'] as const;
export type AnalysisType = (typeof ANALYSIS_TYPES)[number];
export type AnalysisField = {
  key: string; label: string; type: AnalysisType; description: string;
  /** Selector only. Listed in priority order: when two fit, the earlier one wins. */
  options: string[];
  enabled: boolean;
};

/** Highest priority first: a call where they asked us to stop is do_not_call whatever else happened on it. */
export const DISPOSITIONS = [
  'do_not_call', 'hostile', 'wrong_number', 'bad_number', 'callback_requested', 'qualified_interested', 'qualified_not_interested',
  'call_screened', 'no_answer_voicemail', 'incomplete',
] as const;
export type Disposition = (typeof DISPOSITIONS)[number];
export const INTEREST_LEVELS = ['hot', 'warm', 'cold', 'na'] as const;
/** How far the call got, in the order the Acme Homes seller script runs. */
export const SALES_STAGES = [
  'no_conversation', 'identity_confirmed', 'intent_to_sell', 'price_asked', 'motivation_found', 'property_and_timeline', 'best_price_asked', 'next_step_set',
] as const;

const f = (key: string, label: string, type: AnalysisType, description: string, options: readonly string[] = []): AnalysisField =>
  ({ key, label, type, description, options: [...options], enabled: true });

export function defaultAnalysisFields(): AnalysisField[] {
  return [
    f('call_disposition', 'Call disposition', 'selector',
      'How the call ended. do_not_call: they asked not to be contacted again. hostile: they were angry or abusive and did not ask to stop. wrong_number: a person answered who is not the owner and does not know them. bad_number: disconnected, out of service or a fax. callback_requested: they asked us to call back. qualified_interested: we spoke with the owner and they are open to selling. qualified_not_interested: we spoke with the owner and they are not selling. call_screened: only a call screener or an assistant answered. no_answer_voicemail: nobody answered or it went to voicemail. incomplete: the call dropped before any of the above. When more than one fits, pick the one that comes first in this list.',
      DISPOSITIONS),
    f('interest_level', 'Interest level', 'selector',
      'How interested the owner is in selling. hot: wants to sell soon and talked price or a next step. warm: open to it, no urgency. cold: not interested. na: we did not speak with the owner.', INTEREST_LEVELS),
    f('call_summary', 'Call summary', 'text', 'Two or three plain sentences on what was said and what happens next. Facts only, no opinions.'),
    f('spoke_with_owner', 'Spoke with owner', 'yes_no', 'True only if the person on the call confirmed they own the property or can decide to sell it.'),
    f('gatekeeper', 'Gatekeeper', 'yes_no', 'True if someone other than the owner answered and stood between us and the owner (a spouse, relative, tenant, assistant or receptionist).'),
    f('callback_requested_time', 'Callback requested time', 'text',
      'If they asked for a call back and named a time, give it as an ISO 8601 date and time with a UTC offset, worked out from the date of the call. If they named no clear time, repeat their words ("next week", "after work"). Leave empty when no callback was asked for.'),
    f('sales_stage_reached', 'Sales stage reached', 'selector',
      'The furthest step the call reached, in this order: no_conversation, identity_confirmed (we know who we are talking to), intent_to_sell (they said whether they would sell), price_asked (we asked what they want for it), motivation_found (they said why they would sell), property_and_timeline (condition, occupancy and timing covered), best_price_asked (we asked for their best price with costs covered), next_step_set (an appointment, a transfer or a dated follow-up was agreed).',
      SALES_STAGES),
    f('extracted_name', 'Name', 'text', "The full name the person gave for themselves. Empty if they gave none. Never a street address or a company's slogan."),
    f('extracted_phone', 'Phone', 'text', 'A different phone number they asked us to use, digits only with area code. Empty if they gave none.'),
    f('extracted_email', 'Email', 'text', 'An email address they gave, in the form name@domain.com. Empty if they gave none.'),
    f('extracted_property_address', 'Property address', 'text', 'The address of the property being discussed, as they said it. Empty if it was never said.'),
    f('extracted_mailing_address', 'Mailing address', 'text', 'A mailing address they gave that is different from the property. Empty if they gave none.'),
  ];
}

const KEY_RE = /^[a-z][a-z0-9_]{1,39}$/;
const flat = (v: unknown, max: number) => String(v ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\{\{|\}\}/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

export const MAX_ANALYSIS_FIELDS = 25;

/** Validate a client's fields. Undefined keeps `base`. ElevenLabs caps data collection at 25 items per agent on most plans. */
export function normalizeAnalysisFields(input: unknown, base: AnalysisField[], errs: string[]): AnalysisField[] {
  if (input === undefined) return base;
  if (!Array.isArray(input)) { errs.push('analysis.fields must be a list'); return base; }
  const out: AnalysisField[] = [];
  const seen = new Set<string>();
  input.slice(0, MAX_ANALYSIS_FIELDS).forEach((x, i) => {
    const o = (x && typeof x === 'object' ? x : {}) as Record<string, unknown>;
    const key = String(o.key ?? '').trim();
    if (!KEY_RE.test(key) || seen.has(key)) { errs.push(`analysis.fields[${i}].key must be a unique name of lowercase letters, digits and underscores`); return; }
    const type = (ANALYSIS_TYPES as readonly string[]).includes(String(o.type)) ? o.type as AnalysisType : null;
    if (!type) { errs.push(`analysis.fields[${i}].type must be one of ${ANALYSIS_TYPES.join(', ')}`); return; }
    const options = type === 'selector' && Array.isArray(o.options) ? [...new Set(o.options.map((v) => flat(v, 40)).filter(Boolean))].slice(0, 20) : [];
    if (type === 'selector' && options.length < 2) { errs.push(`analysis.fields[${i}] is a selector and needs at least two options`); return; }
    const description = flat(o.description, 1000);
    if (!description) { errs.push(`analysis.fields[${i}].description says what to extract and cannot be empty`); return; }
    seen.add(key);
    out.push({ key, label: flat(o.label, 60) || key.replace(/_/g, ' '), type, description, options, enabled: o.enabled !== false });
  });
  return out;
}

/** The fields as ElevenLabs' platform_settings.data_collection. */
export function dataCollectionBody(fields: AnalysisField[]): Record<string, { type: 'string' | 'boolean'; description: string; enum?: string[] }> {
  const out: Record<string, { type: 'string' | 'boolean'; description: string; enum?: string[] }> = {};
  for (const x of fields) {
    if (!x.enabled) continue;
    out[x.key] = x.type === 'yes_no' ? { type: 'boolean', description: x.description }
      : x.type === 'selector' ? { type: 'string', description: x.description, enum: x.options }
        : { type: 'string', description: x.description };
  }
  return out;
}

export type AnalysisResults = Record<string, string | boolean | null>;

/** data.analysis.data_collection_results into key -> value. A result is { value, ... }; a bare value is taken as is. */
export function readResults(analysis: unknown): AnalysisResults {
  const raw = (analysis && typeof analysis === 'object' ? (analysis as Record<string, unknown>).data_collection_results : null);
  const out: AnalysisResults = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, r] of Object.entries(raw as Record<string, unknown>)) {
    const v = r && typeof r === 'object' && 'value' in (r as object) ? (r as { value: unknown }).value : r;
    if (typeof v === 'boolean') out[k] = v;
    else if (v === null || v === undefined) out[k] = null;
    else { const s = flat(v, 3000); out[k] = s && !/^(null|none|n\/a|unknown)$/i.test(s) ? s : null; }
  }
  return out;
}

// ---- What a call's analysis writes ------------------------------------------------

const NEW_STAGES = ['None', 'Self Generated', 'Lead'];
const PARKED = ['Lead - No Contact', 'Lead - No Contact (Long Term)', 'Appointment Missed', 'Nurture - Short Term (Under 3 Months)', 'Nurture - Long Term (3+ Months)'];

/**
 * The seller stage after a call with this disposition: the rules a rep's own
 * wrap-up follows (lib/call-outcomes.ts liveStage, which cannot be imported
 * here because it pulls the browser's SMS client). A stage never moves once the
 * seller is under contract, and a missed call never lowers one.
 */
export function stageAfterDisposition(d: string | null, from: string): string {
  const g = sellerStageGroup(from);
  const open = g === 'lead' || g === 'working' || g === 'offer';
  switch (d) {
    case 'no_answer_voicemail':
    case 'call_screened':
      return NEW_STAGES.includes(from) ? 'Lead - No Contact' : from;
    case 'callback_requested':
    case 'qualified_interested':
      return g === 'lead' || PARKED.includes(from) ? 'Contacted - Follow Up Needed' : from;
    case 'qualified_not_interested':
      return open ? 'Not Selling' : from;
    case 'do_not_call':
      return open ? 'Dead' : from;
    default:
      // hostile, incomplete, wrong_number and bad_number: a wrong number is handled by the
      // communications.disposition trigger (migration 475), which knows the other numbers on file.
      return from;
  }
}

const DISPOSITION_LABEL: Record<string, string> = {
  do_not_call: 'Do not call', hostile: 'Hostile', wrong_number: 'Wrong number', bad_number: 'Bad number', callback_requested: 'Callback requested',
  qualified_interested: 'Qualified, interested', qualified_not_interested: 'Qualified, not interested', call_screened: 'Call screened',
  no_answer_voicemail: 'No answer or voicemail', incomplete: 'Incomplete',
};
export const dispositionLabel = (d: string | null) => (d ? DISPOSITION_LABEL[d] ?? d.replace(/_/g, ' ') : '');

/**
 * When to call back. An ISO time in the future is used as given. Anything else
 * ("next week", a time already past) lands the task one day after the call.
 * ponytail: no natural-language date parsing; add it if reps find the next-day default wrong often.
 */
export function callbackDue(raw: string | null, callAtMs: number): { due_at: string; exact: boolean } | null {
  if (!raw) return null;
  const t = /^\d{4}-\d{2}-\d{2}T/.test(raw) ? Date.parse(raw) : NaN;
  if (Number.isFinite(t) && t > callAtMs && t < callAtMs + 365 * 86_400_000) return { due_at: new Date(t).toISOString(), exact: true };
  return { due_at: new Date(callAtMs + 86_400_000).toISOString(), exact: false };
}

const str = (r: AnalysisResults, k: string) => (typeof r[k] === 'string' ? r[k] as string : null);
const pick = (r: AnalysisResults, k: string, allowed: readonly string[]) => { const v = str(r, k)?.toLowerCase().replace(/[\s-]+/g, '_') ?? null; return v && allowed.includes(v) ? v : null; };
const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';
const EMAIL = /^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i;

export type PostCallPlan = {
  /** Columns for voice_agent_calls. */
  call: { disposition: string | null; interest_level: string | null; sales_stage: string | null; callback_at: string | null; analysis: AnalysisResults };
  /** communications.disposition; "Wrong number" is what migration 475's trigger reads. */
  commDisposition: string | null;
  /** Seller columns to fill. Only blanks are filled, as save_qualification does. */
  sellerPatch: Record<string, unknown>;
  /** The seller's next lead_stage, or null to leave it. */
  stage: string | null;
  dnc: boolean;
  activity: { title: string; body: string } | null;
  task: { title: string; due_at: string; notes: string } | null;
};

/**
 * Everything a call's analysis results lead to. `seller` is the record's
 * current row (null for a buyer or an unfiled call: then only the call columns,
 * the timeline line and the task apply).
 */
export function postCallPlan(p: {
  results: AnalysisResults; agentName: string; recordName: string | null; callAtMs: number;
  seller: { name?: unknown; email?: unknown; property_address?: unknown; lead_stage?: unknown; intake?: unknown } | null;
}): PostCallPlan {
  const r = p.results;
  const disposition = pick(r, 'call_disposition', DISPOSITIONS);
  const interest = pick(r, 'interest_level', INTEREST_LEVELS);
  const salesStage = pick(r, 'sales_stage_reached', SALES_STAGES);
  const cbRaw = str(r, 'callback_requested_time');
  const dnc = disposition === 'do_not_call';
  // Nobody is called back after asking us to stop.
  const cb = dnc ? null : callbackDue(cbRaw ?? (disposition === 'callback_requested' ? 'no time named' : null), p.callAtMs);

  const sellerPatch: Record<string, unknown> = {};
  let stage: string | null = null;
  if (p.seller) {
    const email = str(r, 'extracted_email')?.toLowerCase() ?? null;
    if (email && EMAIL.test(email) && blank(p.seller.email)) sellerPatch.email = email;
    const addr = str(r, 'extracted_property_address');
    if (addr && blank(p.seller.property_address)) sellerPatch.property_address = addr.slice(0, 300);
    // A name is only ever filled in, and never with something that reads like an address.
    const name = str(r, 'extracted_name');
    if (name && blank(p.seller.name) && !/\d/.test(name)) sellerPatch.name = name.slice(0, 120);
    const intakeNow = p.seller.intake && typeof p.seller.intake === 'object' && !Array.isArray(p.seller.intake) ? p.seller.intake as Record<string, unknown> : {};
    const add: Record<string, unknown> = {};
    const mail = str(r, 'extracted_mailing_address');
    if (mail && blank(intakeNow.mailing_address)) add.mailing_address = mail.slice(0, 300);
    const phone = str(r, 'extracted_phone');
    if (phone && blank(intakeNow.alternate_phone)) add.alternate_phone = phone.slice(0, 40);
    if (interest && interest !== 'na') add.ai_interest_level = interest;
    if (Object.keys(add).length) sellerPatch.intake = { ...intakeNow, ...add };
    const from = String(p.seller.lead_stage ?? '');
    const next = stageAfterDisposition(disposition, from);
    if (next !== from) stage = next;
  }

  const lines: string[] = [];
  const summary = str(r, 'call_summary');
  if (summary) lines.push(summary, '');
  const row = (label: string, v: string | boolean | null | undefined) => { if (v !== null && v !== undefined && v !== '') lines.push(`${label}: ${typeof v === 'boolean' ? (v ? 'yes' : 'no') : v}`); };
  row('Disposition', dispositionLabel(disposition));
  row('Interest', interest && interest !== 'na' ? interest : null);
  row('Spoke with owner', typeof r.spoke_with_owner === 'boolean' ? r.spoke_with_owner : null);
  row('Gatekeeper', r.gatekeeper === true ? true : null);
  row('Stage reached', salesStage ? salesStage.replace(/_/g, ' ') : null);
  row('Callback', cb ? (cb.exact ? cb.due_at : `${cbRaw ?? 'asked, no time named'} (task set for the next day)`) : null);
  for (const [k, label] of [['extracted_name', 'Name given'], ['extracted_phone', 'Other phone'], ['extracted_email', 'Email'], ['extracted_property_address', 'Property'], ['extracted_mailing_address', 'Mailing address']] as const) row(label, str(r, k));
  // Fields the workspace added itself.
  const known = new Set(defaultAnalysisFields().map((x) => x.key));
  for (const [k, v] of Object.entries(r)) if (!known.has(k)) row(k.replace(/_/g, ' '), v);
  if (stage) lines.push('', `Stage moved to ${stage}.`);

  const who = p.recordName || 'this contact';
  return {
    call: { disposition, interest_level: interest, sales_stage: salesStage, callback_at: cb?.due_at ?? null, analysis: r },
    commDisposition: disposition ? dispositionLabel(disposition) : null,
    sellerPatch, stage, dnc,
    activity: lines.some((l) => l) ? { title: `AI agent ${p.agentName} · call result${disposition ? ` · ${dispositionLabel(disposition)}` : ''}`.slice(0, 200), body: lines.join('\n').trim().slice(0, 4000) } : null,
    task: cb ? {
      title: `Call back ${who} (asked on a call with ${p.agentName})`.slice(0, 200), due_at: cb.due_at,
      notes: [cb.exact ? null : `They said: ${cbRaw ?? 'call back, no time named'}. No clear time, so this is set for the day after the call.`, summary].filter(Boolean).join('\n').slice(0, 2000),
    } : null,
  };
}
