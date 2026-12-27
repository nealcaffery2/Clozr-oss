'use client';

// Why underwriting passed on this house: the reason, the public note (both go
// in the decline email) and the personal note (team only). Shown while the
// deal sits at Underwrite Declined. Data: deals.underwrite_decline_* (migration 510).

import React, { useCallback, useEffect, useState } from 'react';
import { UNDERWRITE_DECLINED_STAGE } from '@/lib/underwrite-decline';
import { loadDealDecline, saveDeclineOnDeals, type DealDecline } from '@/lib/underwrite-decline-write';

const card: React.CSSProperties = {
  background: 'var(--surface, #fff)', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '12px', padding: '12px 14px',
};
const k: React.CSSProperties = { fontSize: '11.5px', fontWeight: 500, color: 'var(--muted, #52525b)', margin: '10px 0 3px' };
const v: React.CSSProperties = { fontSize: '13.5px', color: 'var(--ink, #18181b)', lineHeight: 1.45, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 };
const none: React.CSSProperties = { ...v, color: 'var(--muted, #52525b)' };
const field: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', border: '1px solid var(--divider, #e4e4e7)', borderRadius: '8px',
  background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', font: 'inherit', fontSize: '16px', padding: '8px 10px', lineHeight: 1.45, minHeight: '60px', resize: 'vertical',
};
const btn = (solid: boolean): React.CSSProperties => ({
  minHeight: '36px', padding: '0 12px', borderRadius: '8px', fontSize: '12.5px', fontWeight: 600, cursor: 'pointer',
  border: solid ? '1px solid #0A8560' : '1px solid var(--divider, #e4e4e7)',
  background: solid ? '#0A8560' : 'var(--surface, #fff)', color: solid ? '#fff' : 'var(--ink, #18181b)',
});

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');

export function UnderwriteDeclineCard({ workspaceId, dealId, stage, canWrite }: {
  workspaceId: number | null;
  dealId: number | null;
  /** The stage on screen, so the card appears the moment the deal is declined. */
  stage?: string | null;
  canWrite: boolean;
}) {
  const [row, setRow] = useState<DealDecline | null>(null);
  const [edit, setEdit] = useState<{ reason: string; note: string; privateNote: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(() => {
    if (workspaceId == null || dealId == null) return;
    void loadDealDecline(workspaceId, dealId).then(setRow);
  }, [workspaceId, dealId]);
  // The decline dialog writes the deal a beat after the stage flips; read again then.
  useEffect(() => {
    load();
    const t = setTimeout(load, 2500);
    return () => clearTimeout(t);
  }, [load, stage]);

  if (workspaceId == null || dealId == null || !row) return null;
  if (stage !== UNDERWRITE_DECLINED_STAGE && row.stage !== UNDERWRITE_DECLINED_STAGE) return null;

  async function save() {
    if (workspaceId == null || dealId == null || !edit || busy) return;
    setBusy(true);
    const r = await saveDeclineOnDeals(workspaceId, [dealId], edit);
    setBusy(false);
    if (!r.ok) { setMsg(r.message || 'That did not save.'); return; }
    setMsg('Saved.');
    setEdit(null);
    load();
  }

  const by = [row.byName, when(row.at)].filter(Boolean).join(' · ');
  return (
    <section aria-label="Underwrite declined" data-testid="underwrite-decline" style={card}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '8px' }}>
        <div style={{ fontSize: '13.5px', fontWeight: 650, color: '#b91c1c' }}>Underwrite declined</div>
        {canWrite && !edit ? (
          <button type="button" aria-label="Edit decline reason and notes"
            onClick={() => { setMsg(null); setEdit({ reason: row.reason, note: row.note, privateNote: row.privateNote }); }}
            style={{ ...btn(false), border: 0, background: 'transparent', padding: '0 4px', color: 'var(--muted, #52525b)' }}>Edit</button>
        ) : null}
      </div>
      {by ? <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--muted, #52525b)' }}>{by}</p> : null}
      {edit ? (
        <>
          <label style={{ display: 'block' }}><div style={k}>Reason</div>
            <textarea value={edit.reason} disabled={busy} onChange={(e) => setEdit({ ...edit, reason: e.target.value })} style={field} /></label>
          <label style={{ display: 'block' }}><div style={k}>Public note. Goes in the email.</div>
            <textarea value={edit.note} disabled={busy} onChange={(e) => setEdit({ ...edit, note: e.target.value })} style={field} /></label>
          <label style={{ display: 'block' }}><div style={k}>Personal note. Team only.</div>
            <textarea value={edit.privateNote} disabled={busy} onChange={(e) => setEdit({ ...edit, privateNote: e.target.value })} style={field} /></label>
          <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => void save()} disabled={busy} style={btn(true)}>{busy ? 'Saving…' : 'Save decline notes'}</button>
            <button type="button" onClick={() => setEdit(null)} disabled={busy} style={btn(false)}>Cancel</button>
          </div>
        </>
      ) : (
        <>
          <div style={k}>Reason</div>
          <p style={row.reason ? v : none} data-testid="underwrite-decline-reason">{row.reason || 'No reason was recorded.'}</p>
          <div style={k}>Public note</div>
          <p style={row.note ? v : none} data-testid="underwrite-decline-public">{row.note || 'None'}</p>
          <div style={k}>Personal note · team only</div>
          <p style={row.privateNote ? v : none} data-testid="underwrite-decline-private">{row.privateNote || 'None'}</p>
        </>
      )}
      {msg ? <p role="status" style={{ margin: '8px 0 0', fontSize: '12.5px', color: 'var(--muted, #52525b)' }}>{msg}</p> : null}
    </section>
  );
}
