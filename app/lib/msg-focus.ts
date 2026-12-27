// The exact message a reply notification is about, so the Inbox can scroll to
// it and flash it. A text's notification carries when it came in and its first
// 200 characters (migration 291 has no message id on it); an email reply's
// carries the communication id (payload.comm_id).

/** Where in a thread a notification points. */
export type MsgFocus = { at?: string; body?: string; commId?: number };

type SmsLike = { id: string; direction: string; body: string; sent_at?: string | null; created_at: string };

/** Five minutes either side: a text whose words do not match is only taken this close. */
const NEAR_MS = 5 * 60_000;

/**
 * The inbound text a notification is about: one whose words match, nearest in
 * time, else the nearest inbound within a few minutes. Null when it is not in
 * the thread (yet). Pure.
 */
export function pickSmsFocus<T extends SmsLike>(messages: readonly T[], f: MsgFocus): T | null {
  const at = f.at ? Date.parse(f.at) : NaN;
  if (Number.isNaN(at)) return null;
  const body = (f.body ?? '').trim();
  const inbound = messages.filter((m) => m.direction === 'inbound');
  const dist = (m: T) => Math.abs(Date.parse(m.sent_at ?? m.created_at) - at);
  const same = body ? inbound.filter((m) => m.body.slice(0, 200).trim() === body) : [];
  const pool = same.length ? same : inbound.filter((m) => dist(m) <= NEAR_MS);
  return pool.reduce<T | null>((best, m) => (!best || dist(m) < dist(best) ? m : best), null);
}

/** Scroll a message (its `data-msg` attribute) into view and, with `flash`, ring it for about two seconds (globals.css .msg-flash). */
export function flashMessage(id: string, flash = true): boolean {
  const el = document.querySelector<HTMLElement>(`[data-msg="${CSS.escape(id)}"]`);
  if (!el) return false;
  // A long one (an email with its quoted history) shows from its top, not its middle.
  el.scrollIntoView({ block: el.offsetHeight > window.innerHeight * 0.6 ? 'start' : 'center' });
  if (flash) {
    el.classList.remove('msg-flash');
    void el.offsetWidth;
    el.classList.add('msg-flash');
    setTimeout(() => el.classList.remove('msg-flash'), 2200);
  }
  return true;
}
