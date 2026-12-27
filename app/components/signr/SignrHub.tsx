// Signr: every contract in the workspace on one screen. A black rail of views
// (what needs you, what is out, what is signed), a list where every row carries
// the same five-stage track and a waiting counter, a timeline of the same rows
// by day, and a live preview with the document and its activity on the right.
// New documents open the composer (SignrComposer), never a stack of dialogs.
'use client';

import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { type ContractRow, type DocFolder, KIND_LABELS, clozrPdfUrl, contractFolders, docsPlus, fileContract, folderOp, listAllContracts, listSigners, remindClozr, sendClozr, signerLinks } from '@/lib/contracts';
import { folderAndBelow, folderTree } from '@/supabase/functions/_shared/doc-library';
import type { ClozrView } from '@/app/clozr/view';
import { requestedContracts } from '@/lib/contract-request-api';
import { setPendingContract, useRequestStore } from '@/lib/contract-request-store';
import { useConfirm } from '@/components/ds/Confirm';
import { SignrIcon } from '@/components/ds/SignrIcon';
import { TemplateLibrary } from '@/components/TemplateLibrary';
import { BulkSendPanel, DocsReports, FormLinksPanel } from '@/components/DocsTools';
import { ExtractedTermsView } from '@/components/ContractTerms';
import { DealSummaryList } from '@/app/components/record/DealSmartSummary';
import { DemoRequests } from '@/components/contract-request/ContractRequestNote';
import { TextPaper } from '@/components/TemplateGallery';
import { PdfPageCanvas, usePdf, useWidth } from '@/components/PdfPages';
import { X } from '@/lib/icons';
import { STAGES, VIEWS, SHORT_KIND, isDraft, type Moment, type Read, type Signer, type View, age, expiringSoon, fmtDay, fmtWhen, holds, moments, momentsFromRow, readContract, waitWord } from './model';
import { demoBody, demoDesk } from './demo';
import { SignrComposer, type ComposeStart } from './SignrComposer';
import { SignrDetail } from './SignrDetail';
const FillDownloadDialog = React.lazy(() => import('@/components/PdfFieldDialogs').then((m) => ({ default: m.FillDownloadDialog })));

type Tool = 'templates' | 'requests' | 'bulk' | 'forms' | 'terms' | 'summaries' | 'reports';
const TOOLS: { id: Tool; label: string; write?: boolean }[] = [
  { id: 'templates', label: 'Templates' },
  { id: 'requests', label: 'Requests from calls' },
  { id: 'bulk', label: 'Bulk send', write: true },
  { id: 'forms', label: 'Form links', write: true },
  { id: 'terms', label: 'Extracted terms' },
  { id: 'summaries', label: 'Deal summaries' },
  { id: 'reports', label: 'Reports' },
];
const DAY = 864e5;
const URL_KEYS = ['view', 'kind', 'q', 'layout', 'folder'];
const kindLabel = (k: string) => KIND_LABELS[k as keyof typeof KIND_LABELS] ?? k;
/** "Amendment · close date to Dec 12 · 1502 Hackberry St": the address leads, the change follows in sentence case. */
export function titleOf(c: ContractRow) {
  const parts = c.name.split(' · ').map((x) => x.trim()).filter(Boolean);
  const addr = [...parts].reverse().find((x) => /^\d/.test(x)) ?? parts[parts.length - 1] ?? c.name;
  const rest = parts.filter((x) => x !== addr && x.toLowerCase() !== kindLabel(c.kind).toLowerCase() && !/^(purchase agreement|cash offer|seller disclosure)$/i.test(x));
  const detail = rest.join(' · ');
  return { addr, detail: detail ? detail.charAt(0).toUpperCase() + detail.slice(1) : '' };
}
const personOf = (party: string, addr: string) => party.split(' · ').filter((x) => x !== addr).join(' · ');
export const folderOf = (c: ContractRow) => (c as ContractRow & { folder_id?: number | null }).folder_id ?? null;
const PROVIDER: Record<string, string> = { pandadoc: 'PandaDoc', docusign: 'DocuSign' };
export type FolderPick = { id: number; name: string; depth: number; path: string };
const subscribeWide = (cb: () => void) => { const m = window.matchMedia('(min-width: 1280px)'); m.addEventListener('change', cb); return () => m.removeEventListener('change', cb); };
const useWide = () => useSyncExternalStore(subscribeWide, () => window.matchMedia('(min-width: 1280px)').matches, () => true);

export type SignrTool = Tool | 'fill';
export function SignrHub({ V, onClose, railFooter, hideTools = [] }: {
  V: ClozrView; onClose?: () => void;
  /** Standalone Signr: shown at the bottom of the rail (account, plan). */
  railFooter?: React.ReactNode;
  /** Tools a host has no use for (standalone Signr hides Requests from calls and Deal summaries). */
  hideTools?: SignrTool[];
}) {
  const ids = V.liveIds;
  const wsId = ids?.workspaceId ?? null;
  const canWrite = !wsId || !!ids?.canWrite;
  const wide = useWide();
  const { confirm, confirmReason } = useConfirm();
  const [rows, setRows] = useState<ContractRow[] | null>(null);
  /** The first paint of the desk: tracks fill in like ink, once. */
  const [inking, setInking] = useState(true);
  const loaded = rows !== null;
  useEffect(() => { if (!loaded) return; const t = window.setTimeout(() => setInking(false), 1400); return () => window.clearTimeout(t); }, [loaded]);
  const [signers, setSigners] = useState<Signer[]>([]);
  const [partyText, setPartyText] = useState<Map<number, string>>(new Map());
  const [requested, setRequested] = useState<Map<number, { requestedBy: string | null; status: string }>>(new Map());
  const [folders, setFolders] = useState<DocFolder[]>([]);
  const [now, setNow] = useState(0);
  const [rev, setRev] = useState(0);
  // View, filters and layout live in the address (?view=waiting&kind=amendment), so a filtered desk can be linked and comes back on reload.
  const [url0] = useState(() => (onClose || typeof window === 'undefined' ? new URLSearchParams() : new URLSearchParams(window.location.search)));
  const [view, setView] = useState<View>(() => (VIEWS.some((v) => v.id === url0.get('view')) ? url0.get('view') as View : 'needs'));
  const [kind, setKind] = useState<string>(() => url0.get('kind') ?? 'all');
  const [q, setQ] = useState(() => url0.get('q') ?? '');
  const [folderSel, setFolderSel] = useState<'all' | 'none' | number>(() => (url0.get('folder') === 'none' ? 'none' : Number(url0.get('folder')) > 0 ? Number(url0.get('folder')) : 'all'));
  const [mode, setMode] = useState<'list' | 'timeline'>(() => (url0.get('layout') === 'timeline' ? 'timeline' : 'list'));
  useEffect(() => {
    if (onClose) return;
    const u = new URL(window.location.href);
    const put = (k: string, v: string, none: string) => (v && v !== none ? u.searchParams.set(k, v) : u.searchParams.delete(k));
    put('view', view, 'needs'); put('kind', kind, 'all'); put('q', q.trim(), ''); put('layout', mode, 'list'); put('folder', String(folderSel), 'all');
    if (u.search !== window.location.search) window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  }, [onClose, view, kind, q, mode, folderSel]);
  // Leaving Signr: the next screen's address gets none of these.
  useEffect(() => () => {
    if (onClose) return;
    const u = new URL(window.location.href);
    for (const k of URL_KEYS) u.searchParams.delete(k);
    window.history.replaceState(window.history.state, '', u.pathname + u.search + u.hash);
  }, [onClose]);
  const [picked, setPicked] = useState<number | null>(null);
  const [compose, setCompose] = useState<ComposeStart | null>(null);
  /** The contract open in the full detail view. */
  const [detail, setDetail] = useState<number | null>(null);
  const [filling, setFilling] = useState(false);
  const routedTab = V.contractsTab as Tool | 'contracts' | null;
  const [ownTool, setOwnTool] = useState<Tool | null>(null);
  const tool: Tool | null = onClose ? ownTool : routedTab && routedTab !== 'contracts' ? (routedTab as Tool) : null;
  const setTool = (t: Tool | null) => (onClose ? setOwnTool(t) : V.setContractsTab(t));
  const { pending } = useRequestStore();
  const pendingId = typeof pending === 'number' ? pending : null;
  const dir = useMemo(() => V.contractDirectory(), [V]);

  // Load: the workspace's contracts and signers, or the demo desk.
  useEffect(() => {
    let live = true;
    if (!wsId) {
      const t = Date.now();
      const d = demoDesk(t);
      queueMicrotask(() => { if (!live) return; setNow(t); setRows(d.docs.map((x) => x.row)); setSigners(d.signers); setPartyText(new Map(d.docs.map((x) => [x.row.id, x.party]))); });
      return () => { live = false; };
    }
    void listAllContracts(wsId).then(async (r) => {
      if (!live) return;
      setRows(r); setNow(Date.now());
      const s = await listSigners(wsId, r.filter((c) => c.provider === 'clozr').map((c) => c.id));
      if (live) setSigners(s);
      const req = await requestedContracts(wsId);
      if (live) setRequested(req);
    });
    void contractFolders(wsId).then((r) => { if (live && r.ok) setFolders(r.data.folders); });
    return () => { live = false; };
  }, [wsId, rev, pendingId]);

  // Live: a signer opening or signing moves a document between Needs you and Waiting on others without a reload.
  useEffect(() => {
    if (!wsId) return;
    const tick = () => { if (!document.hidden) setRev((x) => x + 1); };
    const t = window.setInterval(tick, 20_000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => { window.clearInterval(t); window.removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, [wsId]);

  // Who each contract is with, from the CRM the shell already loaded.
  const sellerById = useMemo(() => new Map(dir.sellers.map((s) => [s.id, s])), [dir]);
  const sellerByDeal = useMemo(() => new Map(dir.sellers.filter((s) => s.dealId).map((s) => [s.dealId as number, s])), [dir]);
  const buyerById = useMemo(() => new Map(dir.buyers.map((b) => [b.id, b])), [dir]);
  const partyOf = (c: ContractRow) => {
    if (partyText.has(c.id)) return { label: partyText.get(c.id)!, s: undefined, b: undefined };
    const s = (c.seller_id ? sellerById.get(c.seller_id) : undefined) ?? (c.deal_id ? sellerByDeal.get(c.deal_id) : undefined);
    const b = c.buyer_id ? buyerById.get(c.buyer_id) : undefined;
    return { s, b, label: [s?.name, s?.addr, b ? b.company || b.name : null].filter(Boolean).join(' · ') };
  };

  const reads = useMemo(() => new Map((rows ?? []).map((c) => [c.id, readContract(c, signers)])), [rows, signers]);
  const tree = useMemo(() => folderTree(folders), [folders]);
  const inView = (c: ContractRow, v: View) => v === 'all' || (v === 'soon' ? expiringSoon(c, now) : v === 'drafts' ? isDraft(c) : reads.get(c.id)?.view === v);
  const counts = useMemo(() => {
    const m: Record<View, number> = { needs: 0, drafts: 0, waiting: 0, soon: 0, done: 0, closed: 0, all: 0 };
    for (const c of rows ?? []) { m.all++; const v = reads.get(c.id)?.view; if (v) m[v]++; if (expiringSoon(c, now)) m.soon++; if (isDraft(c)) m.drafts++; }
    return m;
  }, [rows, reads, now]);
  const inFolder = (c: ContractRow) => {
    const f = folderOf(c);
    if (folderSel === 'all') return true;
    if (folderSel === 'none') return f == null || !tree.some((x) => x.id === f);
    return f != null && folderAndBelow(folders, folderSel).has(f);
  };
  const reloadFolders = async () => { if (!wsId) return; const r = await contractFolders(wsId); if (r.ok) setFolders(r.data.folders); };
  async function folderAction(op: 'create' | 'rename' | 'delete') {
    if (!wsId) return toast('This is the demo desk. Sign in to make folders.');
    const cur = typeof folderSel === 'number' ? tree.find((f) => f.id === folderSel) : undefined;
    if (op === 'create') {
      const name = await confirmReason({ title: cur ? `New folder inside ${cur.path}` : 'New folder', reasonLabel: 'Folder name', confirmLabel: 'Create folder' });
      if (!name?.trim()) return;
      const r = await folderOp(wsId, 'contracts', 'create', { name: name.trim(), parent_id: cur?.id ?? null });
      if (!r.ok) return toast(r.message);
    } else if (cur && op === 'rename') {
      const name = await confirmReason({ title: `Rename ${cur.name}`, reasonLabel: 'New name', placeholder: cur.name, confirmLabel: 'Rename' });
      if (!name?.trim() || name.trim() === cur.name) return;
      const r = await folderOp(wsId, 'contracts', 'rename', { id: cur.id, name: name.trim() });
      if (!r.ok) return toast(r.message);
    } else if (cur && op === 'delete') {
      if (!(await confirm({ title: `Delete the folder ${cur.path}?`, body: 'Its contracts move up a level; none are deleted.', confirmLabel: 'Delete folder', tone: 'danger' }))) return;
      const r = await folderOp(wsId, 'contracts', 'delete', { id: cur.id });
      if (!r.ok) return toast(r.message);
      setFolderSel(cur.parent_id ?? 'all');
      setRev((x) => x + 1);
    }
    await reloadFolders();
  }
  /** File a contract (null takes it out of its folder); says what happened for the caller to show. */
  async function file(c: ContractRow, folderId: number | null): Promise<{ ok: boolean; text: string }> {
    if (!wsId) return { ok: false, text: 'This is the demo desk. Sign in to file documents.' };
    const r = await fileContract(wsId, c.id, folderId);
    if (!r.ok) return { ok: false, text: r.message };
    setRows((xs) => (xs ?? []).map((x) => (x.id === c.id ? ({ ...x, folder_id: folderId } as ContractRow) : x)));
    return { ok: true, text: folderId ? `Filed in ${tree.find((f) => f.id === folderId)?.path ?? 'folder'}` : 'Taken out of its folder' };
  }
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean);
  const base = (rows ?? []).filter((c) => inView(c, view)
    && inFolder(c)
    && terms.every((t) => `${c.name} ${kindLabel(c.kind)} ${partyOf(c).label}`.toLowerCase().includes(t)));
  const kinds = [...new Set(base.map((c) => c.kind))].sort();
  const shown = base.filter((c) => kind === 'all' || c.kind === kind)
    .sort((a, b) => {
      const ra = reads.get(a.id)!, rb = reads.get(b.id)!;
      // Out the longest first while work is open; newest first once it is done.
      if (view === 'soon') return Date.parse(a.expires_at ?? '') - Date.parse(b.expires_at ?? '');
      if (view === 'needs' || view === 'waiting') return (ra.since ?? now) - (rb.since ?? now);
      return Date.parse(b.updated_at) - Date.parse(a.updated_at);
    });

  // The routed contract (/app/contracts/k123), a draft a request just made, or the first row on a wide screen.
  const routed = !onClose && V.contractId?.startsWith('k') ? Number(V.contractId.slice(1)) : null;
  const want = pendingId ?? routed ?? picked;
  // A link to a contract this workspace does not have (not one picked here, which may still be loading): say so, never open another.
  const lost = routed != null && routed !== picked && pendingId == null && loaded && !rows.some((c) => c.id === routed);
  const sel = (want != null ? rows?.find((c) => c.id === want) : null) ?? (!lost && wide && mode === 'list' ? shown[0] : null) ?? null;
  const showToast = V.showToast, setContractId = V.setContractId;
  useEffect(() => {
    if (!lost) return;
    setContractId(null);
    setPendingContract(null);
    showToast('That contract isn’t in this workspace');
  }, [lost, setContractId, showToast]);
  // A draft a dialer request just made: show it in its view (during render, guarded), then clear the request.
  const pendingRead = pendingId != null ? reads.get(pendingId) : undefined;
  if (pendingRead && picked !== pendingId) {
    setPicked(pendingId);
    if (view !== 'all' && pendingRead.view !== view) setView(pendingRead.view);
  }
  useEffect(() => { if (pendingRead && picked === pendingId) setPendingContract(null); }, [pendingRead, picked, pendingId]);
  const pick = (id: number | null) => { setPicked(id); if (!onClose) V.setContractId(id == null ? null : 'k' + id); };

  const openFull = (c: ContractRow) => setDetail(c.id);
  const follow = (c: ContractRow, k: 'amendment' | 'termination') => {
    const p = partyOf(c);
    setCompose({ party: { sellerId: c.seller_id ?? p.s?.id ?? null, dealId: c.deal_id ?? p.s?.dealId ?? null, buyerId: c.buyer_id ?? null, title: p.label || c.name, seller: p.s, buyer: p.b }, kind: k });
  };
  const toast = V.showToast;
  const [busy, setBusy] = useState<string | null>(null);
  async function act(kind: 'send' | 'remind' | 'links' | 'pdf' | 'void' | 'duplicate', c: ContractRow) {
    if (!wsId) return toast('This is the demo desk. Sign in to send, remind or void.');
    setBusy(kind);
    try { await actNow(kind, c); } finally { setBusy(null); }
  }
  async function actNow(kind: 'send' | 'remind' | 'links' | 'pdf' | 'void' | 'duplicate', c: ContractRow) {
    if (!wsId) return;
    if (kind === 'send') { const r = await sendClozr(wsId, c.id); if (!r.ok) return toast(r.message); toast(r.data.awaiting_approval ? 'Sent to the approver first' : 'Sent for signature'); }
    if (kind === 'remind') { const r = await remindClozr(wsId, c.id); if (!r.ok) return toast(r.message); toast(r.data.emailed || r.data.texted ? `Reminder sent to ${r.data.pending} signer${r.data.pending === 1 ? '' : 's'}` : 'No email provider set. Copy the link and text it.'); return; }
    if (kind === 'links') {
      // Start the clipboard write inside the click, before any await (Safari drops it after one); the text follows when the links arrive.
      const got = signerLinks(wsId, c.id);
      const textOf = got.then((r) => (r.ok ? r.data.signers.filter((s) => s.status !== 'signed' && s.recipient_type !== 'cc').map((s) => `${s.name || s.label}: ${s.url}`).join('\n') : ''));
      const blob = textOf.then((t) => (t ? new Blob([t], { type: 'text/plain' }) : Promise.reject(new Error('nothing to copy'))));
      const copied = (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write
        ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
        : blob.then((x) => x.text()).then((t) => navigator.clipboard?.writeText(t))).then(() => true, () => false);
      const r = await got; if (!r.ok) return toast(r.message);
      const text = await textOf;
      if (!text) return toast('Everyone has signed');
      return toast((await copied) ? 'Signing links copied' : 'Could not copy the links. Open the document to copy each one.');
    }
    if (kind === 'pdf') { const r = await clozrPdfUrl(wsId, c.id); if (!r.ok) return toast(r.message); window.open(r.data.url, '_blank', 'noopener'); return; }
    if (kind === 'void') {
      const why = await confirmReason({ title: `Void ${c.name}?`, body: 'The signing links stop working and everyone on it is emailed that it was voided.', reasonLabel: 'Reason (optional)', confirmLabel: 'Void document', tone: 'danger' });
      if (why === null) return;
      const r = await docsPlus<{ emailed: number }>(wsId, 'void', { contract_id: c.id, reason: why.trim() || null }); if (!r.ok) return toast(r.message);
      toast('Voided');
    }
    if (kind === 'duplicate') { const r = await docsPlus<{ contract: ContractRow }>(wsId, 'duplicate', { contract_id: c.id }); if (!r.ok) return toast(r.message); toast('Copied as a new draft'); pick(r.data.contract.id); setView('drafts'); }
    setRev((x) => x + 1);
  }

  // Keyboard: up and down walk the list, Enter opens the full card, N starts a new document.
  const onKeys = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, select, textarea')) return;
    const i = sel ? shown.findIndex((c) => c.id === sel.id) : -1;
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); const n = shown[Math.min(shown.length - 1, i + 1)]; if (n) pick(n.id); }
    else if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); const n = shown[Math.max(0, i - 1)]; if (n) pick(n.id); }
    else if (e.key === 'Enter' && sel) { e.preventDefault(); openFull(sel); }
    else if (e.key === 'n' && canWrite) { e.preventDefault(); setCompose({}); }
    else if (e.key === 'Escape' && sel && !wide) pick(null);
  };

  const rail = (
    <nav className="sg-rail" aria-label="Signr">
      <div className="sg-brand"><SignrIcon size={28} />Signr{onClose ? <button type="button" className="sg-close" onClick={onClose} aria-label="Close Signr" style={{ marginLeft: 'auto', background: 'transparent', color: 'inherit', borderColor: 'rgba(255,255,255,.25)' }}><X size={16} aria-hidden /></button> : null}</div>
      {canWrite ? <button type="button" className="sg-btn is-ink is-wide sg-new" onClick={() => setCompose({})} title="New document (N)">New document</button> : null}
      {VIEWS.map((v) => (
        <button key={v.id} type="button" className="sg-rail-btn" aria-current={!tool && view === v.id} data-hot={v.id === 'needs' && counts.needs ? '1' : '0'} onClick={() => { setTool(null); setView(v.id); setKind('all'); }}>
          {v.label}<b>{rows ? counts[v.id] : ''}</b>
        </button>
      ))}
      <div className="sg-rail-sep" />
      <div className="sg-rail-tools">
        {TOOLS.filter((t) => (!t.write || canWrite) && !hideTools.includes(t.id)).map((t) => (
          <button key={t.id} type="button" className="sg-rail-btn" aria-current={tool === t.id} onClick={() => setTool(t.id)}>
            {t.label}{t.id === 'requests' && requested.size ? <b>{requested.size}</b> : null}
          </button>
        ))}
        {wsId && canWrite && !hideTools.includes('fill') ? <button type="button" className="sg-rail-btn" onClick={() => setFilling(true)} title="Type on a PDF and download it. Nothing is sent for signature.">Fill and download a PDF</button> : null}
      </div>
      {railFooter ? <div className="sg-rail-foot">{railFooter}</div> : null}
    </nav>
  );

  const title = VIEWS.find((v) => v.id === view)!.label;
  const head = (
    <div className="sg-head">
      <div className="sg-title">
        <h1>{title}</h1>
        <span>{rows ? `${shown.length} document${shown.length === 1 ? '' : 's'}` : 'Loading…'}</span>
        <span className="sg-seg" role="group" aria-label="Layout">
          <button type="button" aria-pressed={mode === 'list'} onClick={() => setMode('list')}>List</button>
          <button type="button" aria-pressed={mode === 'timeline'} onClick={() => setMode('timeline')}>Timeline</button>
        </span>
      </div>
      <div className="sg-filters">
        <button type="button" className="sg-chip" aria-pressed={kind === 'all'} onClick={() => setKind('all')}>All {base.length}</button>
        {kinds.map((k) => <button key={k} type="button" className="sg-chip" aria-pressed={kind === k} onClick={() => setKind(kind === k ? 'all' : k)}>{kindLabel(k)} {base.filter((c) => c.kind === k).length}</button>)}
        <input type="search" className="sg-search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search address, seller, buyer…" aria-label="Search documents" />
        {tree.length ? (
          <select className="sg-select" value={String(folderSel)} onChange={(e) => setFolderSel(e.target.value === 'all' || e.target.value === 'none' ? e.target.value : Number(e.target.value))} aria-label="Folder">
            <option value="all">All folders</option>
            <option value="none">Not in a folder</option>
            {tree.map((f) => <option key={f.id} value={f.id}>{'  '.repeat(f.depth)}{f.name}</option>)}
          </select>
        ) : null}
        {wsId && canWrite ? <button type="button" className="sg-btn is-quiet is-sm" onClick={() => void folderAction('create')}>+ Folder</button> : null}
        {wsId && canWrite && typeof folderSel === 'number' ? <button type="button" className="sg-btn is-quiet is-sm" onClick={() => void folderAction('rename')}>Rename</button> : null}
        {wsId && canWrite && typeof folderSel === 'number' ? <button type="button" className="sg-btn is-bad is-sm" onClick={() => void folderAction('delete')}>Delete folder</button> : null}
      </div>
    </div>
  );

  const empty = !rows ? null : (
    <div className="sg-empty">
      <b>{rows.length ? (terms.length || kind !== 'all' || folderSel !== 'all' ? 'Nothing matches those filters' : view === 'needs' ? 'Nothing needs you right now' : view === 'drafts' ? 'No drafts' : view === 'soon' ? 'Nothing expires in the next 3 days' : `No documents ${view === 'waiting' ? 'out for signature' : 'here'}`) : 'No documents yet'}</b>
      <span>{rows.length ? (terms.length || kind !== 'all' || folderSel !== 'all' ? 'Clear the search or pick All.' : view === 'soon' ? 'Unsigned documents show here 3 days before their link expires.' : view === 'drafts' ? 'Anything saved or closed before it is sent is kept here, with what was typed on it.' : 'Drafts, approvals and bounced links land in Needs you.') : 'Start with a template, or drop in any PDF and place the fields.'}</span>
      {canWrite && !rows.length ? <button type="button" className="sg-btn is-ink" onClick={() => setCompose({})}>New document</button> : null}
    </div>
  );

  const list = (
    <div className="sg-scroll" tabIndex={0} onKeyDown={onKeys} aria-label={`${title}, use the arrow keys to move`}>
      {mode === 'list' ? (
        <div role="listbox" aria-label={title} className={inking ? 'sg-ink-in' : undefined}>
          <div className="sg-cols sg-grid" aria-hidden>
            <span>Document</span>
            <span className="sg-track" style={{ border: 0 }}>{STAGES.map((s) => <span key={s}>{s}</span>)}</span>
            <span>Signers</span>
            <span style={{ textAlign: 'right' }}>Waiting</span>
          </div>
          {!rows ? Array.from({ length: 6 }, (_, i) => <div key={i} className="sg-skel" />) : null}
          {shown.map((c, i) => <Row key={c.id} index={i} c={c} r={reads.get(c.id)!} party={partyOf(c).label} signers={signers} now={now} on={sel?.id === c.id} requestedBy={requested.has(c.id) ? V.requestTeam.find((m) => m.id === requested.get(c.id)?.requestedBy)?.name ?? 'a teammate' : null} onPick={() => pick(c.id)} onOpen={() => openFull(c)} />)}
        </div>
      ) : (
        <Timeline rows={shown} reads={reads} signers={signers} now={now} sel={sel?.id ?? null} partyOf={(c) => partyOf(c).label} onPick={pick} />
      )}
      {rows && !shown.length ? empty : null}
    </div>
  );

  const toolBody = tool ? (
    <div className="sg-main" style={{ borderRight: 0 }}>
      <div className="sg-head"><div className="sg-title"><h1>{TOOLS.find((t) => t.id === tool)!.label}</h1></div></div>
      <div className="sg-scroll" style={{ padding: '20px 24px', background: 'var(--sg-ground)' }}>
        {!wsId ? (tool === 'requests' ? <DemoRequests V={V} /> : <p className="sg-meta">Sign in to a workspace to use {TOOLS.find((t) => t.id === tool)!.label.toLowerCase()}.</p>)
          : tool === 'templates' ? <TemplateLibrary workspaceId={wsId} onToast={toast} onUse={canWrite ? (t) => setCompose({ templateId: t.id }) : undefined} />
          : tool === 'bulk' ? <BulkSendPanel workspaceId={wsId} onToast={toast} />
          : tool === 'forms' ? <FormLinksPanel workspaceId={wsId} onToast={toast} />
          : tool === 'reports' ? <DocsReports workspaceId={wsId} />
          : tool === 'terms' ? <ExtractedTermsView workspaceId={wsId} contracts={rows ?? []} onOpen={(c) => { setTool(null); setView('all'); pick(c.id); }} />
          : tool === 'summaries' ? <DealSummaryList workspaceId={wsId} deals={summaryDeals(rows ?? [], sellerById, sellerByDeal)} />
          : <RequestsList rows={(rows ?? []).filter((c) => requested.has(c.id))} onPick={(c) => { setTool(null); setView('all'); pick(c.id); }} />}
      </div>
    </div>
  ) : null;

  return (
    <section className="sg sg-screen" data-screen-label="Signr" data-preview={!tool && sel ? '1' : '0'} style={onClose ? { position: 'fixed', inset: 0, zIndex: 'var(--z-dialog, 72)' as unknown as number } : undefined}>
      {rail}
      {toolBody ?? (<div className="sg-main">{head}{list}</div>)}
      {!tool && sel ? (
        <Pane key={sel.id} c={sel} r={reads.get(sel.id)!} party={partyOf(sel).label} signers={signers} wsId={wsId} canWrite={canWrite} now={now}
          onClose={wide ? null : () => pick(null)} busy={busy} onAct={(k) => void act(k, sel)} onOpen={() => openFull(sel)} onFollow={(k) => follow(sel, k)} />
      ) : null}
      {compose ? (
        <SignrComposer V={V} start={compose} onClose={() => setCompose(null)} onDone={(c) => { setCompose(null); setRev((x) => x + 1); if (c) { pick(c.id); setView(isDraft(c) ? 'drafts' : c.sent_at ? 'waiting' : 'needs'); } }} />
      ) : null}
      {detail != null && rows?.some((c) => c.id === detail) ? (() => {
        const c = rows.find((x) => x.id === detail)!;
        return (
          <SignrDetail key={`detail${c.id}`} c={c} r={reads.get(c.id)!} folders={tree} onFile={(id) => file(c, id)} party={partyOf(c).label} kind={kindLabel(c.kind)} signers={signers} wsId={wsId} canWrite={canWrite} now={now}
            nameOf={(id) => V.requestTeam.find((m) => m.id === id)?.name ?? 'a teammate'}
            onClose={() => setDetail(null)}
            onChanged={(next) => { setRev((x) => x + 1); if (next && next.id !== c.id) { setDetail(null); pick(next.id); } }}
            onFollow={(k) => { setDetail(null); follow(c, k); }} />
        );
      })() : null}
      {filling && wsId ? <React.Suspense fallback={null}><FillDownloadDialog workspaceId={wsId} onClose={() => setFilling(false)} onToast={toast} /></React.Suspense> : null}
    </section>
  );
}

function summaryDeals(rows: ContractRow[], sellerById: Map<number, { dealId: number | null; addr: string; name: string }>, sellerByDeal: Map<number, { addr: string; name: string }>) {
  const seen = new Set<number>();
  const out: { dealId: number; label: string }[] = [];
  for (const c of rows) {
    const id = c.deal_id ?? (c.seller_id ? sellerById.get(c.seller_id)?.dealId : null) ?? null;
    if (id == null || seen.has(id)) continue;
    seen.add(id);
    const s = sellerByDeal.get(id);
    out.push({ dealId: id, label: [s?.addr, s?.name].filter(Boolean).join(' · ') || c.name });
    if (out.length >= 40) break;
  }
  return out;
}

function RequestsList({ rows, onPick }: { rows: ContractRow[]; onPick: (c: ContractRow) => void }) {
  if (!rows.length) return <div className="sg-empty"><b>No requests waiting</b><span>When a rep presses Request contract on a call, the draft lands here and in Needs you.</span></div>;
  return <div style={{ display: 'grid', gap: '8px', maxWidth: '720px' }}>{rows.map((c) => <button key={c.id} type="button" className="sg-tpl" onClick={() => onPick(c)}><b>{c.name}</b><small>{kindLabel(c.kind)} · drafted {fmtDay(c.created_at)}</small></button>)}</div>;
}

/** Five cells, same scale on every row: done in black, signatures in blue, the open stage hatched. */
export function Track({ r, row = 0 }: { r: Read; row?: number }) {
  return (
    <span className="sg-track" data-dead={r.dead ? '1' : '0'} style={{ '--r': Math.min(row, 10) } as React.CSSProperties} role="img" aria-label={r.dead ? 'Stopped' : `${STAGES[r.stage]}${r.stage === 3 ? `, ${r.signed} of ${r.total} signed` : ''}`}>
      {STAGES.map((s, i) => {
        // Reached: black, or blue once signatures start. Next: hatched. Stopped: dashed.
        const st = i <= r.stage ? (i >= 3 ? 'ink' : 'done') : r.dead ? 'dead' : i === r.stage + 1 ? 'now' : 'empty';
        return <i key={s} className="sg-cell" data-s={st} style={{ '--c': i } as React.CSSProperties} />;
      })}
    </span>
  );
}

export function Marks({ c, signers }: { c: ContractRow; signers: Signer[] }) {
  const mine = signers.filter((s) => s.contract_id === c.id && holds(s));
  if (!mine.length) return <span className="sg-marks"><small>None yet</small></span>;
  return (
    <span className="sg-marks" role="img" aria-label={mine.map((s) => `${s.name || s.label}: ${s.status}`).join(', ')}>
      {mine.slice(0, 4).map((s) => <i key={s.role} className="sg-mark" data-s={s.status} title={`${s.name || s.label} · ${s.status === 'viewed' ? 'opened' : s.status}`} />)}
      <small>{mine.filter((s) => s.status === 'signed').length}/{mine.length}</small>
    </span>
  );
}

function Row({ c, r, index, party, signers, now, on, requestedBy, onPick, onOpen }: { c: ContractRow; index: number; r: Read; party: string; signers: Signer[]; now: number; on: boolean; requestedBy: string | null; onPick: () => void; onOpen: () => void }) {
  const waited = r.since ? now - r.since : 0;
  const tone = r.dead ? 'quiet' : r.bounced || (r.view === 'waiting' && waited > 5 * DAY) ? 'bad' : r.view === 'waiting' && waited > 2 * DAY ? 'warn' : r.view === 'done' ? 'quiet' : '';
  const { addr, detail } = titleOf(c);
  const out = ['sent', 'viewed'].includes(c.status);
  const soon = expiringSoon(c, now);
  const meta = [detail, personOf(party, addr), PROVIDER[c.provider ?? ''], requestedBy ? `requested by ${requestedBy}` : null].filter(Boolean).join(' · ') || kindLabel(c.kind);
  const dates = [c.sent_at ? `Sent ${fmtDay(c.sent_at)}` : null, c.completed_at ? `Signed ${fmtDay(c.completed_at)}` : null].filter(Boolean).join(' · ');
  const expires = out && c.expires_at ? `Expires ${fmtDay(c.expires_at)}` : '';
  return (
    <button type="button" role="option" aria-selected={on} className="sg-row sg-grid" onClick={onPick} onDoubleClick={onOpen}>
      <span style={{ minWidth: 0 }}>
        <span className="sg-name" style={{ display: 'block' }} title={c.name}><span className="sg-kind" title={kindLabel(c.kind)}>{SHORT_KIND[c.kind] ?? 'DOC'}</span>{addr}</span>
        <span className="sg-meta" style={{ display: 'block' }} title={[meta, dates, expires].filter(Boolean).join(' · ')}>
          {[meta, dates].filter(Boolean).join(' · ')}
          {expires ? <>{' · '}<span style={soon ? { color: 'var(--sg-warn)', fontWeight: 650 } : undefined}>{expires}</span></> : null}
        </span>
      </span>
      <Track r={r} row={index} />
      <Marks c={c} signers={signers} />
      {!r.dead && r.stage < 4 ? <span className="sg-stage-now">Next step: {STAGES[r.stage + 1]}</span> : null}
      <span className="sg-wait" data-tone={tone}>
        <b>{r.view === 'done' ? fmtDay(c.completed_at) : r.since ? age(waited) : '·'}</b>
        <small>{waitWord(c, r)}</small>
      </span>
    </button>
  );
}

/** The same rows laid on days: sent to signed as a bar, opens and signatures as pins, the deadline dotted. */
function Timeline({ rows, reads, signers, now, sel, partyOf, onPick }: { rows: ContractRow[]; reads: Map<number, Read>; signers: Signer[]; now: number; sel: number | null; partyOf: (c: ContractRow) => string; onPick: (id: number) => void }) {
  // Local midnights, so each column's label is the viewer's own date (UTC days read a day off in US time zones).
  const start = new Date(now - 21 * DAY);
  const days = Array.from({ length: 29 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i).getTime());
  const day0 = days[0];
  const px = (iso: string | null | undefined) => (iso ? Math.max(0, Math.min(29, (Date.parse(iso) - day0) / DAY)) * 34 : null);
  return (
    <div className="sg-tl" role="listbox" aria-label="Timeline">
      <div className="sg-tl-head">
        <div>Document</div>
        <div className="sg-tl-days">{days.map((d) => { const dt = new Date(d); const today = now - d < DAY && now >= d; return <span key={d} data-today={today ? '1' : '0'}>{today ? 'Today' : dt.getDate() === 1 || d === day0 ? dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : dt.getDate()}</span>; })}</div>
      </div>
      {rows.map((c) => {
        const r = reads.get(c.id)!;
        const start = px(c.sent_at ?? c.created_at) ?? 0;
        const end = px(c.completed_at ?? (r.dead ? c.updated_at : new Date(now).toISOString())) ?? start;
        const mine = signers.filter((s) => s.contract_id === c.id && holds(s));
        return (
          <div key={c.id} role="option" aria-selected={sel === c.id} tabIndex={-1} className="sg-tl-row" onClick={() => onPick(c.id)}>
            <div className="sg-tl-name"><div className="sg-name" style={{ fontSize: '13.5px' }}><span className="sg-kind">{SHORT_KIND[c.kind] ?? 'DOC'}</span>{titleOf(c).addr}</div><div className="sg-meta">{[titleOf(c).detail, personOf(partyOf(c), titleOf(c).addr)].filter(Boolean).join(' · ') || kindLabel(c.kind)}</div></div>
            <div className="sg-tl-lane" style={{ width: `${29 * 34}px` }}>
              <span className="sg-tl-today" style={{ left: `${px(new Date(now).toISOString())}px` }} />
              <span className="sg-tl-bar" data-done={r.view === 'done' ? '1' : '0'} data-dead={r.dead ? '1' : '0'} data-open={!c.sent_at ? '1' : '0'} style={{ left: `${start}px`, width: `${Math.max(6, end - start)}px` }} title={`${fmtDay(c.sent_at ?? c.created_at)} to ${c.completed_at ? fmtDay(c.completed_at) : 'now'}`} />
              {mine.map((s) => s.viewed_at && !s.signed_at ? <span key={'v' + s.role} className="sg-tl-pin" style={{ left: `${px(s.viewed_at)}px` }} title={`${s.name} opened it ${fmtWhen(s.viewed_at)}`} /> : null)}
              {mine.map((s) => s.signed_at ? <span key={'g' + s.role} className="sg-tl-pin" data-k="signed" style={{ left: `${px(s.signed_at)}px` }} title={`${s.name} signed ${fmtWhen(s.signed_at)}`} /> : null)}
              {c.expires_at && !r.dead && r.view !== 'done' && Date.parse(c.expires_at) - day0 < 29 * DAY ? <span className="sg-tl-due" style={{ left: `${px(c.expires_at)}px` }} title={`Expires ${fmtDay(c.expires_at)}`} /> : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The document, who has signed and everything that happened, with the next action on top. */
function Pane({ c, r, party, signers, wsId, canWrite, now, busy, onClose, onAct, onOpen, onFollow }: {
  busy: string | null;
  c: ContractRow; r: Read; party: string; signers: Signer[]; wsId: number | null; canWrite: boolean; now: number;
  onClose: (() => void) | null; onAct: (k: 'send' | 'remind' | 'links' | 'pdf' | 'void' | 'duplicate') => void; onOpen: () => void; onFollow: (k: 'amendment' | 'termination') => void;
}) {
  const [line, setLine] = useState<Moment[] | null>(null);
  useEffect(() => {
    let live = true;
    if (!wsId || c.provider !== 'clozr') { queueMicrotask(() => { if (live) setLine(momentsFromRow(c, signers)); }); return () => { live = false; }; }
    void docsPlus<Parameters<typeof moments>[0]>(wsId, 'timeline', { contract_id: c.id }).then((res) => { if (live) setLine(res.ok ? moments(res.data) : momentsFromRow(c, signers)); });
    return () => { live = false; };
  }, [c, wsId, signers]);
  const mine = signers.filter((s) => s.contract_id === c.id);
  const first = r.next?.name?.split(' ')[0];
  const out = r.view === 'waiting';
  const draftOpens = !!c.pdf_path || c.provider !== 'clozr';
  const t = titleOf(c);
  return (
    <aside className="sg-pane" aria-label={`Preview of ${c.name}`}>
      <div className="sg-pane-head">
        <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2>{t.addr}</h2>
            <div className="sg-meta" style={{ whiteSpace: 'normal' }}>{[kindLabel(c.kind), t.detail, personOf(party, t.addr)].filter(Boolean).join(' · ')}</div>
          </div>
          {onClose ? <button type="button" className="sg-close" onClick={onClose} aria-label="Close preview"><X size={16} aria-hidden /></button> : null}
        </div>
        <Track r={r} />
        {r.bounced ? <div className="sg-note" data-tone="bad">{r.next?.name ?? 'A signer'} never got the link: it bounced. Fix their email or phone and resend.</div> : null}
        {c.status === 'awaiting_approval' ? <div className="sg-note">Held for an internal approval. It goes out to the signers once approved.</div> : null}
        {r.since && out ? <div className="sg-meta" style={{ whiteSpace: 'normal' }}>With <b style={{ color: 'var(--sg-ink)' }}>{r.on}</b> for {age(now - r.since)}{c.expires_at ? ` · expires ${fmtDay(c.expires_at)}` : ''}</div> : null}
        {canWrite ? (
          <div className="sg-pane-actions">
            {/* A draft (not one held for approval): a PDF opens to finish on its pages, the rest sends as it stands. */}
            {isDraft(c) ? <button type="button" className="sg-btn is-ink" onClick={draftOpens ? onOpen : () => onAct('send')}>{draftOpens ? 'Edit draft' : 'Send for signature'}</button> : null}
            {r.bounced ? <button type="button" className="sg-btn is-ink" onClick={onOpen}>Fix contact and resend</button> : null}
            {r.bounced && c.sent_at ? <button type="button" className="sg-btn is-quiet" disabled={!!busy} onClick={() => onAct('links')}>Copy link</button> : null}
            {out ? <button type="button" className="sg-btn is-ink" disabled={!!busy} onClick={() => onAct('remind')}>Remind {first ?? 'signers'}</button> : null}
            {out ? <button type="button" className="sg-btn is-quiet" disabled={!!busy} onClick={() => onAct('links')}>Copy links</button> : null}
            {r.view === 'done' ? <button type="button" className="sg-btn is-ink" disabled={!!busy} onClick={() => onAct('pdf')}>Download signed PDF</button> : null}
            {r.view === 'done' ? <button type="button" className="sg-btn is-quiet" onClick={() => onFollow('amendment')}>Amend</button> : null}
            {r.view === 'done' ? <button type="button" className="sg-btn is-quiet" onClick={() => onFollow('termination')}>Terminate</button> : null}
            {r.dead ? <button type="button" className="sg-btn is-ink" disabled={!!busy} onClick={() => onAct('duplicate')}>Copy as new draft</button> : null}
            {!(isDraft(c) && draftOpens) ? <button type="button" className="sg-btn is-quiet" onClick={onOpen}>Open</button> : null}
            {busy ? <span className="sg-meta" role="status" style={{ alignSelf: 'center', marginTop: 0 }}>Working…</span> : null}
            {out ? <button type="button" className="sg-btn is-bad" disabled={!!busy} onClick={() => onAct('void')}>Void</button> : null}
          </div>
        ) : null}
      </div>
      <div className="sg-pane-body">
        <DocPreview c={c} wsId={wsId} party={party} signers={signers} onOpen={onOpen} />
        {mine.length ? (
          <div className="sg-section">
            <h3>Signers</h3>
            {mine.map((s) => (
              <div key={s.role} className="sg-signer">
                <i className="sg-mark" data-s={s.status} />
                <div style={{ minWidth: 0 }}><b>{s.name || 'Not picked yet'}</b> <span style={{ display: 'inline' }}>{s.label}</span>
                  <span>{['bounced', 'failed', 'complained'].includes(s.last_delivery_status ?? '') && !s.signed_at ? <b style={{ color: 'var(--sg-bad)', fontWeight: 600 }}>Link bounced{s.email ? ` to ${s.email}` : ''}</b> : s.signed_at ? `Signed ${fmtWhen(s.signed_at)}` : s.viewed_at ? `Opened ${fmtWhen(s.viewed_at)}, not signed` : c.sent_at ? 'Not opened yet' : 'Not sent'}</span></div>
              </div>
            ))}
          </div>
        ) : null}
        <div className="sg-section">
          <h3>Activity</h3>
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
        </div>
      </div>
    </aside>
  );
}

/** Quick look: the signed or generated PDF's first pages, or the filled text, without opening anything. */
export function DocPreview({ c, wsId, party, signers, onOpen, full }: { c: ContractRow; wsId: number | null; party: string; signers: Signer[]; onOpen?: () => void; /** The detail view: every page, full width. */ full?: boolean }) {
  const [url, setUrl] = useState<{ id: number; url: string | null } | null>(null);
  useEffect(() => {
    if (!wsId || !c.pdf_path) return;
    let live = true;
    void clozrPdfUrl(wsId, c.id).then((r) => { if (live) setUrl({ id: c.id, url: r.ok ? r.data.url : null }); });
    return () => { live = false; };
  }, [wsId, c.id, c.pdf_path]);
  const { doc, sizes } = usePdf(url && url.id === c.id ? url.url : null);
  const [ref, w] = useWidth<HTMLDivElement>();
  const pw = Math.min(full ? 820 : 420, Math.max(0, w - 40));
  if (!wsId) {
    return <div className="sg-paperstack"><div className="sg-page" style={full ? { maxWidth: '780px' } : undefined}><div className="sg-page-html sg-doc" dangerouslySetInnerHTML={{ __html: demoBody(c.kind, c.name, party, signers.filter((s) => s.contract_id === c.id && holds(s)).map((s) => ({ label: s.label ?? 'Signer', name: s.name, signed_at: s.signed_at }))) }} /><span className="sg-page-n">1</span>{onOpen ? <button type="button" className="sg-open-full" onClick={onOpen} aria-label="Open the document" /> : null}</div></div>;
  }
  if (c.pdf_path) {
    return (
      <div ref={ref} className="sg-paperstack">
        {!doc ? <div className="sg-page" style={{ height: `${pw * 1.29}px` }}><div className="sg-skel" style={{ height: '100%' }} /></div>
          : sizes.slice(0, full ? undefined : 3).map((s, i) => (
            <div key={i} className="sg-page" style={{ width: `${pw}px` }}>
              <PdfPageCanvas doc={doc} page={i + 1} width={pw} height={pw * (s.height / s.width)} />
              <span className="sg-page-n">{i + 1} of {sizes.length}</span>
              {onOpen ? <button type="button" className="sg-open-full" onClick={onOpen} aria-label={`Open page ${i + 1}`} /> : null}
            </div>
          ))}
      </div>
    );
  }
  if (c.body_md) {
    return (
      <div className="sg-paperstack">
        <div className="sg-page" style={full ? { maxWidth: '612px' } : { overflow: 'hidden', maxHeight: '560px' }}>
          <div style={full ? undefined : { zoom: 0.66 }}><TextPaper body={c.body_md} title={c.name} head={{}} signers={[]} pageLimit={full ? undefined : 1} /></div>
          {onOpen ? <button type="button" className="sg-open-full" onClick={onOpen} aria-label="Open the document" /> : null}
        </div>
      </div>
    );
  }
  return <div className="sg-empty" style={{ padding: '28px 20px' }}><span>{c.status === 'uploaded' ? 'The PDF is still generating.' : 'No preview for this document yet.'}</span></div>;
}
