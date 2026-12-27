// One screen from "we agreed" to "sent" in three steps: pick a template, pick
// the people (from Clozr or entered by hand), send. The
// document, filled in live, sits beside it. Uploads and PDF templates go on to the field editor to place
// signatures before they go out. Same engine as the record card
// (useNewContract), so both send the same way.
'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { type ContractKind, type ContractRow, type SignerLink, KIND_LABELS, TOKEN_HELP, renderClozr } from '@/lib/contracts';
import { VAR_HELP } from '@/supabase/functions/_shared/doc-vars';
import { docSourceUrl, isPdfTemplate } from '@/lib/pdf-docs';
import { AddInput } from '@/components/ds/AddInput';
import type { Target } from '@/components/ContractsHub';
import { RecipientPicker } from '@/components/RecipientPicker';
import { SaveToCrmDialog } from '@/components/SaveToCrmDialog';
import { linkLabel, searchContacts } from '@/lib/contract-recipients';
import { linkOf, type Contact } from '@/lib/contact-search';
import { canSignOffline } from '@/supabase/functions/_shared/esign-map';
import { createBuyer, createSeller, createVendor } from '@/lib/crm-write';
import { PersonSearch, type Person } from '@/components/signr-live/PersonSearch';
import '@/components/signr-live/signr-flow.css';
import { PdfPageCanvas, usePdf, useWidth } from '@/components/PdfPages';
import { SignrIcon } from '@/components/ds/SignrIcon';
import { X } from '@/lib/icons';
import { useFocusTrap } from '@/app/components/record/useModal';
import { useConfirm } from '@/components/ds/Confirm';
import { NO_LINK, SIGN_BY, templateDefaults, useNewContract, type Remind, type RoleType } from './useNewContract';
import { demoBody } from './demo';
const PdfFieldEditor = React.lazy(() => import('@/components/PdfFieldEditor'));
const ContractFieldsDialog = React.lazy(() => import('@/components/PdfFieldDialogs').then((m) => ({ default: m.ContractFieldsDialog })));

export type ComposeStart = { party?: Omit<Target, 'contractId'>; templateId?: number; kind?: ContractKind; file?: File };
type Props = { V: ClozrView; start: ComposeStart; onClose: () => void; onDone: (c: ContractRow | null) => void };

const tokenLabel = (name: string) => TOKEN_HELP.find(([n]) => n === name)?.[1] ?? VAR_HELP.find(([n]) => n === name)?.[1]
  ?? (name.startsWith('Fill.') ? name.slice(5).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().replace(/^./, (c) => c.toUpperCase()) : name.replace('.', ' · '));
const ROLE_COLORS = ['#1f3fff', '#0b0b0c', '#5d5d65', '#34343a'];
const STEPS = ['Template', 'Fill in', 'People', 'Send'] as const;
/** A fill-in that takes a street address: it suggests addresses as you type. */
const isAddress = (name: string) => /address/i.test(name) && !/mail|email/i.test(name);
/** The company's own signers (Acme Holdings): one press puts either in a company slot. */
const OWNERS = ['Morgan', 'Sam'];

export function SignrComposer({ V, start, onClose, onDone }: Props) {
  const wsId = V.liveIds?.workspaceId ?? null;
  const [party, setParty] = useState<ComposeStart['party'] | null>(start.party ?? null);
  const ref = useRef<HTMLDivElement | null>(null);
  const { confirm } = useConfirm();
  // Once something is picked or typed, ask before throwing it away (Esc, the close button).
  const [touched, setTouched] = useState(!!start.party || !!start.file || !!start.kind);
  // What was typed is kept: closing saves it to Drafts when there is enough for a draft (the builder sets this).
  const saveDraft = useRef<(() => Promise<boolean | void>) | null>(null);
  const keepDraft = useCallback((fn: (() => Promise<boolean | void>) | null) => { saveDraft.current = fn; }, []);
  const [closing, setClosing] = useState(false);
  const close = async () => {
    if (closing) return;
    if (saveDraft.current) {
      setClosing(true);
      const ok = await saveDraft.current();
      setClosing(false);
      if (ok) { V.showToast('Saved to Drafts'); return; }
      if (!(await confirm({ title: 'Close without saving?', body: 'It could not be saved as a draft (the reason is in the bar at the top). What you typed is lost.', confirmLabel: 'Close it', cancelLabel: 'Keep working', tone: 'danger' }))) return;
      return onClose();
    }
    if (!touched) return onClose();
    if (await confirm({ title: 'Close this document?', body: 'Nothing has been typed that can be kept as a draft yet.', confirmLabel: 'Close it', cancelLabel: 'Keep working' })) onClose();
  };
  useFocusTrap(ref, () => void close());
  const who = party ? party.title.replace(/^Contracts · /, '') : null;
  // The composer covers the shell's toasts, so it says things in its own bar.
  const [msg, setMsg] = useState<{ n: number; text: string } | null>(null);
  // Stable: useNewContract lists onToast in effect deps, so a new one each render loops.
  const say = useCallback((text: string) => setMsg((m) => ({ n: (m?.n ?? 0) + 1, text })), []);

  // Template first, then people: no "who is it for" step. Picking the seller in the Seller slot links their record.
  const body = wsId ? (
    <Builder key={party ? `${party.sellerId}:${party.dealId}:${party.buyerId}` : 'none'} keepDraft={keepDraft} say={say} wsId={wsId} userId={V.liveIds?.userId ?? null} party={party ?? null} start={start} onChangeParty={() => setParty(null)} onTouch={() => setTouched(true)} onDone={onDone} />
  ) : (
    <DemoBuilder party={party ?? null} onTouch={() => setTouched(true)} onToast={say} onSent={() => { V.showToast('Demo desk: sign in to send for real.'); onDone(null); }} />
  );

  return (
    <div ref={ref} className="sg sg-compose" role="dialog" aria-modal="true" aria-label="New document">
      <div className="sg-compose-top">
        <button type="button" className="sg-close" onClick={() => void close()} disabled={closing} aria-label="Close (what you typed is kept in Drafts)" title="Close. What you typed is kept in Drafts."><X size={16} aria-hidden /></button>
        <SignrIcon size={26} />
        <div style={{ flex: 1, minWidth: 0, fontSize: '16px', fontWeight: 800, letterSpacing: '-0.015em', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          New document{who ? <span style={{ fontWeight: 500, color: 'var(--sg-rail-meta)' }}> for {who}</span> : null}
        </div>
        <span key={msg?.n} role="status" aria-live="polite" className="sg-say">{msg?.text}</span>
      </div>
      {body}
    </div>
  );
}

/** The live builder: every choice on the left, the filled document in the middle. */
function Builder({ keepDraft, say, wsId, userId, party, start, onChangeParty, onTouch, onDone }: { keepDraft: (fn: (() => Promise<boolean | void>) | null) => void; say: (m: string) => void; wsId: number; userId: string | null; party: ComposeStart['party'] | null; start: ComposeStart; onChangeParty: () => void; onTouch: () => void; onDone: (c: ContractRow | null) => void }) {
  const [fieldsFor, setFieldsFor] = useState<ContractRow | null>(null);
  const { confirm } = useConfirm();
  const s = useNewContract({
    workspaceId: wsId, sellerId: party?.sellerId ?? null, dealId: party?.dealId ?? null, buyerId: party?.buyerId ?? null,
    seller: party?.seller ? { name: party.seller.name, email: party.seller.email, phone: party.seller.phone } : null,
    buyer: party?.buyer ? { name: party.buyer.name, email: party.buyer.email, phone: party.buyer.phone } : null,
    onToast: say,
    onDone: (c: ContractRow, _l?: SignerLink[], place?: boolean) => { if (place) setFieldsFor(c); else onDone(c); },
    startTemplateId: start.templateId ?? (start.file ? -1 : null), startFile: start.file ?? null, startKind: start.kind, manualRecipients: true,
  });
  const { choice, choices, rendered, signerRows, fills, setFills, mapped, fillNames, companyMissing, busy, valid, pdfTpl, upList, setUpRecips, result } = s;
  const [tplQ, setTplQ] = useState('');
  const [kindF, setKindF] = useState<string>(start.kind ?? 'all');
  const [step, setStep] = useState<(typeof STEPS)[number]>('Template');
  // Which filled-in people are open for editing (a filled slot shows as a card).
  const [openRole, setOpenRole] = useState<Record<string, boolean>>({});
  const [adding, setAdding] = useState<string | null>(null);
  const [uploadHasOfflineSigners, setUploadHasOfflineSigners] = useState(false);
  const goStep = (k: (typeof STEPS)[number]) => { setStep(k); document.getElementById(`sg-step-${k.replace(' ', '')}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); };
  const [owners, setOwners] = useState<Contact[]>([]);
  useEffect(() => {
    let live = true;
    void Promise.all(OWNERS.map((q) => searchContacts(wsId, q))).then((r) => {
      if (!live) return;
      const team = r.flat().filter((c) => c.kind === 'team' && OWNERS.some((o) => c.name.toLowerCase().startsWith(o.toLowerCase())));
      setOwners(team.filter((c, i) => team.findIndex((x) => x.id === c.id) === i));
    }).catch(() => {});
    return () => { live = false; };
  }, [wsId]);
  const isUpload = choice?.engine === 'upload';
  // Closing keeps it: the composer calls this on the way out (not once it is sent, and not with nothing typed).
  useEffect(() => {
    keepDraft(s.hasInput && s.draftable && !busy && !result ? () => s.go(false, undefined, false, uploadHasOfflineSigners, true) : null);
    return () => keepDraft(null);
  });
  // A reload or a closed tab asks first: the close button saves a draft, the browser cannot.
  const unsaved = s.hasInput && !result;
  useEffect(() => {
    if (!unsaved) return;
    const stop = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [unsaved]);

  function choose(id: string) {
    onTouch();
    s.setChoiceId(id);
    setOpenRole({});
    const c = choices?.find((x) => x.id === id);
    if (c) s.setKind((c.clozr?.kind as ContractKind) ?? 'offer');
    s.setSignerEdits({}); s.setFills({}); s.setRtypes({});
    if (c?.clozr) { const d = templateDefaults(c.clozr); s.setExpires(d.expires); s.setOrderMode(d.orderMode); s.setRemind(d.remind); }
  }

  // The filled document, re-rendered as terms are typed (debounced).
  const [html, setHtml] = useState<{ id: string; html: string } | null>(null);
  const tokenKey = JSON.stringify(s.tokens);
  const offlineKey = JSON.stringify(signerRows.filter((r) => r.signs_offline).map((r) => r.role));
  useEffect(() => {
    if (!choice?.clozr || pdfTpl) return;
    let live = true;
    const id = choice.id;
    const t = window.setTimeout(() => {
      void renderClozr(wsId, { templateId: choice.clozr!.id, sellerId: s.rSeller, dealId: party?.dealId ?? null, buyerId: s.rBuyer, tokens: JSON.parse(tokenKey), offlineRoles: JSON.parse(offlineKey) }).then((r) => { if (live && r.ok) setHtml({ id, html: r.data.html }); });
    }, 350);
    return () => { live = false; window.clearTimeout(t); };
  }, [choice, pdfTpl, wsId, s.rSeller, s.rBuyer, party?.dealId, tokenKey, offlineKey]);

  const templates = (choices ?? []).filter((c) => c.engine === 'clozr');
  const kinds = [...new Set(templates.map((c) => c.clozr?.kind ?? 'other'))];
  const terms = tplQ.toLowerCase().split(/\s+/).filter(Boolean);
  const shownTpls = templates.filter((c) => (kindF === 'all' || c.clozr?.kind === kindF) && terms.every((t) => c.label.toLowerCase().includes(t)));
  const blanks = fillNames.filter((n) => !(fills[n] ?? '').trim()).length;
  const done = {
    Template: !!choice && (!isUpload || !!s.upFile),
    'Fill in': !!rendered && blanks === 0,
    People: valid,
    Send: false,
  };
  // Not in Clozr yet: add them as a seller, buyer or vendor and link this slot to the new record.
  async function addToClozr(role: string, kind: 'seller' | 'buyer' | 'vendor', f: { name: string; email: string; phone: string }) {
    setAdding(role);
    const r = kind === 'seller' ? await createSeller(wsId, f, userId) : kind === 'buyer' ? await createBuyer(wsId, f, userId) : await createVendor(wsId, f, userId);
    setAdding(null);
    if (!r.ok || !r.id) return say(r.message ?? `That ${kind} did not save.`);
    const c: Contact = { kind, id: r.id, name: f.name, email: f.email || null, phone: f.phone || null, sub: null };
    s.pickSigner(role, c);
    setOpenRole((o) => ({ ...o, [role]: false }));
    say(`${f.name} added to Clozr as a ${kind}.`);
  }

  // Blanks go out as blank lines on the page: say so before it is sent.
  async function submit() {
    if (isUpload) return void s.go(false, undefined, false, uploadHasOfflineSigners);
    if (blanks && !(await confirm({ title: `Send with ${blanks} blank${blanks === 1 ? '' : 's'}?`, body: `${fillNames.filter((k) => !(fills[k] ?? '').trim()).map(tokenLabel).join(', ')} will print as a blank line for the signer.`, confirmLabel: 'Send anyway', cancelLabel: 'Fill them in' }))) return;
    void s.go(true);
  }
  if (result) return <Sent result={result} onDone={() => onDone(result.contract)} onToast={say} />;

  // An upload has nothing to fill in here: its boxes are placed and filled on the page.
  const steps: readonly (typeof STEPS)[number][] = isUpload ? STEPS.filter((k) => k !== 'Fill in') : STEPS;
  const n = (k: (typeof STEPS)[number]) => steps.indexOf(k) + 1;
  // One fill-in box; property address ones suggest addresses, and a pick fills city, state and ZIP boxes beside it when the template has them.
  const fillBox = (name: string, value: string, blank?: boolean) => {
    const set = (v: string) => setFills((f) => ({ ...f, [name]: v }));
    if (!isAddress(name)) return <input className="sg-input" data-blank={blank ? '1' : '0'} value={value} onChange={(e) => set(e.target.value)} placeholder={/Date|Deadline/.test(name) ? 'Type a date…' : /EMD|Fee|Price/.test(name) ? 'Type an amount…' : 'Type it in…'} />;
    const stem = name.replace(/\.?(Street)?Address$/i, '');
    const all = [...fillNames, ...mapped.map((m) => m.name)];
    const near = (re: RegExp) => all.find((k) => k !== name && k.startsWith(stem) && re.test(k.slice(stem.length)));
    return (
      <div className="sg-addr" data-blank={blank ? '1' : '0'}>
        <AddInput f={{ key: name, value, ph: 'Start typing an address…', addr: true, set: (e) => set(e.target.value) }} placesKey={null}
          onPlace={(p) => {
            const city = near(/^\.?City$/i), st = near(/^\.?State$/i), zip = near(/^\.?Zip/i);
            setFills((f) => ({
              ...f,
              [name]: [p.addr, city ? '' : p.city, [st ? '' : p.st, zip ? '' : p.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '),
              ...(city ? { [city]: p.city } : {}), ...(st ? { [st]: p.st } : {}), ...(zip ? { [zip]: p.zip } : {}),
            }));
            onTouch();
          }} />
      </div>
    );
  };
  const head = (k: (typeof STEPS)[number], text: React.ReactNode) => (
    <h2><span className="sg-num" data-done={done[k] ? '1' : '0'} aria-hidden>{n(k)}</span>{text}</h2>
  );

  return (
    <>
      <div className="sg-compose-body">
        <form className="sg-form" onChange={onTouch} onSubmit={(e) => { e.preventDefault(); if (valid && !busy) void submit(); }} onFocus={(e) => { const k = (e.target as HTMLElement).closest<HTMLElement>('[data-step]')?.dataset.step as (typeof STEPS)[number] | undefined; if (k && k !== step) setStep(k); }}>
          {party ? (
            <div className="sg-form-sec" style={{ gridTemplateColumns: '1fr auto', alignItems: 'center' }}>
              <div><div className="sg-meta" style={{ marginTop: 0 }}>For</div><b style={{ fontSize: '14.5px' }}>{party.title.replace(/^Contracts · /, '')}</b></div>
              <button type="button" className="sg-link" onClick={onChangeParty}>Change</button>
            </div>
          ) : null}

          <section id="sg-step-Template" data-step="Template" className="sg-form-sec">
            {head('Template', <>Template</>)}
            {/* Upload first: a one-off document is the common case, so its box is never below the template list. */}
            <UploadTile file={isUpload ? s.upFile : null} busy={s.converting} on={isUpload} onPick={() => choose('upload')} onFile={(f) => { choose('upload'); void s.takeUpload(f); }} />
            <div className="sg-filters">
              <button type="button" className="sg-chip" aria-pressed={kindF === 'all'} onClick={() => setKindF('all')}>All</button>
              {kinds.map((k) => <button key={k} type="button" className="sg-chip" aria-pressed={kindF === k} onClick={() => setKindF(k)}>{KIND_LABELS[k as ContractKind] ?? k}</button>)}
            </div>
            {templates.length > 6 ? <input type="search" className="sg-input" value={tplQ} onChange={(e) => setTplQ(e.target.value)} placeholder="Search templates…" aria-label="Search templates" /> : null}
            {choices === null ? <div className="sg-skel" style={{ height: '150px', borderRadius: '10px' }} /> : (
              <div className="sg-tpls" role="group" aria-label="Template">
                {shownTpls.map((c) => (
                  <button key={c.id} type="button" aria-pressed={s.choiceId === c.id} className="sg-tpl" onClick={() => choose(c.id)}>
                    <b>{c.label}</b>
                    <small>{KIND_LABELS[c.clozr?.kind as ContractKind] ?? 'Template'}{isPdfTemplate(c.clozr) ? ' · PDF' : ''}</small>
                  </button>
                ))}
              </div>
            )}
            {isUpload && s.upFile ? (
              <div className="sg-two">
                <label className="sg-label">Name<input className="sg-input" value={s.upName} onChange={(e) => s.setUpName(e.target.value)} /></label>
                <label className="sg-label">Type
                  <select className="sg-input" value={s.kind} onChange={(e) => s.setKind(e.target.value as ContractKind)}>
                    {(Object.keys(KIND_LABELS) as ContractKind[]).map((k) => <option key={k} value={k}>{KIND_LABELS[k]}</option>)}
                  </select>
                </label>
              </div>
            ) : null}
          </section>

          {!isUpload ? (
          <section id="sg-step-Fillin" data-step="Fill in" className="sg-form-sec">
            {head('Fill in', <>Fill in</>)}
            <p>{!choice ? 'Pick a template to see what it asks for.' : rendered ? <>{mapped.length} filled from the record{blanks ? <b style={{ color: 'var(--sg-warn)' }}>, {blanks} blank</b> : ', nothing blank'}. The document on the right shows it as you type.</> : 'Reading the template…'}</p>
            {choice && !rendered ? <div className="sg-skel" style={{ height: '90px', borderRadius: '10px' }} /> : choice && !mapped.length && !fillNames.length ? <p>Nothing to fill in on this template.</p> : null}
            {fillNames.map((k) => (
              <label key={k} className="sg-label">{tokenLabel(k)}
                {fillBox(k, fills[k] ?? '', !(fills[k] ?? '').trim())}
              </label>
            ))}
            {mapped.length ? <p>Filled from the record. Change any of them for this document only.</p> : null}
            {mapped.map((m) => (
              <label key={m.name} className="sg-label">{tokenLabel(m.name)}
                {fillBox(m.name, fills[m.name] ?? m.value)}
              </label>
            ))}
            {companyMissing.length ? <div className="sg-note" data-tone="warn">Company details are blank on this template ({companyMissing.map(tokenLabel).join(', ')}). Fill them in Settings, Contracts and offers.</div> : null}
            {rendered?.missing_sections?.length ? <div className="sg-note" data-tone="bad">This template uses a section that was deleted. Fix it under Templates before sending.</div> : null}
          </section>
          ) : null}

          <section id="sg-step-People" data-step="People" className="sg-form-sec">
            {head('People', <>People</>)}
            <p>{isUpload ? 'Add only the people signing or filling in this document.' : 'Choose a contact or enter an email for each person signing in Signr.'}</p>
            {isUpload ? (
              <>
                {upList.map((r, i) => {
                  const set = (patch: Partial<typeof r>) => { onTouch(); setUpRecips(upList.map((x, j) => (j === i ? { ...x, ...patch } : x))); };
                  // The last one left is cleared, not removed: there is always a row to type in.
                  const drop = () => { onTouch(); setUpRecips(upList.length > 1 ? upList.filter((_, j) => j !== i) : [{ role: 'signer1', label: 'Signer', name: '', email: '', phone: '', company: '', type: 'signer', link: null }]); };
                  return (
                    <div key={i} className="sg-person">
                      <div className="sg-person-head"><span className="sg-dot" style={{ background: ROLE_COLORS[i % ROLE_COLORS.length] }} />
                        <label className="sg-label sg-recipient-role">Role<input className="sg-input" value={r.label} onChange={(e) => set({ label: e.target.value })} placeholder="Signer…" /></label>
                        <select className="sg-select" value={r.type} onChange={(e) => set({ type: e.target.value as 'signer' | 'filler' })} aria-label="What they do"><option value="signer">Signs</option><option value="filler">Fills in only</option></select>
                        <button type="button" className="sg-btn is-quiet is-sm" onClick={drop} aria-label={`Delete ${r.name || r.label || 'this signer'}`} title={upList.length > 1 ? 'Take this person off the document' : 'Clear this person'}>Delete</button>
                      </div>
                      <RecipientPicker workspaceId={wsId} value={r.name} label="Full name or search contacts" placeholder="Search sellers, buyers, vendors, team…"
                        onChange={(v) => set({ name: v, ...(r.link ? { link: null } : {}) })}
                        onPick={(c) => set({ name: c.name, email: c.email ?? r.email, phone: c.phone ?? r.phone, company: c.company ?? r.company ?? '', link: linkOf(c), label: r.label.trim() && r.label !== 'Signer' ? r.label : c.kind === 'seller' ? 'Seller' : c.kind === 'buyer' ? 'Buyer' : r.label })}
                        linked={r.link ? linkLabel(r.link) : null} onUnlink={() => set({ link: null })} />
                      <label className="sg-label">Company<input className="sg-input" autoComplete="organization" value={r.company ?? ''} onChange={(e) => set({ company: e.target.value })} placeholder="Optional" /></label>
                      <div className="sg-two">
                        <label className="sg-label">Email<input className="sg-input" type="email" autoComplete="email" spellCheck={false} value={r.email} onChange={(e) => set({ email: e.target.value })} /></label>
                        <label className="sg-label">Phone for texting<input className="sg-input" type="tel" autoComplete="tel" value={r.phone} onChange={(e) => set({ phone: e.target.value })} /></label>
                      </div>
                    </div>
                  );
                })}
                <button type="button" className="sg-link" style={{ justifySelf: 'start' }} onClick={() => { onTouch(); setUpRecips([...upList, { role: `signer${upList.length + 1}`, label: '', name: '', email: '', phone: '', company: '', type: 'signer', link: null }]); }}>Add someone</button>
                <label className="sg-label" style={{ display: 'flex', alignItems: 'center' }}>
                  <input type="checkbox" checked={uploadHasOfflineSigners} onChange={(e) => setUploadHasOfflineSigners(e.target.checked)} />
                  Other parties will sign outside Signr
                </label>
              </>
            ) : !rendered ? <div className="sg-skel" style={{ height: '120px', borderRadius: '10px' }} /> : (
              <>
                {signerRows.map((r, i) => {
                  const t = s.rtypeOf(r.role);
                  const edit = (patch: Record<string, unknown>) => s.setSignerEdits((x) => ({ ...x, [r.role]: { ...x[r.role], ...patch } }));
                  const company = s.companyRole(r) && t !== 'cc' && !(r.name || r.email || '').trim();
                  const filled = !!((r.email ?? '').trim() || (r.phone ?? '').trim() || linkLabel(r));
                  return (
                    <div key={r.role} className="sg-person" style={company ? { borderColor: 'var(--sg-warn)' } : undefined}>
                      <div className="sg-person-head"><span className="sg-dot" style={{ background: ROLE_COLORS[i % ROLE_COLORS.length] }} />{r.label}{r.optional ? <span className="sg-meta" style={{ margin: 0 }}>optional</span> : null}
                        <select className="sg-select" value={r.signs_offline ? 'offline' : t} onChange={(e) => {
                          const value = e.target.value;
                          onTouch();
                          edit({ signs_offline: value === 'offline' });
                          if (value !== 'offline') s.setRtypes((x) => ({ ...x, [r.role]: value as RoleType }));
                        }} aria-label={`What ${r.label} does`}>
                          <option value="signer">Signs</option>{pdfTpl ? <option value="filler">Fills in only</option> : null}<option value="cc">Gets a copy</option>
                          {canSignOffline(r.party) ? <option value="offline">Signs outside Signr</option> : null}
                        </select>
                      </div>
                      {r.signs_offline ? <p>Download the signed PDF to share with this person yourself.</p> : <>
                      {s.companyRole(r) && owners.length ? (
                        <div className="sg-seg" role="group" aria-label={`Who signs as ${r.label}`} style={{ justifySelf: 'start' }}>
                          {owners.map((c) => <button key={c.id} type="button" aria-pressed={r.user_id === c.id} onClick={() => { onTouch(); s.pickSigner(r.role, c); setOpenRole((o) => ({ ...o, [r.role]: false })); }}>{c.name.split(' ')[0]} signs</button>)}
                        </div>
                      ) : null}
                      {filled && openRole[r.role] === false ? (
                        <div className="sg-slot">
                          <div className="sg-slot-who"><b>{r.name || r.email || r.phone}</b>{linkLabel(r) ? <span className="sg-kind">{linkLabel(r)}</span> : <span className="sg-meta" style={{ margin: 0 }}>Entered by hand</span>}
                            {r.name ? <span className="sg-meta" style={{ margin: 0 }}>{[r.company, r.email, r.phone].filter(Boolean).join(' · ') || 'No email or phone yet'}</span> : null}</div>
                          <div className="sg-slot-acts">
                            <button type="button" className="sg-btn is-quiet is-sm" onClick={() => { edit({ ...NO_LINK, name: '', email: '', phone: '', unlinked: true }); setOpenRole((o) => ({ ...o, [r.role]: true })); }}>Swap</button>
                            <button type="button" className="sg-btn is-quiet is-sm" onClick={() => setOpenRole((o) => ({ ...o, [r.role]: true }))}>Edit</button>
                            <button type="button" className="sg-btn is-quiet is-sm" onClick={() => { onTouch(); edit({ ...NO_LINK, name: '', email: '', phone: '', company: '', unlinked: true }); setOpenRole((o) => ({ ...o, [r.role]: true })); }} aria-label={`Delete ${r.name || r.label}`} title={r.optional ? 'Take this person off the document' : `Clear ${r.label}; pick someone else before sending`}>Delete</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <RecipientPicker workspaceId={wsId} value={r.name ?? ''} onChange={(v) => s.typeSigner(r.role, v)} onPick={(c) => { s.pickSigner(r.role, c); setOpenRole((o) => ({ ...o, [r.role]: false })); }} linked={linkLabel(r)} onUnlink={() => edit({ ...NO_LINK, unlinked: true })} label="Full name or search contacts" placeholder={s.companyRole(r) ? 'Search your team…' : 'Search sellers, buyers, vendors, team…'} autoFocus={!!openRole[r.role]} />
                          <label className="sg-label">Company<input className="sg-input" autoComplete="organization" value={r.company ?? ''} onChange={(e) => edit({ company: e.target.value })} aria-label={`${r.label} company`} placeholder="Optional" /></label>
                          <div className="sg-two">
                            <label className="sg-label">Email<input className="sg-input" type="email" autoComplete="email" spellCheck={false} value={r.email ?? ''} onChange={(e) => edit({ email: e.target.value })} aria-label={`${r.label} email`} /></label>
                            <label className="sg-label">Phone for texting<input className="sg-input" type="tel" value={r.phone ?? ''} onChange={(e) => edit({ phone: e.target.value })} aria-label={`${r.label} phone`} /></label>
                          </div>
                          {(r.name ?? '').trim() && !linkLabel(r) && !s.companyRole(r) ? (
                            <div className="sg-addnew">
                              <span>Not in Clozr? Add {(r.name ?? '').trim()} as a</span>
                              {(['seller', 'buyer', 'vendor'] as const).map((k) => (
                                <button key={k} type="button" className="sg-btn is-quiet is-sm" disabled={adding === r.role || !((r.email ?? '').trim() || (r.phone ?? '').trim())}
                                  title={(r.email ?? '').trim() || (r.phone ?? '').trim() ? undefined : 'Type an email or phone first'}
                                  onClick={() => void addToClozr(r.role, k, { name: (r.name ?? '').trim(), email: (r.email ?? '').trim(), phone: (r.phone ?? '').trim() })}>{adding === r.role ? 'Adding…' : k === 'seller' ? 'Seller' : k === 'buyer' ? 'Buyer' : 'Vendor'}</button>
                              ))}
                            </div>
                          ) : null}
                          {filled ? <button type="button" className="sg-link" style={{ justifySelf: 'start' }} onClick={(e) => {
                            if (e.currentTarget.form?.reportValidity()) setOpenRole((o) => ({ ...o, [r.role]: false }));
                          }}>Done</button> : null}
                        </>
                      )}
                      <div className="sg-seg" role="group" aria-label={`Send ${r.label} the link by`} style={{ justifySelf: 'start' }}>
                        {(['email', 'sms', 'both'] as const).map((d) => <button key={d} type="button" aria-pressed={(r.delivery ?? 'email') === d} onClick={() => edit({ delivery: d })}>{d === 'sms' ? 'Text' : d === 'both' ? 'Both' : 'Email'}</button>)}
                      </div>
                      {company ? <p style={{ color: 'var(--sg-warn)' }}>Choose a teammate or enter their email.</p> : null}
                      </>}
                    </div>
                  );
                })}
                {s.buyerGap ? <div className="sg-note" data-tone="bad">{s.buyerGap}</div> : null}
                {s.extras.map((e, i) => (
                  <div key={'x' + i} className="sg-person">
                    <div className="sg-person-head">
                      <select className="sg-select" value={e.type} onChange={(ev) => s.setExtras((x) => x.map((y, j) => (j === i ? { ...y, type: ev.target.value as typeof e.type } : y)))} aria-label="Copy, viewer or approver">
                        <option value="cc">Gets a copy</option><option value="viewer">Can view</option><option value="approver">Approves first</option>
                      </select>
                      <button type="button" className="sg-close" style={{ width: '30px', height: '30px', marginLeft: 'auto' }} onClick={() => s.setExtras((x) => x.filter((_, j) => j !== i))} aria-label="Remove"><X size={14} aria-hidden /></button>
                    </div>
                    <RecipientPicker workspaceId={wsId} value={e.name} kinds={e.type === 'approver' ? ['team'] : undefined} placeholder={e.type === 'approver' ? 'Search your team…' : 'Name, or search contacts…'}
                      onChange={(v) => s.setExtras((x) => x.map((y, j) => (j === i ? { ...y, name: v, link: null } : y)))}
                      onPick={(c) => s.setExtras((x) => x.map((y, j) => (j === i ? { ...y, name: c.name, email: c.email ?? '', phone: c.phone ?? '', link: linkOf(c) } : y)))}
                      linked={linkLabel(e.link)} onUnlink={() => s.setExtras((x) => x.map((y, j) => (j === i ? { ...y, link: null } : y)))} />
                    <input className="sg-input" type="email" value={e.email} onChange={(ev) => s.setExtras((x) => x.map((y, j) => (j === i ? { ...y, email: ev.target.value } : y)))} placeholder="Email" aria-label="Email" />
                  </div>
                ))}
                <button type="button" className="sg-link" style={{ justifySelf: 'start' }} onClick={() => s.setExtras((x) => [...x, { name: '', email: '', phone: '', type: 'cc', delivery: 'email', link: null }])}>Add a copy, viewer or approver</button>
              </>
            )}
          </section>

          <section id="sg-step-Send" data-step="Send" className="sg-form-sec">
            {head('Send', <>Send</>)}
            <details className="sg-fold">
              <summary>Sign within {s.expires} days · {s.remind === 'off' ? 'no reminders' : s.remind === 'daily' ? 'reminders every day' : 'reminders after 1 day, then every 2'} · {s.orderMode === 'sequential' ? 'in order' : 'everyone at once'}{s.needsNotary ? ' · notary' : ''}</summary>
            <div className="sg-two">
              <label className="sg-label">Sign within
                <select className="sg-input" value={s.expires} onChange={(e) => s.setExpires(Number(e.target.value))}>
                  {(SIGN_BY.includes(s.expires) ? SIGN_BY : [...SIGN_BY, s.expires].sort((a, b) => a - b)).map((d) => <option key={d} value={d}>{d} days</option>)}
                </select>
              </label>
              <label className="sg-label">Reminders
                <select className="sg-input" value={s.remind} onChange={(e) => s.setRemind(e.target.value as Remind)}>
                  <option value="default">After 1 day, then every 2</option><option value="daily">Every day</option><option value="off">Off</option>
                  {s.remind === 'template' ? <option value="template">As the template says</option> : null}
                </select>
              </label>
            </div>
            <label className="sg-label">Order
              <span className="sg-seg" role="group" aria-label="Signing order" style={{ justifySelf: 'start' }}>
                <button type="button" aria-pressed={s.orderMode === 'parallel'} onClick={() => s.setOrderMode('parallel')}>Everyone at once</button>
                <button type="button" aria-pressed={s.orderMode === 'sequential'} onClick={() => s.setOrderMode('sequential')}>In order</button>
              </span>
            </label>
            <label className="sg-label">Message to signers
              <textarea className="sg-input" rows={2} value={s.message} onChange={(e) => s.setMessage(e.target.value)} placeholder="Here is the agreement we talked about. Call me with any questions." />
            </label>
            <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '13px' }}>
              <input type="checkbox" checked={s.needsNotary} onChange={(e) => s.setNeedsNotary(e.target.checked)} /> Needs a notary
              {s.needsNotary ? (
                <select className="sg-select" value={s.notaryMode} onChange={(e) => s.setNotaryMode(e.target.value as 'digital' | 'wet' | 'vendor')} aria-label="Notary">
                  <option value="digital">In-house digital seal</option><option value="wet">Print and wet stamp</option><option value="vendor">Outside vendor</option>
                </select>
              ) : null}
            </label>
            {s.needsNotary && s.notaryMode === 'vendor' ? <input className="sg-input" value={s.notaryVendor} onChange={(e) => s.setNotaryVendor(e.target.value)} placeholder="Vendor name" aria-label="Vendor name" /> : null}
            </details>
          </section>

          <div className="sg-form-foot">
            {isUpload ? (
              <button type="submit" className="sg-btn is-ink" disabled={!valid || !!busy}>{busy ? 'Uploading…' : s.converting ? 'Reading the file…' : 'Place fields'}</button>
            ) : (
              <>
                <button type="submit" className="sg-btn is-ink" disabled={!valid || !rendered || !!busy}>{busy === 'send' ? 'Sending…' : 'Send'}</button>
                {blanks ? <span style={{ color: 'var(--sg-warn)', fontSize: '12.5px', fontWeight: 700 }}>{blanks} blank</span> : null}
                {pdfTpl ? <button type="button" className="sg-btn is-quiet" disabled={!valid || !!busy} onClick={(e) => { if (e.currentTarget.form?.reportValidity()) void s.go(false, undefined, true); }}>Check on the page</button> : null}
              </>
            )}
            {/* An upload's Place fields already saves it as a draft first. */}
            {!isUpload ? <button type="button" className="sg-link" style={{ marginLeft: 'auto' }} disabled={!s.draftable || !!busy} title={s.draftable ? 'Keep it in Drafts to finish later' : 'Name at least one signer first'} onClick={(e) => { if (e.currentTarget.form?.reportValidity()) void s.go(false); }}>{busy === 'draft' ? 'Saving…' : 'Save draft'}</button> : null}
          </div>
        </form>

        <div className="sg-canvas" aria-label="Document preview">
          <div className="sg-canvas-bar">
            <b>{isUpload ? s.upName || 'Your document' : choice?.label ?? 'Pick a document'}</b>
            {!isUpload && rendered ? <span>{mapped.length} filled from the record{blanks ? `, ${blanks} blank` : ''}</span> : null}
            <span style={{ marginLeft: 'auto' }} className="sg-steps" role="tablist" aria-label="Jump to">
              {steps.map((k) => (
                <button key={k} type="button" className="sg-chip" aria-pressed={step === k} onClick={() => goStep(k)}>{done[k] ? 'Done · ' : ''}{k}</button>
              ))}
            </span>
          </div>
          {isUpload ? (s.upFile ? <FilePages file={s.upFile} /> : <div className="sg-empty"><b>Drop a PDF or Word file on the left</b><span>It opens here on its own pages. Next you place the signature, date and text fields.</span></div>)
            : pdfTpl ? <TemplatePages path={(choice?.clozr as { pdf_path?: string | null } | null | undefined)?.pdf_path ?? null} label={choice?.label ?? ''} />
            : html && html.id === choice?.id ? <div className="sg-page"><div className="sg-page-html sg-doc cz-doc" dangerouslySetInnerHTML={{ __html: html.html }} /></div>
            : <div className="sg-page" style={{ height: '900px' }}><div className="sg-skel" style={{ height: '100%' }} /></div>}
        </div>
      </div>
      {s.askCrm ? <SaveToCrmDialog rows={s.askCrm} busy={busy === 'send'} confirmLabel="Save and send" onCancel={() => s.setAskCrm(null)} onDone={(c) => void s.go(true, c)} /> : null}
      {fieldsFor ? (
        <React.Suspense fallback={null}>
          <ContractFieldsDialog workspaceId={wsId} contract={fieldsFor} onToast={say} onClose={() => { const c = fieldsFor; setFieldsFor(null); onDone(c); }} />
        </React.Suspense>
      ) : null}
    </>
  );
}

function UploadTile({ file, busy, on, onPick, onFile }: { file: File | null; busy: boolean; on: boolean; onPick: () => void; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <label className="sg-drop" data-over={over || on ? '1' : '0'} style={{ gridColumn: '1 / -1' }}
      onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f) onFile(f); }}
      onClick={() => { if (!file) onPick(); }}>
      <input ref={input} type="file" accept="application/pdf,.pdf,.docx" style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }} onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); }} />
      <b>{busy ? 'Reading the file…' : file ? file.name : 'Upload any PDF or Word file'}</b>
      <span className="sg-meta" style={{ margin: 0 }}>{file ? 'Drop another file to replace it' : 'Drop it here, or click to choose'}</span>
    </label>
  );
}

/** An uploaded file's pages, before it is saved anywhere. */
function FilePages({ file }: { file: File }) {
  // Bytes, not a blob: URL: the CSP's connect-src does not allow pdf.js to fetch blob: (lib/pdfjs).
  const [bytes, setBytes] = useState<{ file: File; data: Uint8Array } | null>(null);
  useEffect(() => { let live = true; void file.arrayBuffer().then((b) => { if (live) setBytes({ file, data: new Uint8Array(b) }); }); return () => { live = false; }; }, [file]);
  const { doc, sizes, error } = usePdf(bytes && bytes.file === file ? bytes.data : null);
  const [ref, w] = useWidth<HTMLDivElement>();
  const pw = Math.min(780, Math.max(0, w));
  if (error) return <div className="sg-empty"><b>Could not open that file</b><span>{error}</span></div>;
  return (
    <div ref={ref} style={{ width: '100%', maxWidth: '780px', display: 'grid', gap: '18px' }}>
      {!doc ? <div className="sg-page" style={{ height: `${pw * 1.29}px` }}><div className="sg-skel" style={{ height: '100%' }} /></div>
        : sizes.map((s, i) => <div key={i} className="sg-page"><PdfPageCanvas doc={doc} page={i + 1} width={pw} height={pw * (s.height / s.width)} /><span className="sg-page-n">{i + 1} of {sizes.length}</span></div>)}
    </div>
  );
}

/** A PDF template's own pages, so it is seen before it is sent. Its boxes fill on the page (Check on the page). */
function TemplatePages({ path, label }: { path: string | null; label: string }) {
  const [url, setUrl] = useState<{ path: string; url: string | null; err?: string } | null>(null);
  useEffect(() => {
    if (!path) return;
    let live = true;
    void docSourceUrl(path).then((r) => { if (live) setUrl(r.ok ? { path, url: r.data } : { path, url: null, err: r.message }); });
    return () => { live = false; };
  }, [path]);
  const cur = url && url.path === path ? url : null;
  const { doc, sizes, error } = usePdf(cur?.url ?? null);
  const [ref, w] = useWidth<HTMLDivElement>();
  const pw = Math.min(780, Math.max(0, w));
  const bad = !path ? 'This template has no PDF on file.' : cur?.err ?? error;
  if (bad) return <div className="sg-empty"><b>{label}</b><span>Could not open the template: {bad}</span></div>;
  return (
    <div ref={ref} style={{ width: '100%', maxWidth: '780px', display: 'grid', gap: '18px' }}>
      <div className="sg-note">This is the template as saved. Its boxes fill from the record and from Fill in; press Check on the page to see every box filled before it goes out.</div>
      {!doc ? <div className="sg-page" style={{ height: `${pw * 1.29}px` }}><div className="sg-skel" style={{ height: '100%' }} /></div>
        : sizes.map((s, i) => <div key={i} className="sg-page"><PdfPageCanvas doc={doc} page={i + 1} width={pw} height={pw * (s.height / s.width)} /><span className="sg-page-n">{i + 1} of {sizes.length}</span></div>)}
    </div>
  );
}

/** Sent: who got it and their links, in case someone wants it by text right now. */
function Sent({ result, onDone, onToast }: { result: { contract: ContractRow; signers: SignerLink[]; emailed: number; texted?: number; awaiting_approval?: boolean }; onDone: () => void; onToast: (m: string) => void }) {
  const draft = result.contract.status === 'draft';
  const people = result.signers.filter((x) => x.recipient_type !== 'cc' && x.recipient_type !== 'viewer');
  return (
    <div className="sg-compose-body" data-wide="1">
      <div className="sg-done">
        <SignrIcon size={56} />
        <h2>{draft ? 'Saved as a draft' : result.awaiting_approval ? 'Sent for approval first' : 'Out for signature'}</h2>
        <p className="sg-meta" style={{ whiteSpace: 'normal', maxWidth: '52ch' }}>
          {draft ? 'It waits in Drafts until you send it.' : result.awaiting_approval ? 'The signers get it as soon as it is approved.'
            : `${[result.emailed ? `${result.emailed} emailed` : null, result.texted ? `${result.texted} texted` : null].filter(Boolean).join(', ') || 'No email provider set, so copy each link below'}. Opens and signatures show on the timeline.`}
        </p>
        {!draft ? (
          <div style={{ display: 'grid', gap: '8px', width: 'min(520px, 100%)' }}>
            {people.map((x) => (
              <div key={x.id} className="sg-person" style={{ gridTemplateColumns: '1fr auto', alignItems: 'center', textAlign: 'left' }}>
                <div><b>{x.name || x.label}</b><div className="sg-meta">{x.label}{x.email ? ` · ${x.email}` : ''}</div></div>
                <button type="button" className="sg-btn is-quiet is-sm" onClick={() => void navigator.clipboard?.writeText(x.url).then(() => onToast(`Link for ${x.name || x.label} copied`))}>Copy link</button>
              </div>
            ))}
          </div>
        ) : null}
        <button type="button" className="sg-btn is-ink" onClick={onDone} autoFocus>Back to Signr</button>
      </div>
    </div>
  );
}

/** /demo: the same screen on made-up templates, so the flow can be tried without a workspace. */
const DEMO_TPLS = [
  { id: 'psa', label: 'Purchase agreement, cash as is', kind: 'psa' as ContractKind },
  { id: 'amd', label: 'Amendment: price or date', kind: 'amendment' as ContractKind },
  { id: 'trm', label: 'Termination: option period', kind: 'termination' as ContractKind },
  { id: 'asg', label: 'Assignment of contract', kind: 'assignment' as ContractKind },
];
function DemoBuilder({ party, onSent, onToast, onTouch }: { party: ComposeStart['party'] | null; onSent: () => void; onToast: (m: string) => void; onTouch: () => void }) {
  const { confirm } = useConfirm();
  const [tpl, setTpl] = useState(DEMO_TPLS[0]);
  const [file, setFile] = useState<File | null>(null);
  /** The dropped PDF's bytes, open in the field editor. */
  const [editing, setEditing] = useState<Uint8Array | null>(null);
  const [seller, setSeller] = useState(party?.seller?.name ?? party?.buyer?.name ?? '');
  const [people, setPeople] = useState<Record<'seller' | 'buyer', Person | null>>({ seller: null, buyer: { kind: 'contact', id: null, name: 'Sam Carter', email: 'sam@example.com', phone: '', meta: 'Signs for Acme Homes' } });
  const pick = (role: 'seller' | 'buyer', p: Person | null) => { onTouch(); setPeople((x) => ({ ...x, [role]: p })); if (role === 'seller') setSeller(p?.name ?? ''); };
  const [price, setPrice] = useState('$138,000');
  const [close, setClose] = useState('');
  // The picked sample seller's meta is their address; else the record the composer opened on.
  const addr = (people.seller?.kind === 'seller' ? people.seller.meta : '') || (party?.seller && 'addr' in party.seller ? (party.seller as { addr?: string }).addr ?? '' : '');
  const name = tpl.kind === 'amendment' ? `Amendment · close date to ${close || '__________'} · ${addr}` : tpl.kind === 'termination' ? `Termination · option period · ${addr}` : `${tpl.label} · ${addr}`;
  const html = demoBody(tpl.kind, name, `${seller || 'Seller name'} · ${addr || 'Property address'}`, [], { price, close });
  const blanks = [price, close, seller].filter((x) => !x.trim()).length;
  const send = async () => {
    if (file) return setEditing(new Uint8Array(await file.arrayBuffer()));
    if (blanks && !(await confirm({ title: `Send with ${blanks} blank${blanks === 1 ? '' : 's'}?`, body: 'Blanks print as a blank line for the signer.', confirmLabel: 'Send anyway', cancelLabel: 'Fill them in' }))) return;
    onSent();
  };
  return (
    <div className="sg-compose-body">
      <form className="sg-form" onChange={onTouch} onSubmit={(e) => { e.preventDefault(); void send(); }}>
        <section className="sg-form-sec"><h2><span className="sg-num" data-done="1" aria-hidden>1</span>Template</h2>
          <div className="sg-tpls" role="group" aria-label="Template">
            {DEMO_TPLS.map((t) => <button key={t.id} type="button" className="sg-tpl" aria-pressed={!file && tpl.id === t.id} onClick={() => { setFile(null); setTpl(t); }}><b>{t.label}</b><small>{KIND_LABELS[t.kind]}</small></button>)}
            <UploadTile file={file} busy={false} on={!!file} onPick={() => {}} onFile={setFile} />
          </div>
        </section>
        <section className="sg-form-sec"><h2><span className="sg-num" data-done={people.seller ? '1' : '0'} aria-hidden>2</span>People</h2>
          {(['seller', 'buyer'] as const).map((role, i) => {
            const p = people[role];
            const label = role === 'seller' ? 'Seller' : 'Buyer (Acme Homes)';
            return (
              <div key={role} className="sg-person">
                <div className="sg-person-head"><span className="sg-dot" style={{ background: ROLE_COLORS[i] }} />{label}<span className="sg-meta" style={{ margin: '0 0 0 auto' }}>signs {i === 0 ? '1st' : '2nd'}</span></div>
                {p ? (
                  <div className="sg-slot">
                    <div className="sg-slot-who"><b>{p.name}</b>{p.kind !== 'contact' ? <span className="sg-kind">{p.kind === 'seller' ? 'Seller' : p.kind === 'buyer' ? 'Buyer' : 'Vendor'}</span> : null}
                      <span className="sg-meta" style={{ margin: 0 }}>{[p.meta, p.email || p.phone].filter(Boolean).join(' · ')}</span></div>
                    <div className="sg-slot-acts">
                      <button type="button" className="sg-btn is-quiet is-sm" onClick={() => pick(role, null)}>Swap</button>
                    </div>
                  </div>
                ) : <PersonSearch role={label} workspaceId={null} userId={null} onPick={(x) => pick(role, x)} />}
              </div>
            );
          })}
          <p>Search the sample people, like Gilbert, Marcus or Hill Country, or type a new name and add them.</p>
        </section>
        <section className="sg-form-sec"><h2><span className="sg-num" data-done="0" aria-hidden>3</span>Send</h2>
          {!file ? (
            <details className="sg-fold" open={blanks > 0}>
              <summary><span>{2 - [price, close].filter((x) => !x.trim()).length} filled from the record{blanks ? <b style={{ color: 'var(--sg-warn)' }}>, {blanks} blank</b> : ', nothing blank'}</span></summary>
              <label className="sg-label">Purchase price<input className="sg-input" data-blank={price.trim() ? '0' : '1'} value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Type an amount…" /></label>
              <label className="sg-label">Closing date<input className="sg-input" data-blank={close.trim() ? '0' : '1'} value={close} onChange={(e) => setClose(e.target.value)} placeholder="Type a date…" /></label>
            </details>
          ) : null}
          <details className="sg-fold"><summary>Sign within 7 days · reminders after 1 day, then every 2 · in order</summary><p>On the sample desk these stay as they are.</p></details>
        </section>
        <div className="sg-form-foot">
          <button type="submit" className="sg-btn is-ink" disabled={!people.seller}>{file ? 'Place fields' : 'Send'}</button>
          {!people.seller ? <span className="sg-meta" style={{ margin: 0 }}>Pick the seller to send.</span> : !file && blanks ? <span style={{ color: 'var(--sg-warn)', fontSize: '12.5px', fontWeight: 700 }}>{blanks} blank</span> : null}
        </div>
      </form>
      <div className="sg-canvas" aria-label="Document preview">
        <div className="sg-canvas-bar"><b>{file ? file.name : tpl.label}</b><span>{file ? 'Next you place the signature, date and text fields' : `Filled from the record${blanks ? `, ${blanks} blank` : ''}, updates as you type`}</span></div>
        {file ? <FilePages file={file} /> : <div className="sg-page"><div className="sg-page-html sg-doc" dangerouslySetInnerHTML={{ __html: html }} /></div>}
      </div>
      {editing && file ? (
        <React.Suspense fallback={null}>
          <PdfFieldEditor title={file.name.replace(/\.pdf$/i, '')} sourceUrl={editing} initial={[]}
            roles={[{ role: 'seller', label: `Seller · ${seller || 'not picked'}`, party: 'seller', recipient_type: 'signer' }, { role: 'company', label: 'Buyer (Acme Homes) · Sam Carter', party: 'company', recipient_type: 'signer' }]}
            autoMap={{ name: file.name, kind: 'psa' }} onClose={() => setEditing(null)}
            onSave={async () => ({ ok: true as const })}
            autosave={async () => new Promise<{ ok: true }>((done) => window.setTimeout(() => done({ ok: true }), 300))}
            prepare={{ onSend: async () => { setEditing(null); onToast('Demo desk: fields placed. Sign in to send it for real.'); return { ok: true as const }; } }} />
        </React.Suspense>
      ) : null}
    </div>
  );
}
