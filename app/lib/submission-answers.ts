// A person's submissions, as the record's Submissions tab lists them.
//
// Every form or feed that posts into Clozr (Jotform, Zapier and webhooks, the
// partner portals) lands as one row in
// the ingest ledger (ingest_events) with the body it sent. This turns a ledger
// row into a card: when, which source, which form, and every question with its
// answer. Nothing is dropped but blanks and the envelope's own plumbing, which
// the card's header already shows.
//
// Pure: tools/submission-answers.test.ts runs it with tsx.

export type SubmissionEvent = {
  id: number;
  source: string;
  event_type: string;
  occurred_at: string | null;
  received_at: string;
  payload: unknown;
};

export type SubmissionAnswer = { q: string; a: string };

export type Submission = {
  id: number;
  /** ISO time it was sent (the sender's own time when it gave one, else when it arrived). */
  at: string;
  source: string;
  form: string;
  answers: SubmissionAnswer[];
};

const obj = (v: unknown): Record<string, unknown> | null =>
  (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The envelope's own keys: the header shows them, so they are not repeated as answers. */
const ENVELOPE = new Set(['source', 'source_id', 'type', 'mode', 'event', 'occurred_at']);

/** "asking_price" or "askingPrice" as a label: "Asking price". */
export function questionLabel(key: string): string {
  const s = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_.\-]+/g, ' ').trim().toLowerCase()
    .replace(/\b(arv|mao|mls|apn|url|id)\b/g, (m) => m.toUpperCase());
  return s ? s[0].toUpperCase() + s.slice(1) : key;
}

/** One value as rows: a nested object or list becomes one row per leaf, labelled by its path. */
function rows(v: unknown, label: string, out: SubmissionAnswer[]): void {
  if (v == null) return;
  if (Array.isArray(v)) {
    if (v.every((x) => x == null || typeof x !== 'object')) {
      const a = v.filter((x) => x != null && String(x).trim() !== '').join(', ');
      if (a) out.push({ q: label, a });
    } else v.forEach((x, i) => rows(x, `${label} ${i + 1}`, out));
    return;
  }
  const o = obj(v);
  if (o) {
    for (const [k, x] of Object.entries(o)) rows(x, label ? `${label}: ${questionLabel(k)}` : questionLabel(k), out);
    return;
  }
  const a = typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v).trim();
  if (a) out.push({ q: label, a });
}

/** A bag of answers (a posted body, or the form answers kept on a seller) as rows, blanks left out. */
export function answersOf(body: unknown): SubmissionAnswer[] {
  const out: SubmissionAnswer[] = [];
  if (obj(body)) rows(body, '', out);
  return out;
}

/** A ledger row as a card. The answers are the body as it was sent (`raw`), else the envelope's own sections. */
export function submissionOf(e: SubmissionEvent): Submission {
  const p = obj(e.payload) ?? {};
  const raw = obj(p.raw);
  const body = Object.fromEntries(Object.entries(raw ?? p).filter(([k]) => !ENVELOPE.has(k)));
  return {
    id: e.id,
    at: e.occurred_at ?? e.received_at,
    source: questionLabel(e.source),
    // The form's name when the sender gave one ("Jotform: Deal Submit"), else what kind of post it was.
    form: str(raw?.lead_source) ?? str(raw?.deal_lead_source) ?? str(obj(p.activity)?.title) ?? questionLabel(e.event_type),
    answers: answersOf(body),
  };
}

/** Every submission, newest first. */
export function submissionsOf(events: readonly SubmissionEvent[]): Submission[] {
  return events.map(submissionOf).sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0));
}
