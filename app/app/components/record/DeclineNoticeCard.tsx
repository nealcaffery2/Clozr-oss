'use client';

// A drafted underwrite decline, on the deal, waiting for one click.
// Hidden when there is nothing to send.

import React, { useCallback, useEffect, useState } from 'react';
import { useConfirm } from '@/components/ds/Confirm';
import { DECLINE_DRAFTS_EVENT } from '@/lib/underwrite-decline';
import { cancelDeclineDraft, loadDeclineDrafts, sendDeclineDraft, type DeclineDraft } from '@/lib/underwrite-decline-write';

const card: React.CSSProperties = {
  background: 'var(--surface, #fff)', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '12px', padding: '12px 14px',
};
const label: React.CSSProperties = { display: 'block', fontSize: '11.5px', fontWeight: 500, color: 'var(--muted, #52525b)', marginBottom: '6px' };
const field: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '8px',
  background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', font: 'inherit', fontSize: '16px', padding: '8px 10px', lineHeight: 1.45,
};

export function DeclineNoticeCard({ workspaceId, dealId, sellerId, userId, canWrite }: {
  workspaceId: number | null;
  dealId: number | null;
  sellerId: number | null;
  userId: string | null;
  canWrite: boolean;
}) {
  const { confirm } = useConfirm();
  const [rows, setRows] = useState<DeclineDraft[]>([]);
  const [edit, setEdit] = useState<Record<number, { subject: string; text: string }>>({});
  const [busy, setBusy] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = useCallback(() => {
    // No record to read: render hides the card (noTarget), so nothing is set inside the effect.
    if (workspaceId == null || (dealId == null && sellerId == null)) return;
    // The house on screen when we know it. A partner's other deals stay on their own records.
    void loadDeclineDrafts(workspaceId, dealId != null ? { dealId } : { sellerId }).then(setRows);
  }, [workspaceId, dealId, sellerId]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const on = () => load();
    window.addEventListener(DECLINE_DRAFTS_EVENT, on);
    return () => window.removeEventListener(DECLINE_DRAFTS_EVENT, on);
  }, [load]);

  const noTarget = workspaceId == null || (dealId == null && sellerId == null);
  if (noTarget || !rows.length) return null;
  const draft = rows[0]!;
  const shown = edit[draft.id] ?? { subject: draft.subject, text: draft.text };
  const setShown = (patch: Partial<{ subject: string; text: string }>) => setEdit((m) => ({ ...m, [draft.id]: { ...shown, ...patch } }));

  async function send() {
    if (workspaceId == null || busy != null) return;
    setBusy(draft.id);
    setNote(null);
    const r = await sendDeclineDraft(workspaceId, { id: draft.id, subject: shown.subject, text: shown.text }, userId);
    setBusy(null);
    setNote(r.message);
    if (r.ok) setRows((list) => list.filter((x) => x.id !== draft.id));
  }

  async function discard() {
    if (workspaceId == null || busy != null) return;
    const ok = await confirm({
      title: 'Discard this decline notice?',
      body: `Nothing goes to ${draft.to}.`,
      confirmLabel: 'Discard notice',
      tone: 'danger',
    });
    if (!ok) return;
    setBusy(draft.id);
    const r = await cancelDeclineDraft(workspaceId, draft.id, userId);
    setBusy(null);
    setNote(r.message);
    if (r.ok) setRows((list) => list.filter((x) => x.id !== draft.id));
  }

  return (
    <section aria-label="Decline notice" style={card}>
      <div style={{ fontSize: '13.5px', fontWeight: 650, color: 'var(--ink, #18181b)' }}>Decline notice</div>
      <p style={{ margin: '4px 0 10px', fontSize: '12.5px', color: 'var(--muted, #52525b)', lineHeight: 1.45 }}>
        Draft for {draft.name ? `${draft.name} · ` : ''}{draft.to}. It sends from your Gmail.
        {rows.length > 1 ? ` ${rows.length - 1} more on this record.` : ''}
      </p>
      <label style={label} htmlFor={`decline-draft-subject-${draft.id}`}>Subject</label>
      <input id={`decline-draft-subject-${draft.id}`} value={shown.subject} disabled={!canWrite || busy != null}
        onChange={(e) => setShown({ subject: e.target.value })} style={{ ...field, height: '36px', marginBottom: '10px' }} />
      <label style={label} htmlFor={`decline-draft-body-${draft.id}`}>Email</label>
      <textarea id={`decline-draft-body-${draft.id}`} value={shown.text} disabled={!canWrite || busy != null} rows={8}
        onChange={(e) => setShown({ text: e.target.value })} style={{ ...field, minHeight: '140px' }} />
      <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
        <button type="button" onClick={() => void send()} disabled={!canWrite || busy != null}
          style={{ height: '32px', padding: '0 12px', borderRadius: '8px', border: '1px solid #0A8560', background: '#0A8560', color: '#fff', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' }}>
          {busy === draft.id ? 'Sending…' : 'Send decline notice'}
        </button>
        <button type="button" onClick={() => void discard()} disabled={!canWrite || busy != null}
          style={{ height: '32px', padding: '0 12px', borderRadius: '8px', border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer' }}>
          Don’t send
        </button>
      </div>
      {note ? <p role="status" style={{ margin: '8px 0 0', fontSize: '12.5px', color: 'var(--muted, #52525b)' }}>{note}</p> : null}
    </section>
  );
}
