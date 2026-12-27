// The banner a new text raises: who it is from and what it says, for a few
// seconds, the way a phone shows one. Only a text that came in while the app
// was open raises it (`arrivedAt`, set by the live feed in lib/use-crm); the
// unread ones already waiting on a reload stay in the bell. Pure.

/** How long a banner stays before it leaves on its own (DESIGN.md §4: a reminder leaves after 6 to 8 seconds). */
export const BANNER_MS = 7000;
/** At most this many at once: the newest, with the rest in the bell. */
export const BANNER_MAX = 3;

export type BannerSource = {
  id: string; cat: string; unread: boolean; text: string;
  link: { screen: string; id: string };
  arrivedAt?: number; who?: string; preview?: string;
};

export type SmsBanner = { id: string; who: string; preview: string };

const PREFIX = /^New text from\s+/i;

/** "New text from Maria Garza" is the notification's title; the banner leads with the name alone. */
export function senderOf(title: string): string {
  return title.replace(PREFIX, '').trim() || 'New text';
}

/**
 * Every text that came in live this session and is still unread, newest
 * first. `viewing` is the record the rep has open on its texts: a banner for
 * the thread already on screen is noise.
 */
export function bannerCandidates<T extends BannerSource>(
  notifs: readonly T[],
  o: { read: Record<string, boolean>; muted: Record<string, boolean>; viewing?: { screen: string; id: string } | null },
): (SmsBanner & { arrivedAt: number; n: T })[] {
  if (o.muted.SMS || o.muted.inbound_sms) return [];
  return notifs
    .filter((n) => n.cat === 'inbound_sms' && n.unread && !o.read[n.id] && n.arrivedAt != null
      && !(o.viewing && o.viewing.screen === n.link.screen && o.viewing.id === n.link.id))
    .sort((a, b) => (b.arrivedAt ?? 0) - (a.arrivedAt ?? 0))
    .map((n) => ({
      id: n.id, arrivedAt: n.arrivedAt!, who: n.who ?? senderOf(n.text.split(' — ')[0] ?? ''),
      preview: (n.preview ?? '').trim() || 'Sent a message with no text', n,
    }));
}

/**
 * A banner the rep was pointing at when its time ran out stays a moment after
 * they let go, so it does not vanish under the cursor.
 */
export type Stay = { ids: ReadonlySet<string>; until: number } | null;
export const STAY_MS = 1500;

const leavesAt = (b: { id: string; arrivedAt: number }, stay: Stay) =>
  Math.max(b.arrivedAt + BANNER_MS, stay?.ids.has(b.id) ? stay.until : 0);

/** The ones on screen at `now`: still inside their few seconds, not closed by hand, three at most. */
export function showing<T extends { id: string; arrivedAt: number }>(list: readonly T[], now: number, hidden: ReadonlySet<string>, stay: Stay = null): T[] {
  return list.filter((b) => !hidden.has(b.id) && now < leavesAt(b, stay)).slice(0, BANNER_MAX);
}

/** When the next banner on screen is due to leave, in ms from `now`. Null with none showing. */
export function nextExpiry(list: readonly { id: string; arrivedAt: number }[], now: number, stay: Stay = null): number | null {
  const left = list.map((b) => leavesAt(b, stay) - now).filter((ms) => ms > 0);
  return left.length ? Math.min(...left) : null;
}

/** A deal sheet reminder's id ends with the Central day it is for ("gap-Acquisitions-12:2026-12-15"). */
export const reminderDay = (id: string): string => id.slice(id.lastIndexOf(':') + 1);

/**
 * Deal sheet reminders pop once a day, not on every reload: the ones for a
 * day this browser has not popped yet. The rest wait in the bell.
 */
export function sheetsToPop<T extends { id: string }>(sheets: readonly T[], poppedDay: string | null): T[] {
  return sheets.filter((p) => reminderDay(p.id) !== poppedDay);
}

/** Deal news that pops in the same corner, the same way: a seller or buyer moving, an offer, a contract, a mention. */
export const DEAL_CARD_CATS = ['Seller', 'Buyer', 'Dispo', 'Offer', 'TC', 'Contract', 'Contract request', 'Mention', 'Email reply', 'send_failure'] as const;

/** Deal notifications that came in live this session and are still unread, newest first, as cards. */
export function dealCardCandidates<T extends BannerSource>(
  notifs: readonly T[],
  o: { read: Record<string, boolean>; muted: Record<string, boolean> },
): (SmsBanner & { arrivedAt: number; kicker: string; n: T })[] {
  return notifs
    .filter((n) => (DEAL_CARD_CATS as readonly string[]).includes(n.cat) && !o.muted[n.cat] && n.unread && !o.read[n.id] && n.arrivedAt != null)
    .sort((a, b) => (b.arrivedAt ?? 0) - (a.arrivedAt ?? 0))
    .map((n) => {
      const [title, ...rest] = n.text.split(' — ');
      return { id: n.id, arrivedAt: n.arrivedAt!, kicker: n.cat === 'send_failure' ? 'Not sent' : n.cat, who: title.trim() || n.cat, preview: rest.join(' — ').trim(), n };
    });
}
