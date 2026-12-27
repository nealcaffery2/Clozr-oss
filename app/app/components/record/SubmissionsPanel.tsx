'use client';

// The record's Submissions tab: every form, portal or webhook post that landed
// on this person (the ingest ledger, ingest_events), newest first, each with
// its date, its source and form, and every question with its answer. Read
// only. Calls and texts are in the ledger too; they are the Activity tab's.
// Read for the open record only, when the tab is opened.

import React, { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { submissionsOf, type Submission, type SubmissionAnswer, type SubmissionEvent } from '@/lib/submission-answers';
import { label } from './ui';

type State = { key: string; subs: Submission[]; error: string | null };

const when = (iso: string) => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? new Date(t).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : 'No date';
};

function Answers({ rows }: { rows: readonly SubmissionAnswer[] }) {
  return (
    <dl className="rec2-list">
      {rows.map((r, i) => (
        <div key={i} className="rec2-row">
          <dt style={label}>{r.q}</dt>
          <dd style={{ margin: 0, minWidth: 0, fontSize: '13px', fontWeight: 500, color: 'var(--ink, #18181b)', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{r.a}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * `saved`: the form answers kept on the record itself (sellers.intake), for a
 * record whose form came in before the ledger or through an import.
 */
export function SubmissionsPanel({ workspaceId, sellerId, buyerId, saved = [] }: {
  workspaceId: number | null; sellerId?: number | null; buyerId?: number | null; saved?: readonly SubmissionAnswer[];
}) {
  const col = sellerId != null ? 'seller_id' : 'buyer_id';
  const id = sellerId ?? buyerId ?? null;
  const key = workspaceId != null && id != null ? `${workspaceId}:${col}:${id}` : null;
  const [state, setState] = useState<State | null>(null);
  useEffect(() => {
    if (!key || !supabase) return;
    let alive = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    void (supabase as any).from('ingest_events').select('id, source, event_type, occurred_at, received_at, payload')
      .eq('workspace_id', workspaceId).eq(col, id)
      .not('event_type', 'like', 'call.%').not('event_type', 'like', 'message.%')
      // ponytail: one read of up to 500; the busiest record has 45. Page it if a partner ever passes that.
      .order('received_at', { ascending: false }).limit(500)
      .then(({ data, error }: { data: SubmissionEvent[] | null; error: { message: string } | null }) => {
        if (alive) setState({ key, subs: submissionsOf(data ?? []), error: error?.message ?? null });
      });
    return () => { alive = false; };
  }, [key, workspaceId, col, id]);

  const live = !!key && !!supabase;
  const cur = state && state.key === key ? state : null;
  const subs = cur?.subs ?? [];
  return (
    <div style={{ padding: '4px 20px 20px' }} data-testid="record-submissions">
      {saved.length ? (
        <section aria-labelledby="rec-subs-saved" className="rec2-sec">
          <h3 id="rec-subs-saved" className="rec2-title">Form answers on this record</h3>
          <p className="rec2-hint">What the form told us, as it is saved on the record now.</p>
          <Answers rows={saved} />
        </section>
      ) : null}
      {live && !cur ? <p className="rec3-feed-empty" role="status" style={{ paddingLeft: 0 }}>Loading submissions…</p> : null}
      {cur?.error ? <p role="alert" className="ds-inline-error">Could not load the submissions: {cur.error}. Reload the page to try again.</p> : null}
      {subs.map((s, i) => (
        <section key={s.id} aria-labelledby={`rec-subs-${s.id}`} className={'rec2-sec' + (i || saved.length ? ' rec2-sec-rule' : '')} style={i || saved.length ? { marginTop: '14px' } : undefined}>
          <h3 id={`rec-subs-${s.id}`} className="rec2-title">{s.form}</h3>
          <p className="rec2-hint">{s.source} · <time dateTime={s.at}>{when(s.at)}</time></p>
          {s.answers.length ? <Answers rows={s.answers} /> : <p className="rec2-hint">This submission came in with no answers.</p>}
        </section>
      ))}
      {!saved.length && !subs.length && !cur?.error && (cur || !live) ? (
        <p className="rec3-feed-empty" style={{ paddingLeft: 0 }}>No submissions on this record yet. A form, portal or webhook post that lands on this person lists here with its answers.</p>
      ) : null}
    </div>
  );
}
