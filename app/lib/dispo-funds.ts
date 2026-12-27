/**
 * What a dispo blast costs on Telnyx, and when a low balance pauses or
 * resumes it. Pure: the tick, the billing function, the composer and
 * tools/dispo-funds.test.ts all call these. No key, no HTTP.
 *
 * SMS is $0.004 a part. MMS is $0.015 a message. A carrier fee (default
 * $0.004 a part) sits on top, which is the about $0.008 a part a real blast
 * cost. RVM has its own rate. GSM-7 is 160 characters, then 153 a part;
 * UCS-2 is 70, then 67. A merge field still in the body is filled with a
 * typical length before the encoding is chosen, so {{address}} counts as an
 * address and not as the token.
 */

import { plainForSms } from './carrier-safe.ts';

export const SMS_PER_PART = 0.004;
export const MMS_PER_MESSAGE = 0.015;
export const DEFAULT_CARRIER_FEE = 0.004;
export const DEFAULT_RVM_RATE = 0.015;
/** Pause a running blast when the spendable balance drops under this. */
export const DEFAULT_BALANCE_FLOOR = 5;
/** Extra dollars the balance must cover, on top of the queued remainder, before a funds pause resumes. */
export const DEFAULT_RESUME_BUFFER = 2;
export const BALANCE_CACHE_MS = 60_000;
export const FUNDS_REASON = 'insufficient_funds';
export const FUNDS_HOLD = 'paused: Telnyx balance is too low';
export const UNKNOWN_SEND = 'send outcome unknown; not retried';

/** Typical rendered length of a merge field, in characters. GSM-7 safe. */
export const MERGE_AVG: Record<string, number> = {
  first_name: 6, last_name: 7, name: 14, full_name: 14,
  rep_first_name: 6, rep_name: 12, rep: 6, company: 12,
  address: 22, street: 18, city: 10, state: 2, zip: 5,
  price: 8, arv: 8, phone: 12,
  deal_link: 48, listing_url: 48, marketing_link: 48, photos_link: 48,
  purchase_note: 64,
};
const DEFAULT_AVG = 8;
const TOKEN = /\{\{?\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}?\}/g;

export type Rates = {
  smsPerPart: number;
  mmsPerMessage: number;
  carrierPerPart: number;
  rvmPerDrop: number;
};

export const DEFAULT_RATES: Rates = {
  smsPerPart: SMS_PER_PART,
  mmsPerMessage: MMS_PER_MESSAGE,
  carrierPerPart: DEFAULT_CARRIER_FEE,
  rvmPerDrop: DEFAULT_RVM_RATE,
};

export type EnvLike = { get?: (key: string) => string | undefined } | Record<string, string | undefined>;

function envRead(env: EnvLike | undefined, key: string): string | undefined {
  if (!env) return undefined;
  if (typeof (env as { get?: unknown }).get === 'function') return (env as { get: (k: string) => string | undefined }).get(key);
  return (env as Record<string, string | undefined>)[key];
}

/** A dollar env var, or the fallback when it is missing or not a number. */
export function moneyEnv(raw: unknown, fallback: number): number {
  if (raw == null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/** SMS and MMS stay fixed. The carrier fee and the RVM rate come from env, and a workspace drop price wins over the env. */
export function ratesFrom(env?: EnvLike, rvmOverride?: number | null): Rates {
  const carrier = moneyEnv(envRead(env, 'TELNYX_CARRIER_FEE'), DEFAULT_CARRIER_FEE);
  const rvm = rvmOverride != null && Number.isFinite(rvmOverride) && rvmOverride >= 0
    ? rvmOverride
    : moneyEnv(envRead(env, 'TELNYX_RVM_RATE'), DEFAULT_RVM_RATE);
  return { smsPerPart: SMS_PER_PART, mmsPerMessage: MMS_PER_MESSAGE, carrierPerPart: carrier, rvmPerDrop: rvm };
}

export function floorFrom(env?: EnvLike): number {
  return moneyEnv(envRead(env, 'TELNYX_BALANCE_FLOOR'), DEFAULT_BALANCE_FLOOR);
}

export function bufferFrom(env?: EnvLike): number {
  return moneyEnv(envRead(env, 'TELNYX_BALANCE_BUFFER'), DEFAULT_RESUME_BUFFER);
}

/** Replace merge tokens with a typical length so the part count includes them. A body already filled in is left as it is. */
export function fillAverage(body: string): string {
  return String(body ?? '').replace(TOKEN, (_whole, name: string) => 'm'.repeat(MERGE_AVG[String(name).toLowerCase()] ?? DEFAULT_AVG));
}

/**
 * Parts a carrier bills. GSM-7: 160, then 153. Anything else: 70, then 67.
 * Look-alike punctuation is flattened first, the same way the send does.
 */
export function smsParts(raw: string): number {
  if (!raw) return 0;
  const text = plainForSms(fillAverage(raw)).text;
  const GSM = /^[@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !"#¤%&'()*+,\-./0-9:;<=>?¡A-ZÄÖÑÜ§¿a-zäöñüà^{}\\[~\]|€]*$/;
  if (GSM.test(text)) {
    const len = Array.from(text).reduce((n, ch) => n + ('^{}\\[~]|€'.includes(ch) ? 2 : 1), 0);
    return len <= 160 ? 1 : Math.ceil(len / 153);
  }
  const len = Array.from(text).length;
  return len <= 70 ? 1 : Math.ceil(len / 67);
}

export type CostLine = { channel: string; body?: string; media?: boolean; count?: number };

export type BlastCost = {
  sms: number;
  mms: number;
  rvm: number;
  total: number;
  smsParts: number;
  mmsMessages: number;
  rvmDrops: number;
};

const cents = (n: number) => Math.round(n * 100);

/** One step, or one rendered message. `count` is the eligible recipients for a shared template. */
export function blastCost(lines: CostLine[], rates: Rates = DEFAULT_RATES): BlastCost {
  let sms = 0, mms = 0, rvm = 0, partCount = 0, mmsMessages = 0, rvmDrops = 0;
  for (const line of lines) {
    const n = line.count && line.count > 0 ? line.count : 1;
    if (line.channel === 'rvm') {
      rvm += rates.rvmPerDrop * n;
      rvmDrops += n;
      continue;
    }
    if (line.channel !== 'sms') continue;
    const parts = smsParts(line.body ?? '');
    if (line.media) {
      mms += (rates.mmsPerMessage + rates.carrierPerPart * parts) * n;
      mmsMessages += n;
    } else {
      sms += (rates.smsPerPart + rates.carrierPerPart) * parts * n;
      partCount += parts * n;
    }
  }
  const smsC = cents(sms), mmsC = cents(mms), rvmC = cents(rvm);
  return {
    sms: smsC / 100, mms: mmsC / 100, rvm: rvmC / 100, total: (smsC + mmsC + rvmC) / 100,
    smsParts: partCount, mmsMessages, rvmDrops,
  };
}

export function money(n: number): string {
  return n.toLocaleString('en-US', { style: 'currency', currency: 'USD' });
}

const FUNDS_RE = /must have at least \$|insufficient[_\s-]*(funds|balance)|account balance|add funds|payment required|out of funds|balance is too low|not enough funds/i;

function errorText(body: unknown): string {
  if (body == null) return '';
  if (typeof body === 'string') return body;
  if (typeof body !== 'object') return String(body);
  const b = body as Record<string, unknown>;
  const parts: unknown[] = [b.error, b.message, b.detail, b.title, b.reason];
  if (Array.isArray(b.errors)) {
    for (const e of b.errors) {
      if (e && typeof e === 'object') {
        const o = e as Record<string, unknown>;
        parts.push(o.code, o.title, o.detail, o.message);
      } else parts.push(e);
    }
  }
  return parts.filter((x) => x != null && x !== '').map(String).join(' ');
}

/** Telnyx or Talkr refused because the account cannot pay for the send. */
export function isInsufficientBalance(status: number, body: unknown): boolean {
  if (status === 402) return true;
  return FUNDS_RE.test(errorText(body));
}

/** True when a successful balance read is under the floor. A failed read is not a pause. */
export function shouldPauseForBalance(available: number | null, floor: number): boolean {
  return available != null && Number.isFinite(available) && available < floor;
}

export type SendClass = 'sent' | 'pause' | 'unknown' | 'other';

/** What the HTTP result means. A throw or a dropped connection is unknown: the row stays failed and is not queued again. */
export function classifySend(status: number, body: unknown, threw = false): SendClass {
  if (threw || status === 0) return 'unknown';
  if (isInsufficientBalance(status, body)) return 'pause';
  if (status >= 200 && status < 300) return 'sent';
  return 'other';
}

export type RowPatch = { status: 'queued' | 'failed'; last_error: string };

/**
 * What to write on the claimed row. A funds refusal goes back to queued (it
 * was not sent). An unknown outcome is failed and never retried. A row that
 * already has a provider id, or is sent or delivered, is left alone.
 */
export function rowAfter(outcome: SendClass, row: { status: string; providerId: string | null }): RowPatch | 'leave' {
  if (row.providerId || row.status === 'sent' || row.status === 'delivered') return 'leave';
  if (outcome === 'pause') return { status: 'queued', last_error: FUNDS_HOLD };
  if (outcome === 'unknown') return { status: 'failed', last_error: UNKNOWN_SEND };
  return 'leave';
}

/** The reap: a row still 'sending' after the tick died is failed, never put back on the queue. */
export function reapSending(status: string): RowPatch | null {
  if (status !== 'sending') return null;
  return { status: 'failed', last_error: UNKNOWN_SEND };
}

export type FundsCampaign = { id: number; status: string; pauseReason: string | null };
export type FundsMessage = {
  id: number;
  campaignId: number;
  channel: string;
  status: string;
  providerId: string | null;
  body: string;
  media: boolean;
};

export type ResumePlan = {
  /** Campaigns to set back to running. Only a funds pause, and only when the balance covers the remainder. */
  resume: number[];
  /** Message ids the resume must not write: sent, delivered, a provider id, or an unknown 'sending' row. */
  leave: number[];
};

/**
 * Resume a campaign paused for insufficient funds when the balance covers
 * its remaining queued texts and voicemails, plus the buffer, and is at or
 * above the floor (so the next tick does not pause it again). A campaign
 * paused or cancelled for any other reason stays. A funds pause with nothing
 * left that spends Telnyx (only email, or only rows we will not retry)
 * resumes so the rest can finish. Sent, delivered, provider-id and 'sending'
 * rows are listed in `leave` and are not part of the cost.
 */
export function resumePlan(args: {
  available: number;
  buffer: number;
  floor: number;
  campaigns: FundsCampaign[];
  messages: FundsMessage[];
  ratesFor?: (campaignId: number) => Rates;
}): ResumePlan {
  const ratesFor = args.ratesFor ?? (() => DEFAULT_RATES);
  const leave = args.messages
    .filter((m) => !!m.providerId || m.status === 'sent' || m.status === 'delivered' || m.status === 'sending')
    .map((m) => m.id);
  const resume: number[] = [];
  const have = cents(args.available);
  for (const c of args.campaigns) {
    if (c.status !== 'paused' || c.pauseReason !== FUNDS_REASON) continue;
    const mine = args.messages.filter((m) => m.campaignId === c.id);
    const queued = mine.filter((m) => m.status === 'queued' && !m.providerId && (m.channel === 'sms' || m.channel === 'rvm'));
    if (!queued.length) { resume.push(c.id); continue; }
    const cost = blastCost(queued.map((m) => ({ channel: m.channel, body: m.body, media: m.media })), ratesFor(c.id)).total;
    if (have >= cents(cost + args.buffer) && have >= cents(args.floor)) resume.push(c.id);
  }
  return { resume, leave };
}

/** In-memory balance cache. A miss is `undefined`; only a successful read is stored. */
export function createBalanceCache(ttlMs = BALANCE_CACHE_MS) {
  let at = 0;
  let value = 0;
  let has = false;
  return {
    read(now: number): number | undefined {
      if (!has || now - at >= ttlMs) return undefined;
      return value;
    },
    write(now: number, available: number) {
      at = now;
      value = available;
      has = true;
    },
  };
}
