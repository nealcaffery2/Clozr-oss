// Touch counts per person (migration 474): how many calls, texts, emails and
// ringless voicemails went out to a seller or buyer, how many calls they
// picked up, and how many times they wrote or rang back. The database keeps
// the six counters on sellers and buyers; crm_sellers, crm_buyers and
// people_page (migration 477) send them as `touches`, an array in this order,
// only when one is above zero. Pinned by tools/touches.test.ts.

export type Touches = {
  calls: number; answered: number; texts: number; emails: number; rvms: number; inbound: number;
  /** What we sent: calls + texts + emails + rvms. The list column and its sort. */
  total: number;
};

export const NO_TOUCHES: Touches = { calls: 0, answered: 0, texts: 0, emails: 0, rvms: 0, inbound: 0, total: 0 };

const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

/** From a row: the `touches` array the reads send, else the six touch_* columns. Null when there is nothing. */
export function touchesOf(row: { touches?: unknown; touch_calls?: unknown; touch_answered?: unknown; touch_texts?: unknown; touch_emails?: unknown; touch_rvms?: unknown; touch_inbound?: unknown } | null | undefined): Touches | null {
  if (!row) return null;
  const a = Array.isArray(row.touches) ? row.touches : null;
  const [calls, answered, texts, emails, rvms, inbound] = a
    ? [n(a[0]), n(a[1]), n(a[2]), n(a[3]), n(a[4]), n(a[5])]
    : [n(row.touch_calls), n(row.touch_answered), n(row.touch_texts), n(row.touch_emails), n(row.touch_rvms), n(row.touch_inbound)];
  const total = calls + texts + emails + rvms;
  if (!total && !inbound) return null;
  return { calls, answered: Math.min(answered, calls), texts, emails, rvms, inbound, total };
}

const plural = (k: number, one: string, many = one + 's') => `${k} ${k === 1 ? one : many}`;

/** "4 calls, 1 picked up · 6 texts · 2 emails · 1 voicemail drop · 3 replies"; "No touches yet" for none. */
export function touchSummary(t: Touches | null | undefined): string {
  if (!t || (!t.total && !t.inbound)) return 'No touches yet';
  const parts: string[] = [];
  if (t.calls) parts.push(plural(t.calls, 'call') + (t.answered ? `, ${t.answered} picked up` : ''));
  if (t.texts) parts.push(plural(t.texts, 'text'));
  if (t.emails) parts.push(plural(t.emails, 'email'));
  if (t.rvms) parts.push(plural(t.rvms, 'voicemail drop'));
  if (t.inbound) parts.push(plural(t.inbound, 'reply', 'replies'));
  return parts.join(' · ');
}

/** The list cell: the total sent, "—" for none. */
export const touchCell = (t: Touches | null | undefined): string => (t?.total ? String(t.total) : '—');

/** The People and Buyers Touches filter: how much we have sent them. */
export const TOUCH_FILTERS = ['Any', 'None', '1 to 5', '6 to 15', '16 or more'] as const;
/** A Touches pick as a range on the total sent; null for Any or an unknown pick. */
export function touchRange(pick: string | null | undefined): { min: number; max: number | null } | null {
  switch (pick) {
    case 'None': return { min: 0, max: 0 };
    case '1 to 5': return { min: 1, max: 5 };
    case '6 to 15': return { min: 6, max: 15 };
    case '16 or more': return { min: 16, max: null };
    default: return null;
  }
}
/** Whether a person's total sent falls in a Touches pick. */
export const touchesIn = (t: Touches | null | undefined, pick: string | null | undefined): boolean => {
  const r = touchRange(pick);
  if (!r) return true;
  const n = t?.total ?? 0;
  return n >= r.min && (r.max == null || n <= r.max);
};

/** The narrow record rail: "18 sent · 5 replies"; touchSummary is its tooltip. */
export function touchShort(t: Touches | null | undefined): string {
  if (!t || (!t.total && !t.inbound)) return 'None yet';
  const parts = [`${t.total} sent`];
  if (t.inbound) parts.push(`${t.inbound} ${t.inbound === 1 ? 'reply' : 'replies'}`);
  return parts.join(' · ');
}
