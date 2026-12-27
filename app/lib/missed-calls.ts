// What counts as a missed call, once, for every place that shows one: the
// Inbox's Calls and Voicemail tabs and their Missed folder, the All list, the
// nav badge and the corner cards. Each had its own rule: the badge counted
// voicemail, the All list's Unread did not, the Calls tab's Missed folder never
// went down when a call was read, and a call still ringing read as missed.
//
// Pure. Run: npx tsx tools/missed-calls.test.ts

export type CallLike = {
  id: string;
  kind: 'call' | 'sms';
  direction: 'inbound' | 'outbound';
  status: string;
  at: string;
  duration_seconds: number | null;
  from_number: string;
  to_number: string;
  has_recording: boolean;
  user_name: string | null;
};

/** Voicemail, as the dialer has always counted it: inbound, recorded, nobody picked up. */
export const isVoicemail = (h: CallLike) => h.kind === 'call' && h.direction === 'inbound' && h.has_recording && !h.user_name;

// Talkr closes an inbound call nobody picked up as "completed" with no talk
// time (lib/bell-events): a status that says it is over, with no talk time, is
// a miss. Ringing, queued or in progress is not one yet.
const OVER = /^(no_answer|missed|voicemail|completed|busy|failed|canceled|cancelled|unanswered|rejected)$/i;

/** An inbound call nobody answered, voicemail included. */
export function isMissed(h: CallLike): boolean {
  if (h.kind !== 'call' || h.direction !== 'inbound') return false;
  if (isVoicemail(h)) return true;
  if (h.duration_seconds) return false;
  return !h.status || OVER.test(h.status);
}

/** Their number on a call, either way. */
export const theirNumber = (h: Pick<CallLike, 'direction' | 'from_number' | 'to_number'>) => (h.direction === 'inbound' ? h.from_number : h.to_number);

const tail = (v: string | null | undefined) => String(v ?? '').replace(/\D/g, '').slice(-10);

/**
 * Missed calls already handled by a later call with that number: a call back
 * from us, or a call with them that connected. The bell already drops these
 * (lib/bell-events); the Inbox kept them as missed for good.
 */
export function calledBack(calls: readonly CallLike[]): Set<string> {
  const lastTouch = new Map<string, number>();
  for (const h of calls) {
    if (h.kind !== 'call') continue;
    if (h.direction !== 'outbound' && !h.duration_seconds) continue;
    const k = tail(theirNumber(h));
    const t = Date.parse(h.at) || 0;
    if (k && t > (lastTouch.get(k) ?? 0)) lastTouch.set(k, t);
  }
  const out = new Set<string>();
  for (const h of calls) {
    if (!isMissed(h)) continue;
    const touched = lastTouch.get(tail(theirNumber(h)));
    if (touched && touched > (Date.parse(h.at) || 0)) out.add(h.id);
  }
  return out;
}

/** The calls that still ask something of the rep: missed and not called back since. */
export function openMisses<T extends CallLike>(calls: readonly T[]): Set<string> {
  const back = calledBack(calls);
  return new Set(calls.filter((h) => isMissed(h) && !back.has(h.id)).map((h) => h.id));
}
