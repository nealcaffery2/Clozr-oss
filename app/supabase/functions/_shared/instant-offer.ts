/**
 * The website's instant offer on a person's activity log.
 *
 * yourcompany.com posts `instant_offer.log` each time an offer moves
 * (started, priced, accepted, declined). This turns that post into one
 * activity row (kind `instant_offer`) and reads the row back for the record's
 * card. The row's body is plain "Label: value" text under a few headings, so
 * search, lead memory and anything else that prints an activity body still
 * reads it without knowing this file.
 *
 * Pure: no Deno, no network. The browser imports the reader from here too
 * (app/components/record/InstantOfferEntry.tsx). Test: tools/instant-offer.test.ts
 */

export const OFFER_KIND = 'instant_offer';

export type OfferTone = 'won' | 'lost' | 'open';
export type OfferTurn = { who: string; text: string };
export type OfferLog = {
  status: string;
  amount?: number;
  low?: number;
  high?: number;
  /** Role, how they came in, the closing date they picked. */
  facts: [string, string][];
  answers: [string, string][];
  links: [string, string][];
  conversation: OfferTurn[];
  notes?: string;
};

/** Seller columns an instant offer can fill. Only blanks are filled (ingest). */
export type OfferSellerFill = Partial<{
  motivation: string; condition: string; timeline: string; occupancy: string;
  mortgage: string; desired_close: string; decision_makers: string; asking_price: number;
}>;

const STAGE_LABEL: Record<string, string> = {
  started: 'Started', step1: 'Started', offer: 'Offer made', completed: 'Offer made',
  photos: 'Photos sent', accepted: 'Accepted online', agreed: 'Verbal yes',
  signed: 'Agreement signed', denied: 'Declined', handoff: 'Asked for a person',
};

const MAX_ROWS = 40;
const MAX_TURNS = 200;
const MAX_VALUE = 600;
const MAX_TURN = 1200;
const MAX_BODY = 40_000;

type Flat = Record<string, unknown>;

const one = (v: unknown, max = MAX_VALUE): string => {
  if (v === null || v === undefined || typeof v === 'object') return '';
  return String(v).replace(/\s+/g, ' ').trim().slice(0, max);
};
/** A label never carries the ": " the reader splits on, nor a leading "#". */
const label = (v: unknown): string => one(v, 60).replace(/:/g, '').replace(/^#+\s*/, '').trim();
const amount = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : Number(one(v).replace(/[$,\s]/g, ''));
  return Number.isFinite(n) && n >= 1000 && n < 1e9 ? Math.round(n) : undefined;
};
export const offerMoney = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

/** {Label: value}, [[label, value]], [{label, value}] or "Label: value" lines. */
function pairs(v: unknown): [string, string][] {
  const out: [string, string][] = [];
  const add = (k: unknown, val: unknown) => {
    const l = label(k);
    const t = one(val);
    if (l && t && out.length < MAX_ROWS) out.push([l, t]);
  };
  if (typeof v === 'string') {
    for (const line of v.split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0) add(line.slice(0, i), line.slice(i + 1));
    }
  } else if (Array.isArray(v)) {
    for (const row of v) {
      if (Array.isArray(row)) add(row[0], row[1]);
      else if (row && typeof row === 'object') {
        const r = row as Flat;
        add(r.label ?? r.q ?? r.question, r.value ?? r.a ?? r.answer);
      }
    }
  } else if (v && typeof v === 'object') {
    for (const [k, val] of Object.entries(v as Flat)) add(k, val);
  }
  return out;
}

function turns(v: unknown): OfferTurn[] {
  const out: OfferTurn[] = [];
  const add = (who: unknown, text: unknown) => {
    const w = label(who) || 'Seller';
    const t = one(text, MAX_TURN);
    if (t && out.length < MAX_TURNS) out.push({ who: w, text: t });
  };
  if (typeof v === 'string') {
    for (const line of v.split(/\r?\n/)) {
      const i = line.indexOf(':');
      if (i > 0 && i <= 40) add(line.slice(0, i), line.slice(i + 1));
      else if (line.trim() && out.length) out[out.length - 1].text = `${out[out.length - 1].text} ${line.trim()}`.slice(0, MAX_TURN);
    }
  } else if (Array.isArray(v)) {
    for (const row of v) {
      if (!row || typeof row !== 'object') continue;
      const r = row as Flat;
      add(r.who ?? r.speaker ?? r.role, r.text ?? r.content ?? r.message);
    }
  }
  return out;
}

/** The post as an offer entry, or null when it says nothing an entry could show. */
export function offerLogFromFlat(f: Flat): OfferLog | null {
  const stage = one(f.stage, 40).toLowerCase();
  const status = one(f.status, 60) || STAGE_LABEL[stage] || (stage ? stage.replace(/^./, (c) => c.toUpperCase()) : '');
  const amt = amount(f.offer_amount);
  const facts: [string, string][] = [];
  const fact = (l: string, v: unknown) => { const t = one(v, 200); if (t) facts.push([l, t]); };
  fact('Role', f.role);
  fact('Came in by', f.channel);
  fact('Property', f.property);
  fact('Closing date', f.close_date);
  const log: OfferLog = {
    status: status || (amt ? 'Offer made' : 'Started'),
    amount: amt, low: amount(f.offer_low), high: amount(f.offer_high),
    facts, answers: pairs(f.answers), links: pairs(f.links).filter(([, u]) => /^https?:\/\/\S+$/i.test(u)),
    conversation: turns(f.conversation),
    notes: (typeof f.body === 'string' ? f.body : typeof f.notes === 'string' ? f.notes : '').trim().slice(0, 4000) || undefined,
  };
  const empty = !stage && !one(f.status) && !amt && !log.answers.length && !log.links.length && !log.conversation.length && !log.notes;
  return empty ? null : log;
}

export function offerTone(status: string): OfferTone {
  if (/accept|yes|signed|agreed/i.test(status)) return 'won';
  if (/declin|denied|dead|withdr/i.test(status)) return 'lost';
  return 'open';
}

export function offerTitle(log: OfferLog): string {
  const at = log.amount ? offerMoney(log.amount) : '';
  const tone = offerTone(log.status);
  if (tone === 'won') return `Instant offer, ${log.status.toLowerCase()}${at ? ` at ${at}` : ''}`;
  if (tone === 'lost') return `Instant offer declined${at ? `, was ${at}` : ''}`;
  if (at && /^offer (made|shown)$/i.test(log.status)) return `Instant offer made: ${at}`;
  return `Instant offer: ${log.status.toLowerCase()}${at ? ` (${at})` : ''}`;
}

/** activity.body for the entry. Readable as it stands; readOfferBody reverses it. */
export function writeOfferBody(log: OfferLog): string {
  const lines: string[] = [`Status: ${log.status}`];
  if (log.amount) lines.push(`Offer: ${offerMoney(log.amount)}`);
  if (log.low && log.high) lines.push(`Range: ${offerMoney(log.low)} to ${offerMoney(log.high)}`);
  for (const [l, v] of log.facts) lines.push(`${l}: ${v}`);
  const section = (name: string, rows: string[]) => { if (rows.length) lines.push('', `## ${name}`, ...rows); };
  section('Answers', log.answers.map(([l, v]) => `${l}: ${v}`));
  section('Links', log.links.map(([l, v]) => `${l}: ${v}`));
  if (log.notes) section('Notes', log.notes.split(/\r?\n/));
  // Last, so a long talk is what gets cut and never the answers.
  section('Conversation', log.conversation.map((t) => `${t.who}: ${t.text}`));
  return lines.join('\n').slice(0, MAX_BODY);
}

const dollars = (s: string): number | undefined => amount(s.replace(/[^0-9.]/g, ''));

/** The entry back out of an activity body. Null when the body is not one of ours. */
export function readOfferBody(body: string | null | undefined): OfferLog | null {
  if (!body || !/^Status: /.test(body)) return null;
  const log: OfferLog = { status: '', facts: [], answers: [], links: [], conversation: [] };
  const notes: string[] = [];
  let section = '';
  for (const raw of body.split('\n')) {
    const line = raw.trimEnd();
    const head = /^## (.+)$/.exec(line);
    if (head) { section = head[1].trim().toLowerCase(); continue; }
    if (section === 'notes') { notes.push(line); continue; }
    if (!line.trim()) continue;
    const i = line.indexOf(': ');
    if (i <= 0) {
      // A cut-off or wrapped line belongs to the turn above it.
      if (section === 'conversation' && log.conversation.length) log.conversation[log.conversation.length - 1].text += ` ${line.trim()}`;
      continue;
    }
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 2).trim();
    if (!v) continue;
    if (section === 'answers') log.answers.push([k, v]);
    else if (section === 'links') { if (/^https?:\/\//i.test(v)) log.links.push([k, v]); }
    else if (section === 'conversation') log.conversation.push({ who: k, text: v });
    else if (!section) {
      if (k === 'Status') log.status = v;
      else if (k === 'Offer') log.amount = dollars(v);
      else if (k === 'Range') {
        const [lo, hi] = v.split(' to ');
        log.low = dollars(lo ?? '');
        log.high = dollars(hi ?? '');
      } else log.facts.push([k, v]);
    }
  }
  const n = notes.join('\n').trim();
  if (n) log.notes = n;
  return log.status ? log : null;
}

/**
 * The record header's badge, from the tags the site sets ("Instant Offer",
 * "Instant Offer Made", "Instant Offer Accepted", "Instant Offer Denied").
 * The furthest the offer got wins.
 */
export function offerBadge(tags: readonly string[] | null | undefined): { label: string; tone: 'ok' | 'danger' | 'warn' } | null {
  const t = (tags ?? []).map((x) => String(x).trim().toLowerCase());
  if (t.includes('instant offer accepted')) return { label: 'Instant offer accepted', tone: 'ok' };
  if (t.includes('instant offer denied')) return { label: 'Instant offer declined', tone: 'danger' };
  if (t.some((x) => x.startsWith('instant offer'))) return { label: 'Instant offer', tone: 'warn' };
  return null;
}

/** Due-diligence answers the post names outright, for the seller's own columns. */
export function offerSellerFill(f: Flat): OfferSellerFill {
  const out: OfferSellerFill = {};
  const text = (k: keyof OfferSellerFill, v: unknown, max = 300) => {
    const t = one(v, max);
    if (t) (out as Record<string, unknown>)[k] = t;
  };
  text('motivation', f.motivation, 500);
  text('condition', f.condition);
  text('timeline', f.timeline);
  text('occupancy', f.occupancy);
  text('mortgage', f.mortgage);
  text('desired_close', f.desired_close, 60);
  text('decision_makers', f.decision_makers);
  const ask = amount(f.asking_price);
  if (ask) out.asking_price = ask;
  return out;
}
