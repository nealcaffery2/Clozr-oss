// Signr live watch and signer change requests. Pure, so the esign function,
// the sender's watch view and tools/signr-live.test.ts share one copy.

/** A signer counts as "in the document" this long after their last heartbeat. */
export const LIVE_MS = 15_000;
/** On one field this long and still not done: show the sender "stuck". */
export const STUCK_MS = 90_000;

type Live = { live_page?: number | null; live_field?: string | null; live_field_since?: string | null; live_at?: string | null };

/**
 * What a heartbeat changes on the signer row, and which moves to log.
 * `page` 1-based, `field` the field's label or id; either may be missing.
 */
export function livePatch(prev: Live, at: { page?: unknown; field?: unknown }, nowIso: string) {
  const page = Number.isInteger(Number(at.page)) && Number(at.page) > 0 ? Math.min(Number(at.page), 9999) : null;
  const field = typeof at.field === 'string' && at.field.trim() ? at.field.trim().slice(0, 120) : null;
  const patch: Required<Live> = {
    live_page: page ?? prev.live_page ?? null,
    live_field: field ?? (page != null && page !== prev.live_page ? null : prev.live_field ?? null),
    live_field_since: prev.live_field_since ?? null,
    live_at: nowIso,
  };
  if (patch.live_field !== (prev.live_field ?? null)) patch.live_field_since = patch.live_field ? nowIso : null;
  const moves: { event: 'page' | 'field'; payload: Record<string, unknown> }[] = [];
  if (page != null && page !== prev.live_page) moves.push({ event: 'page', payload: { page } });
  if (field && field !== prev.live_field) moves.push({ event: 'field', payload: { page: patch.live_page, field } });
  return { patch, moves };
}

/** Where a signer is now, for the sender: live or not, and stuck or not. */
export function liveRead(s: Live, nowMs: number) {
  const at = s.live_at ? Date.parse(s.live_at) : NaN;
  const live = Number.isFinite(at) && nowMs - at <= LIVE_MS;
  const since = s.live_field_since ? Date.parse(s.live_field_since) : NaN;
  const onField = live && s.live_field && Number.isFinite(since) ? nowMs - since : 0;
  return { live, page: s.live_page ?? null, field: s.live_field ?? null, onFieldMs: onField, stuck: onField >= STUCK_MS };
}

export const MARKS = ['strike', 'circle', 'question', 'note'] as const;
export type Mark = (typeof MARKS)[number];
export type SignerMark = { page: number; x: number; y: number; mark: Mark; body: string };

/** The marks a signer sent, checked: 1 to 20, on a page, inside it (0..1), with words. */
export function parseMarks(raw: unknown): { ok: true; marks: SignerMark[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length === 0) return { ok: false, error: 'Mark at least one spot.' };
  if (raw.length > 20) return { ok: false, error: 'Send 20 marks or fewer at a time.' };
  const marks: SignerMark[] = [];
  for (const m of raw as Record<string, unknown>[]) {
    const page = Number(m?.page), x = Number(m?.x), y = Number(m?.y);
    const mark = String(m?.mark ?? 'note') as Mark;
    const body = String(m?.body ?? '').trim().slice(0, 1000);
    if (!Number.isInteger(page) || page < 1) return { ok: false, error: 'A mark is missing its page.' };
    if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return { ok: false, error: 'A mark is off the page.' };
    if (!MARKS.includes(mark)) return { ok: false, error: 'Unknown mark.' };
    if (!body) return { ok: false, error: 'Say what you want changed for each mark.' };
    marks.push({ page, x, y, mark, body });
  }
  return { ok: true, marks };
}
