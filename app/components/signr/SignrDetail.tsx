// One contract, whole: the document at full size on the left; who signs (with
// their links), recipients and approvals, the terms read off the PDF, the
// dialer request and every event on the right; every action in one bar on top.
// Replaces the old contracts card popup for a single contract.
'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { type ContractRow, type SignerLink, clozrPdfUrl, docsPlus, remindClozr, sendClozr, setContractNotary, signerLinks } from '@/lib/contracts';
import { isPdfContract } from '@/lib/pdf-docs';
import { useConfirm } from '@/components/ds/Confirm';
import { useFocusTrap } from '@/app/components/record/useModal';
import { RecipientsPanel } from '@/components/RecipientsPanel';
import { ContractTermsPanel } from '@/components/ContractTerms';
import { ContractRequestNote } from '@/components/contract-request/ContractRequestNote';
import { X } from '@/lib/icons';
import { type Moment, type Read, type Signer, age, fmtDay, fmtWhen, holds, moments, momentsFromRow } from './model';
import { DocPreview, Marks, Track, folderOf, titleOf, type FolderPick } from './SignrHub';
import { LiveWatch } from '@/components/signr-live/LiveWatch';
import { ChangeRequests, asksFrom, type Ask } from '@/components/signr-live/ChangeRequests';
import '@/components/signr-live/signr-flow.css';
const ContractFieldsDialog = React.lazy(() => import('@/components/PdfFieldDialogs').then((m) => ({ default: m.ContractFieldsDialog })));

type Props = {
  c: ContractRow; r: Read; party: string; kind: string; signers: Signer[]; wsId: number | null; canWrite: boolean; now: number;
  nameOf: (id: string | null) => string; onClose: () => void; onChanged: (c?: ContractRow) => void; onFollow: (k: 'amendment' | 'termination') => void;
  /** The workspace's contract folders, and filing this contract into one (null takes it out). */
  folders: FolderPick[]; onFile: (folderId: number | null) => Promise<{ ok: boolean; text: string }>;
};

export function SignrDetail({ c: start, r, party, kind, signers, wsId, canWrite, now, nameOf, onClose, onChanged, onFollow, folders, onFile }: Props) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { confirm, confirmReason } = useConfirm();
  const [c, setC] = useState(start);
  const [busy, setBusy] = useState<string | null>(null);
  const [links, setLinks] = useState<SignerLink[] | null>(null);
  const [fields, setFields] = useState(false);
  const [rev, setRev] = useState(0);
  // The detail covers the shell's toasts, so it says things in its own bar.
  const [msg, setMsg] = useState<{ n: number; text: string } | null>(null);
  // Stable: child panels list it in effect deps (ChangeRequests), so a new one each render loops.
  const say = useCallback((text: string) => setMsg((m) => ({ n: (m?.n ?? 0) + 1, text })), []);
  const [line, setLine] = useState<Moment[] | null>(null);
  // Watch the signer live, and the changes they asked for (components/signr-live).
  const [watch, setWatch] = useState(false);
  const [asksOpen, setAsksOpen] = useState(false);
  const [openAsks, setOpenAsks] = useState(0);
  // Escape closes the detail only when nothing is open on top of it (the field editor, Watch live, change requests).
  useFocusTrap(ref, () => { if (!fields && !watch && !asksOpen) onClose(); });
  useEffect(() => {
    let live = true;
    // Sample desk: the waiting purchase agreement shows a signer's change requests.
    if (!wsId || c.provider !== 'clozr') { queueMicrotask(() => { if (live) { setLine(momentsFromRow(c, signers)); setOpenAsks(!wsId && ['sent', 'viewed'].includes(c.status) && c.kind === 'psa' ? 3 : 0); } }); return () => { live = false; }; }
    void docsPlus<Parameters<typeof moments>[0] & { comments?: Ask[] }>(wsId, 'timeline', { contract_id: c.id }).then((res) => {
      if (!live) return;
      setLine(res.ok ? moments(res.data, c.has_offline_signers) : momentsFromRow(c, signers));
      setOpenAsks(res.ok ? asksFrom(res.data.comments ?? []).filter((x) => !x.ask.resolved_at).length : 0);
    });
    return () => { live = false; };
  }, [c, wsId, signers, rev]);

  const t = titleOf(c);
  const draft = ['draft', 'uploaded', 'error'].includes(c.status);
  const done = ['completed', 'voided', 'declined', 'rejected'].includes(c.status);
  const out = ['sent', 'viewed'].includes(c.status);
  const pdf = isPdfContract(c);
  const mine = signers.filter((s) => s.contract_id === c.id);
  const changed = (next?: ContractRow) => { if (next) setC(next); setRev((x) => x + 1); onChanged(next); };

  async function act(k: string) {
    if (!wsId) return say('This is the demo desk. Sign in to act on real contracts.');
    setBusy(k);
    try {
      if (k === 'send') { const x = await sendClozr(wsId, c.id); if (!x.ok) return say(x.message); setLinks(x.data.signers); say(x.data.awaiting_approval ? 'Sent to the approver first' : 'Sent for signature'); return changed(x.data.contract); }
      if (k === 'remind') { const x = await remindClozr(wsId, c.id); if (!x.ok) return say(x.message); return say(x.data.emailed || x.data.texted ? `Reminder sent to ${x.data.pending} signer${x.data.pending === 1 ? '' : 's'}` : 'No email provider set. Copy the link and text it.'); }
      if (k === 'links') { if (links) return setLinks(null); const x = await signerLinks(wsId, c.id); if (!x.ok) return say(x.message); return setLinks(x.data.signers); }
      if (k === 'pdf') { const x = await clozrPdfUrl(wsId, c.id); if (!x.ok) return say(x.message); window.open(x.data.url, '_blank', 'noopener'); return; }
      if (k === 'void') {
        const why = await confirmReason({ title: `Void ${t.addr}?`, body: 'The signing links stop working and everyone on it is emailed that it was voided.', reasonLabel: 'Reason (optional)', confirmLabel: 'Void document', tone: 'danger' });
        if (why === null) return;
        const x = await docsPlus<{ emailed: number }>(wsId, 'void', { contract_id: c.id, reason: why.trim() || null }); if (!x.ok) return say(x.message);
        say('Voided'); return changed({ ...c, status: 'voided' });
      }
      if (k === 'extend') {
        const d = await confirmReason({ title: c.status === 'expired' ? 'Revive it for how many days?' : 'Extend the deadline by how many days?', body: 'Signers keep their links.', reasonLabel: 'Days', placeholder: '14', confirmLabel: c.status === 'expired' ? 'Revive' : 'Extend' });
        if (d === null) return;
        const x = await docsPlus<{ expires_at: string }>(wsId, 'extend_expiry', { contract_id: c.id, days: Number(d) || 14 }); if (!x.ok) return say(x.message);
        say(`Signable until ${fmtDay(x.data.expires_at)}`); return changed({ ...c, expires_at: x.data.expires_at, status: c.status === 'expired' ? 'sent' : c.status });
      }
      if (k === 'correct') {
        if (!(await confirm({ title: 'Edit and resend?', body: 'Signatures already given are cleared, the old links stop working, and it goes back to a draft to fix and send again.', confirmLabel: 'Back to draft', tone: 'danger' }))) return;
        const x = await docsPlus<{ revision: number }>(wsId, 'correct', { contract_id: c.id }); if (!x.ok) return say(x.message);
        say(`Back to a draft (revision ${x.data.revision}). Fix it, then send.`);
        changed({ ...c, status: 'draft' });
        if (pdf) setFields(true);
        return;
      }
      if (k === 'duplicate') { const x = await docsPlus<{ contract: ContractRow }>(wsId, 'duplicate', { contract_id: c.id }); if (!x.ok) return say(x.message); say(`Copied as a draft: ${x.data.contract.name}`); onChanged(x.data.contract); return; }
      if (k === 'delete') {
        if (!(await confirm({ title: `Delete ${t.addr}?`, body: 'It leaves every list. Its audit trail is kept.', confirmLabel: 'Delete', tone: 'danger' }))) return;
        const x = await docsPlus(wsId, 'delete', { contract_id: c.id }); if (!x.ok) return say(x.message);
        onChanged(); return onClose();
      }
      if (k.startsWith('notary-')) {
        const mode = k === 'notary-wet' ? 'wet' : k === 'notary-vendor' ? 'vendor' : 'digital';
        const vendor = mode === 'vendor' ? await confirmReason({ title: 'Which notary vendor?', body: 'The vendor is noted on the contract.', reasonLabel: 'Vendor name', confirmLabel: 'Save' }) : null;
        if (mode === 'vendor' && !vendor?.trim()) return;
        const x = await setContractNotary(wsId, c.id, mode, vendor); if (!x.ok) return say(x.message);
        say(mode === 'digital' ? (x.data.emailed ? `Notary emailed (${x.data.emailed})` : x.data.note ?? 'Notary marked') : mode === 'wet' ? 'Marked for print and wet stamp' : `Vendor notary: ${vendor}`);
        return changed(x.data.contract);
      }
    } finally { setBusy(null); }
  }

  async function rename(next: string) {
    if (!wsId || !next.trim() || next.trim() === c.name) return;
    const x = await docsPlus<{ contract: ContractRow }>(wsId, 'rename', { contract_id: c.id, name: next.trim() });
    if (!x.ok) return say(x.message);
    changed(x.data.contract);
  }

  const b = (k: string, text: string, tone: '' | 'is-ink' | 'is-quiet' | 'is-bad' = 'is-quiet') => (
    <button key={k} type="button" className={`sg-btn ${tone}`} disabled={!!busy} onClick={() => void act(k)}>{busy === k ? `${text}…` : text}</button>
  );
  const first = r.next?.name?.split(' ')[0];

  return (
    <div ref={ref} className="sg sg-compose" role="dialog" aria-modal="true" aria-label={c.name}>
      {watch ? <LiveWatch workspaceId={wsId} contractId={c.id} title={t.addr} onClose={() => setWatch(false)}
        sample={r.next?.name ? { name: r.next.name, label: r.next.label ?? r.next.role, role: r.next.role, opened: !!r.next.viewed_at && !/bounce|fail/i.test(r.next.last_delivery_status ?? '') } : undefined} /> : null}
      {asksOpen ? <ChangeRequests workspaceId={wsId} contractId={c.id} title={t.addr} onClose={() => { setAsksOpen(false); setRev((x) => x + 1); }} onEdit={() => { setAsksOpen(false); void act('correct'); }} onToast={say} /> : null}
      <div className="sg-compose-top">
        <button type="button" className="sg-close" onClick={onClose} aria-label="Back to Signr"><X size={16} aria-hidden /></button>
        <input className="sg-compose-name" defaultValue={c.name} key={c.name} aria-label="Document name" readOnly={!canWrite || !wsId}
          onBlur={(e) => void rename(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
        <span key={msg?.n} role="status" aria-live="polite" className="sg-say">{msg?.text}</span>
      </div>
      <div className="sg-compose-body sg-detail-body">
        <div className="sg-canvas" aria-label="Document">
          <div className="sg-canvas-bar"><b>{t.addr}</b><span>{[kind, t.detail].filter(Boolean).join(' · ')}</span></div>
          <div style={{ width: '100%', maxWidth: '860px' }}><DocPreview c={c} wsId={wsId} party={party} signers={signers} full /></div>
        </div>
        <aside className="sg-form" aria-label="Status and actions">
          <section className="sg-form-sec">
            <Track r={r} />
            <div className="sg-meta" style={{ whiteSpace: 'normal', marginTop: 0 }}>
              {r.dead ? `Stopped: ${c.status}` : r.view === 'done' ? `${c.has_offline_signers ? 'Signed in Signr' : 'Fully signed'} ${fmtWhen(c.completed_at)}` : r.since ? <>With <b style={{ color: 'var(--sg-ink)' }}>{r.on}</b> for {age(now - r.since)}</> : 'Not sent yet'}
              {c.expires_at && out ? ` · expires ${fmtDay(c.expires_at)}` : ''}{c.needs_notary ? ` · notary: ${c.notary_status || c.notary_mode}` : ''}
            </div>
            {r.bounced ? <div className="sg-note" data-tone="bad">{r.next?.name ?? 'A signer'} never got the link. Fix their email or phone under Recipients, then resend.</div> : null}
            {c.status === 'error' ? <div className="sg-note" data-tone="bad">{(c.last_event as { error?: string } | null)?.error ?? 'Generating the document failed.'}</div> : null}
            {canWrite ? (
              <div className="sg-pane-actions">
                {draft && pdf ? <button type="button" className="sg-btn is-ink" onClick={() => (wsId ? setFields(true) : say('Sign in to open the draft.'))}>Edit draft</button> : null}
                {draft && !pdf ? b('send', 'Send for signature', 'is-ink') : null}
                {out ? b('remind', `Remind ${first ?? 'signers'}`, 'is-ink') : null}
                {out ? <button type="button" className="sg-btn is-quiet" onClick={() => setWatch(true)}><i className="sg-live-dot" aria-hidden="true" />Watch {first ?? 'signers'} live</button> : null}
                {openAsks ? <button type="button" className="sg-btn is-bad" onClick={() => setAsksOpen(true)}>{openAsks} change{openAsks === 1 ? '' : 's'} asked</button> : null}
                {r.view === 'done' ? b('pdf', 'Download signed PDF', 'is-ink') : null}
                {r.view === 'done' ? <button type="button" className="sg-btn is-quiet" onClick={() => onFollow('amendment')}>Amend</button> : null}
                {r.view === 'done' ? <button type="button" className="sg-btn is-quiet" onClick={() => onFollow('termination')}>Terminate</button> : null}
                {c.provider === 'clozr' && !draft ? b('links', links ? 'Hide links' : 'Signing links') : null}
                {!pdf && r.view !== 'done' && !draft ? b('pdf', 'PDF') : null}
                {['sent', 'viewed', 'expired'].includes(c.status) ? b('extend', c.status === 'expired' ? 'Revive' : 'Extend') : null}
                {['sent', 'viewed', 'declined', 'expired', 'awaiting_approval'].includes(c.status) ? b('correct', 'Edit and resend') : null}
                {b('duplicate', 'Duplicate')}
                {!done && !draft ? b('void', 'Void', 'is-bad') : null}
                {['draft', 'voided', 'declined', 'expired'].includes(c.status) ? b('delete', 'Delete', 'is-bad') : null}
                {wsId && folders.length ? (
                  <select className="sg-select" value={folderOf(c) ?? ''} aria-label="Move to folder" disabled={!!busy}
                    onChange={(e) => { const id = e.target.value ? Number(e.target.value) : null; void onFile(id).then((x) => { say(x.text); if (x.ok) setC((v) => ({ ...v, folder_id: id } as ContractRow)); }); }}>
                    <option value="">No folder</option>
                    {folders.map((f) => <option key={f.id} value={f.id}>{'\u00a0\u00a0'.repeat(f.depth)}{f.name}</option>)}
                  </select>
                ) : null}
                <select className="sg-select" value="" aria-label="Notary" disabled={!!busy} onChange={(e) => { if (e.target.value) void act(e.target.value); }}>
                  <option value="">Notary…</option>
                  <option value="notary-digital">Email in-house notary</option>
                  <option value="notary-wet">Print and wet stamp</option>
                  <option value="notary-vendor">Outside vendor</option>
                </select>
              </div>
            ) : null}
          </section>
          <section className="sg-form-sec">
            <h2>Signers <Marks c={c} signers={signers} /></h2>
            {mine.filter(holds).map((s) => {
              const lk = links?.find((x) => x.role === s.role);
              const bounced = ['bounced', 'failed', 'complained'].includes(s.last_delivery_status ?? '') && !s.signed_at;
              return (
                <div key={s.role} className="sg-signer">
                  <i className="sg-mark" data-s={s.status} />
                  <div style={{ minWidth: 0 }}><b>{s.name || 'Not picked yet'}</b> <span style={{ display: 'inline' }}>{s.label}</span>
                    <span>{bounced ? <b style={{ color: 'var(--sg-bad)', fontWeight: 600 }}>Link bounced{s.email ? ` to ${s.email}` : ''}</b> : s.signed_at ? `Signed ${fmtWhen(s.signed_at)}` : s.viewed_at ? `Opened ${fmtWhen(s.viewed_at)}${s.view_seconds ? `, ${Math.max(1, Math.round(s.view_seconds / 60))} min reading` : ''}` : c.sent_at ? 'Not opened yet' : 'Not sent'}</span>
                    {lk && s.status !== 'signed' ? <button type="button" className="sg-link" onClick={() => void navigator.clipboard?.writeText(lk.url).then(() => say(`Link for ${s.name || s.label} copied`))}>Copy {s.name?.split(' ')[0] ?? 'their'} link</button> : null}
                  </div>
                </div>
              );
            })}
            {wsId && c.provider === 'clozr' ? <RecipientsPanel workspaceId={wsId} contract={c} canWrite={canWrite} onToast={say} onChanged={() => changed()} /> : null}
          </section>
          {wsId ? <ContractRequestNote workspaceId={wsId} contractId={c.id} nameOf={nameOf} /> : null}
          {c.pdf_path || c.status === 'completed' ? (
            <section className="sg-form-sec"><h2>Terms</h2><ContractTermsPanel contract={c} canWrite={canWrite} onToast={say} onChanged={() => changed()} /></section>
          ) : null}
          <section className="sg-form-sec">
            <h2>Activity</h2>
            {!line ? <div className="sg-meta">Loading the activity…</div> : (
              <ol className="sg-moments">
                {line.map((m) => (
                  <li key={m.id} className="sg-moment" data-tone={m.tone}>
                    <i aria-hidden />
                    <div><b>{m.what}</b>{m.who || m.detail ? <span>{[m.who, m.detail].filter(Boolean).join(' · ')}</span> : null}<time dateTime={m.at}>{fmtWhen(m.at)}</time></div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </aside>
      </div>
      {fields && wsId ? (
        <React.Suspense fallback={null}>
          <ContractFieldsDialog workspaceId={wsId} contract={c} onToast={say} onClose={() => { setFields(false); changed(); }} />
        </React.Suspense>
      ) : null}
    </div>
  );
}
