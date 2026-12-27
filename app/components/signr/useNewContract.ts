// The new-contract engine shared by Signr's composer and the record card:
// templates and uploads, recipients, fill-ins, CRM tie and send. Moved out of
// ContractsCard's NewContract unchanged, so both screens send the same way.
'use client';

import { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import {
  type ContractKind, type ContractRow, type DocTemplate, type RenderResult, type SignerInput, type SignerLink,
  createClozr, listDocTemplates, renderClozr, type DocFolder, type LibraryTemplate, guessKind, templateFolders,
} from '@/lib/contracts';
import { createPdfClozr, isPdfTemplate, uploadDocSource } from '@/lib/pdf-docs';
import { buyerContactProblem } from '@/lib/buyer-contact';
import { type CrmChoice, type Unsaved } from '@/components/SaveToCrmDialog';
import { type Contact, type ContactLink, isLinked, linkOf } from '@/lib/contact-search';
import { saveRecipientToCrm, tieContractToCrm } from '@/lib/contract-recipients';

export type Party = { name?: string | null; email?: string | null; phone?: string | null } | null | undefined;

export type Choice = { id: string; label: string; engine: 'clozr' | 'upload'; clozr?: DocTemplate };
export type Remind = 'default' | 'daily' | 'off' | 'template';
export const SIGN_BY = [3, 7, 14, 30];
/** A template's own sign-by days, order and reminders (migration 115), as the form's starting values. */
export function templateDefaults(t: DocTemplate | undefined): { expires: number; orderMode: 'parallel' | 'sequential'; remind: Remind } {
  const x = t as LibraryTemplate | undefined;
  const p = x?.reminder_policy;
  const remind: Remind = !p ? 'default'
    : !p.first_after_days && !p.repeat_every_days ? 'off'
    : p.first_after_days === 1 && p.repeat_every_days === 1 ? 'daily'
    : p.first_after_days === 1 && p.repeat_every_days === 2 ? 'default' : 'template';
  return { expires: x?.default_expiry_days || 14, orderMode: x?.default_signing_order === 'sequential' ? 'sequential' : 'parallel', remind };
}
/** An edit to a template recipient; `unlinked` means the sender cleared the CRM link. */
export type SignerEdit = Partial<SignerInput> & { unlinked?: boolean };
export type Extra = { name: string; email: string; phone: string; type: 'cc' | 'viewer' | 'approver'; delivery: 'email' | 'sms' | 'both'; link: ContactLink | null };
export const NO_LINK: ContactLink = { seller_id: null, buyer_id: null, vendor_id: null, user_id: null };
export const linkFields = (l: ContactLink | null | undefined): ContactLink => ({ ...NO_LINK, ...(l ?? {}) });
/** A recipient on a one-off uploaded PDF: signs, or only fills in fields. */
export type UploadRecip = { role: string; label: string; name: string; email: string; phone: string; company?: string; type: 'signer' | 'filler';
  /** The Clozr record picked from search (seller, buyer, vendor, teammate). */
  link?: ContactLink | null };
/** What a template role does on this contract: signs, fills in only (PDF), or gets a copy (CC). */
export type RoleType = 'signer' | 'filler' | 'cc';
/** The numbered step headings: recipients, details, send. */
export function useNewContract({ workspaceId, sellerId, dealId, buyerId, seller, buyer, onToast, onDone, startTemplateId = null, startFile = null, startKind, manualRecipients = false }: {
  workspaceId: number; sellerId: number | null; dealId: number | null; buyerId: number | null; seller: Party; buyer: Party; startTemplateId?: number | null; startFile?: File | null;
  onToast: (m: string) => void; onDone: (c: ContractRow, links?: SignerLink[], placeFields?: boolean) => void;
  startKind?: ContractKind; manualRecipients?: boolean;
}) {
  const [choices, setChoices] = useState<Choice[] | null>(null);
  const [choiceId, setChoiceId] = useState('');
  const [kind, setKind] = useState<ContractKind>('offer');
  const [render, setRender] = useState<{ id: string; r: RenderResult } | null>(null);
  const [signerEdits, setSignerEdits] = useState<Record<string, SignerEdit>>({});
  const [fills, setFills] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [needsNotary, setNeedsNotary] = useState(false);
  const [notaryMode, setNotaryMode] = useState<'digital' | 'wet' | 'vendor'>('digital');
  const [notaryVendor, setNotaryVendor] = useState('');
  const [expires, setExpires] = useState(14);
  const [orderMode, setOrderMode] = useState<'parallel' | 'sequential'>('parallel');
  const [remind, setRemind] = useState<Remind>('default');
  const [folders, setFolders] = useState<DocFolder[]>([]);
  const [tplQuery, setTplQuery] = useState('');
  const [extras, setExtras] = useState<Extra[]>([]);
  // "Save as a new Person or Buyer?" before sending, for recipients typed in by hand.
  const [askCrm, setAskCrm] = useState<Unsaved[] | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [, setPreviewToSend] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ contract: ContractRow; signers: SignerLink[]; emailed: number; texted?: number; awaiting_approval?: boolean } | null>(null);
  // PDF overlay: a one-off upload, and who signs or fills in on PDF templates.
  // A document handed in from the Contracts drop zone (already a PDF) is chosen from the start.
  const [upFile, setUpFile] = useState<File | null>(startFile);
  const [upName, setUpName] = useState(startFile ? startFile.name.replace(/\.pdf$/i, '') : '');
  const [converting, setConverting] = useState(false);
  /** The document to send: a PDF as it is, a Word file made into a PDF of its own pages (lib/docx-pdf). */
  async function takeUpload(f: File) {
    const isPdf = /\.pdf$/i.test(f.name) || f.type === 'application/pdf';
    if (!isPdf && !/\.(docx|txt|md)$/i.test(f.name)) return onToast(/\.(doc|pages|rtf|odt)$/i.test(f.name) ? 'Save it as a PDF or .docx first.' : 'Drop a PDF or a Word (.docx) file.');
    const base = f.name.replace(/\.[^.]+$/, '');
    setUpName((n) => n || base); setKind(guessKind(f.name));
    if (isPdf) return setUpFile(f);
    setConverting(true);
    try { setUpFile(await (await import('@/lib/docx-pdf')).docToPdf(f)); }
    catch (e) { onToast((e as Error).message || 'Could not read that file.'); }
    finally { setConverting(false); }
  }
  const [upRecips, setUpRecips] = useState<UploadRecip[] | null>(null);
  const [rtypes, setRtypes] = useState<Record<string, RoleType>>({});
  // Opened on a template picked a step earlier: show its name, not a second template menu.
  const [changingTpl, setChangingTpl] = useState(false);

  useEffect(() => {
    let live = true;
    (async () => {
      const [cz, fs] = await Promise.all([listDocTemplates(workspaceId), templateFolders(workspaceId)]);
      if (!live) return;
      if (fs.ok) setFolders(fs.data.folders);
      const clozr = (Array.isArray(cz) ? cz : []).map((t) => ({ id: `c${t.id}`, label: t.name, engine: 'clozr' as const, clozr: t }));
      const upload: Choice[] = [{ id: 'upload', label: 'Upload a document (PDF or Word)', engine: 'upload' }];
      const list: Choice[] = [...clozr, ...upload];
      setChoices(list);
      // Picked on the record's template list: start on that one.
      const first = clozr.find((c) => c.clozr.id === startTemplateId)
        ?? (startTemplateId == null && startKind ? clozr.find((c) => c.clozr.kind === startKind) : undefined)
        ?? clozr[0];
      // -1: "Upload a one-off PDF instead" on the template list.
      setChoiceId(startTemplateId === -1 ? 'upload' : first?.id ?? list[0].id);
      setKind(startFile ? guessKind(startFile.name) : (first?.clozr.kind as ContractKind) ?? 'offer');
      const d = templateDefaults(first?.clozr);
      setExpires(d.expires); setOrderMode(d.orderMode); setRemind(d.remind);
    })();
    return () => { live = false; };
  }, [workspaceId, startTemplateId, startFile, startKind]);

  const choice = choices?.find((c) => c.id === choiceId) ?? null;
  // A seller or buyer picked in the recipients fills the details from their own record and deal.
  const partyOfRole = (role: string) => ((choice?.clozr?.signers ?? []) as { role: string; party?: string }[]).find((r) => r.role === role)?.party;
  const pickedId = (party: 'seller' | 'buyer') => {
    const e = Object.entries(signerEdits).find(([role, x]) => partyOfRole(role) === party && (party === 'seller' ? x.seller_id : x.buyer_id));
    return e ? Number(party === 'seller' ? e[1].seller_id : e[1].buyer_id) : null;
  };
  const rSeller = sellerId ?? pickedId('seller');
  const rBuyer = buyerId ?? pickedId('buyer');

  // A CLOZR template renders on selection so the signer list and fill-ins appear.
  useEffect(() => {
    if (!choice?.clozr) return;
    let live = true;
    const id = choice.id;
    void renderClozr(workspaceId, { templateId: choice.clozr.id, sellerId: rSeller, dealId, buyerId: rBuyer }).then((r) => {
      if (!live) return;
      if (!r.ok) { onToast(r.message); return; }
      setRender({ id, r: r.data });
    });
    return () => { live = false; };
  }, [choice, workspaceId, rSeller, dealId, rBuyer, onToast]);

  const rendered = render && render.id === choiceId ? render.r : null;
  const mapped = (rendered?.used ?? []).flatMap((name) => {
    const value = rendered?.tokens.find((t) => t.name === name)?.value;
    return value ? [{ name, value }] : [];
  });
  // A role filled from this record is linked to it until the sender picks or types someone else.
  const autoLink = (s: SignerInput): ContactLink | null => {
    const e = signerEdits[s.role];
    if (e?.unlinked) return null;
    if (e && ((e.name !== undefined && e.name !== s.name) || (e.email !== undefined && e.email !== s.email))) return null;
    if (s.party === 'seller' && sellerId) return { seller_id: sellerId };
    if (s.party === 'buyer' && buyerId) return { buyer_id: buyerId };
    return null;
  };
  const signerRows: SignerInput[] = (rendered?.signers ?? []).map((s) => {
    const { unlinked: _unlinked, ...e } = signerEdits[s.role] ?? {};
    void _unlinked;
    const picked = isLinked(e as ContactLink) ? null : autoLink(s);
    // Nobody is put on the company's lines from Settings: the sender picks who signs (a teammate, or anyone).
    const base = s.party === 'company' ? { ...s, name: '', email: '', phone: '' } : s;
    return { ...base, ...e, ...(picked ?? {}) };
  });
  const pickSigner = (role: string, c: Contact) => setSignerEdits((x) => ({ ...x, [role]: { ...x[role], name: c.name, email: c.email ?? '', phone: c.phone ?? '', company: c.company ?? x[role]?.company ?? '', ...linkFields(linkOf(c)), unlinked: false } }));
  const typeSigner = (role: string, name: string) => setSignerEdits((x) => {
    const cur = x[role] ?? {};
    // Typing over a picked person makes it someone new: drop the link.
    const row = signerRows.find((s) => s.role === role);
    if (manualRecipients && row && isLinked(row) && name !== row.name) {
      return { ...x, [role]: { ...cur, name, email: '', phone: '', ...NO_LINK, unlinked: true } };
    }
    return { ...x, [role]: isLinked(cur as ContactLink) ? { ...cur, name, ...NO_LINK, unlinked: true } : { ...cur, name } };
  });
  const fillNames = (rendered?.missing ?? []).filter((n) => !n.startsWith('Company.'));
  const companyMissing = (rendered?.missing ?? []).filter((n) => n.startsWith('Company.'));
  const tokens = Object.entries(fills).filter(([, v]) => v.trim()).map(([name, value]) => ({ name, value: value.trim() }));
  // A buyer signing needs a phone and an email on the row, same as adding a buyer.
  // The end buyer, from the template's own map: on a purchase agreement the "Buyer" is our company, and that signer is not asked for a buyer's phone.
  const buyerParty = new Set(((choice?.clozr?.signers ?? []) as unknown as { role?: string; party?: string }[]).filter((r) => r.party === 'buyer').map((r) => String(r.role)));
  const buyerRole = (role: string) => buyerParty.has(role);
  const isBuyerRow = (s: SignerInput) => buyerRole(s.role) && (!s.optional || !!(s.name || s.email || s.phone || '').trim());
  const buyerGap = signerRows.map((s) => (
    !s.signs_offline && isBuyerRow(s) && (!manualRecipients || s.buyer_id) ? buyerContactProblem(s) : null
  )).find(Boolean) ?? null;
  const companyRole = (s: SignerInput) => s.party === 'company' && !s.optional;
  const pdfTpl = isPdfTemplate(choice?.clozr) ? choice?.clozr ?? null : null;
  const tplRoles = (choice?.clozr?.signers ?? []) as { role: string; recipient_type?: string | null }[];
  const rtypeOf = (role: string): RoleType => {
    if (rtypes[role]) return rtypes[role];
    const t = tplRoles.find((r) => r.role === role)?.recipient_type;
    return t === 'filler' ? 'filler' : t === 'cc' ? 'cc' : 'signer';
  };
  // What goes to the server: a template role marked CC is copied, never asked to sign.
  const signersOut = (): SignerInput[] => signerRows.map((s) => {
    if (s.signs_offline) return { role: s.role, signs_offline: true };
    const t = rtypeOf(s.role);
    return t === 'cc' ? { ...s, recipient_type: 'cc' } : pdfTpl ? { ...s, recipient_type: t as SignerInput['recipient_type'] } : s;
  });
  const defaultUpRecips = (): UploadRecip[] => {
    const out: UploadRecip[] = [];
    // A teammate or vendor picked as who it is for rides in the seller slot with no record id: they sign, not as the seller.
    if (seller?.name || seller?.email) out.push({ role: sellerId ? 'seller' : 'signer1', label: sellerId ? 'Seller' : 'Signer', name: seller?.name ?? '', email: seller?.email ?? '', phone: seller?.phone ?? '', type: 'signer' });
    if (buyer?.name || buyer?.email) out.push({ role: 'buyer', label: 'Buyer', name: buyer?.name ?? '', email: buyer?.email ?? '', phone: buyer?.phone ?? '', type: 'signer' });
    return out.length ? out : [{ role: 'signer1', label: 'Signer', name: '', email: '', phone: '', type: 'signer' }];
  };
  const upList = upRecips ?? defaultUpRecips();
  const valid = choice?.engine === 'clozr'
    ? signerRows.some((s) => !s.signs_offline && (manualRecipients || !s.optional) && rtypeOf(s.role) !== 'cc' && (s.email || s.name || '').trim()) && !buyerGap
      && !signerRows.some((s) => companyRole(s) && rtypeOf(s.role) !== 'cc' && !(s.name || s.email || '').trim())
    : choice?.engine === 'upload'
      ? !!upFile && !converting && upList.some((r) => r.name.trim() || r.email.trim())
      : false;
  // A draft keeps whatever is there so far: only the server's own rule (someone named) holds it back, not the send checks.
  const draftable = choice?.engine === 'clozr'
    ? !!rendered && signerRows.some((s) => !s.signs_offline && rtypeOf(s.role) !== 'cc' && (s.email || s.name || '').trim())
    : valid;
  /** The sender typed or picked something worth keeping (not only opened a template). */
  const hasInput = Object.keys(signerEdits).length > 0 || Object.values(fills).some((v) => v.trim()) || !!message.trim() || extras.length > 0 || !!upFile || !!upRecips;

  async function doPreview(thenSend: boolean) {
    if (!choice?.clozr) return;
    setBusy('preview');
    const r = await renderClozr(workspaceId, { templateId: choice.clozr.id, sellerId, dealId, buyerId, tokens });
    setBusy(null);
    if (!r.ok) return onToast(r.message);
    setRender({ id: choice.id, r: r.data });
    setPreviewToSend(thenSend);
    setPreview(r.data.html);
  }
  /** Keep selected CRM records attached. The record card can also save typed counterparties. */
  async function tie() {
    const rows = signersOut();
    if (rows.some((r) => r.signs_offline)) return { rows, ids: { sellerId: rSeller, dealId, buyerId: rBuyer } };
    const { data: auth } = supabase ? await supabase.auth.getUser() : { data: { user: null } };
    const t = await tieContractToCrm(workspaceId, rows, { sellerId, dealId, buyerId }, auth.user?.id ?? null, !manualRecipients);
    if (!t.ok) { onToast(t.message); return null; }
    if (t.saved.length) onToast(`Added to the CRM and the deal: ${t.saved.join(', ')}`);
    return t;
  }

  /** Saves or sends; `closing` saves a draft on the way out of the composer and hands it back without opening anything. True when it saved. */
  async function go(send: boolean, crm?: Record<string, CrmChoice>, review = false, uploadHasOfflineSigners = false, closing = false): Promise<boolean | void> {
    if (!choice) return;
    // Uploaded PDFs and PDF templates: fields placed on the pages (migration 113).
    if (choice.engine === 'upload' || pdfTpl) {
      setBusy(send ? 'send' : 'draft');
      try {
        const extraRows: SignerInput[] = extras.filter((e) => e.email.trim() || e.name.trim()).map((e, i) => ({
          role: `extra${i + 1}`, extra: true, recipient_type: e.type, name: e.name.trim() || null, email: e.email.trim() || null, phone: e.phone.trim() || null,
          delivery: e.delivery, label: e.type === 'cc' ? 'CC' : e.type === 'approver' ? 'Approver' : 'Viewer', ...(e.link ?? {}),
        }));
        const tplPolicy = (choice.clozr as LibraryTemplate | undefined)?.reminder_policy ?? null;
        const reminders = remind === 'off' ? { first_after_days: 0, repeat_every_days: 0 } : remind === 'daily' ? { first_after_days: 1, repeat_every_days: 1 } : remind === 'template' ? tplPolicy : tplPolicy ? { first_after_days: 1, repeat_every_days: 2 } : null;
        const notary = needsNotary ? { needs: true, mode: notaryMode, vendor: notaryVendor || null } : null;
        if (choice.engine === 'upload') {
          // Upload the file, save a draft, then open the field editor on it: fields are placed before it goes out.
          if (!upFile) return onToast('Choose a document first.');
          const up = await uploadDocSource(workspaceId, upFile, 'uploads');
          if (!up.ok) return onToast(up.message);
          const used = new Set<string>();
          const people = upList.filter((r) => r.name.trim() || r.email.trim()).map((r, i) => {
            let role = (r.label || r.role).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `signer${i + 1}`;
            while (used.has(role)) role = `${role}_${i + 1}`;
            used.add(role);
            return { role, label: r.label.trim() || 'Signer', name: r.name.trim() || null, email: r.email.trim() || null, phone: r.phone.trim() || null, company: (r.company ?? '').trim() || null, recipient_type: r.type, ...(r.link ?? {}) };
          });
          const r = await createPdfClozr(workspaceId, { sourcePath: up.data, kind, name: upName.trim() || upFile.name.replace(/\.pdf$/i, ''), sellerId, dealId, buyerId, signers: [...people, ...extraRows], message: message || null, expiresDays: expires, send: false, orderMode, reminders, notary, hasOfflineSigners: uploadHasOfflineSigners });
          if (!r.ok) return onToast(r.message);
          if (closing) { onDone(r.data.contract); return true; }
          onToast('Draft saved · place the fields, then send it from Drafts');
          onDone(r.data.contract, r.data.signers, true);
          return true;
        }
        if (pdfTpl) {
          const t = await tie();
          if (!t) return;
          const r = await createPdfClozr(workspaceId, { templateId: pdfTpl.id, sellerId: t.ids.sellerId, dealId: t.ids.dealId, buyerId: t.ids.buyerId, signers: [...t.rows, ...extraRows], tokens, message: message || null, expiresDays: expires, send: send && !review, orderMode, reminders, notary });
          if (!r.ok) return onToast(r.message);
          // Review on the document: the draft opens on its pages, filled in, to change anything and send from there.
          if (review) { onDone(r.data.contract, r.data.signers, true); return true; }
          if (closing) { onDone(r.data.contract); return true; }
          setResult(r.data);
          const skipped = r.data.skipped.length ? ` · ${r.data.skipped.length} field${r.data.skipped.length === 1 ? '' : 's'} had nobody to fill them` : '';
          onToast((!send ? 'Saved to Drafts' : r.data.awaiting_approval ? 'Sent to the approver first · it goes out for signature when approved' : r.data.emailed || r.data.texted ? `Sent · ${[r.data.emailed ? `${r.data.emailed} email${r.data.emailed === 1 ? '' : 's'}` : null, r.data.texted ? `${r.data.texted} text${r.data.texted === 1 ? '' : 's'}` : null].filter(Boolean).join(', ')} out` : 'Ready · copy each signing link and text or email it') + skipped);
          return true;
        }
      } finally { setBusy(null); }
      return;
    }
    if (choice.clozr) {
      const extraRows: SignerInput[] = extras.filter((e) => e.email.trim() || e.name.trim()).map((e, i) => ({
        role: `extra${i + 1}`, extra: true, recipient_type: e.type, name: e.name.trim() || null, email: e.email.trim() || null, phone: e.phone.trim() || null,
        delivery: e.delivery, label: e.type === 'cc' ? 'CC' : e.type === 'approver' ? 'Approver' : 'Viewer', ...(e.link ?? {}),
      }));
      setBusy(send ? 'send' : 'draft');
      try {
        const t = await tie();
        if (!t) return;
        const everyone = [...t.rows, ...extraRows];
        const saved = new Map<string, ContactLink>();
        for (const [key, kind] of Object.entries(crm ?? {})) {
          if (kind === 'skip') continue;
          const s = everyone.find((x) => x.role === key);
          if (!s?.name) continue;
          const { data: auth } = supabase ? await supabase.auth.getUser() : { data: { user: null } };
          const r = await saveRecipientToCrm(workspaceId, { name: s.name, email: s.email, phone: s.phone }, kind, auth.user?.id ?? null);
          if (!r.ok) { onToast(`${s.name}: ${r.message}`); continue; }
          saved.set(key, r.link);
        }
        setAskCrm(null);
        const withLinks = (rows: SignerInput[]) => rows.map((s) => (saved.has(s.role) ? { ...s, ...saved.get(s.role) } : s));
        const reminders = remind === 'off' ? { first_after_days: 0, repeat_every_days: 0 } : remind === 'daily' ? { first_after_days: 1, repeat_every_days: 1 } : remind === 'template' ? (choice.clozr as LibraryTemplate).reminder_policy ?? null
          // Said out loud when the template has its own policy, so the function does not apply that instead.
          : (choice.clozr as LibraryTemplate).reminder_policy ? { first_after_days: 1, repeat_every_days: 2 } : null;
        const r = await createClozr(workspaceId, { templateId: choice.clozr.id, sellerId: t.ids.sellerId, dealId: t.ids.dealId, buyerId: t.ids.buyerId, signers: withLinks(everyone), tokens, message: message || null, expiresDays: expires, send, orderMode, reminders, notary: needsNotary ? { needs: true, mode: notaryMode, vendor: notaryVendor || null } : null });
        if (!r.ok) return onToast(r.message);
        if (closing) { onDone(r.data.contract); return true; }
        setResult(r.data);
        onToast(!send ? 'Saved to Drafts' : r.data.awaiting_approval ? 'Sent to the approver first · it goes out for signature when approved'
          : r.data.emailed || r.data.texted ? `Sent · ${[r.data.emailed ? `${r.data.emailed} email${r.data.emailed === 1 ? '' : 's'}` : null, r.data.texted ? `${r.data.texted} text${r.data.texted === 1 ? '' : 's'}` : null].filter(Boolean).join(', ')} out` : 'Ready · copy each signing link and text or email it');
        if (r.data.failed?.length) onToast(`Some texts did not go: ${r.data.failed.map((f) => f.reason).join('; ')}`);
        return true;
      } finally { setBusy(null); }
    }
  }

  return { choices, setChoices, choiceId, setChoiceId, kind, setKind, render, setRender, signerEdits, setSignerEdits, fills, setFills, message, setMessage, needsNotary, setNeedsNotary, notaryMode, setNotaryMode, notaryVendor, setNotaryVendor, expires, setExpires, orderMode, setOrderMode, remind, setRemind, folders, setFolders, tplQuery, setTplQuery, extras, setExtras, askCrm, setAskCrm, preview, setPreview, setPreviewToSend, busy, setBusy, result, setResult, upFile, setUpFile, upName, setUpName, converting, setConverting, takeUpload, upRecips, setUpRecips, rtypes, setRtypes, changingTpl, setChangingTpl, choice, partyOfRole, pickedId, rSeller, rBuyer, rendered, mapped, autoLink, signerRows, pickSigner, typeSigner, fillNames, companyMissing, tokens, buyerParty, buyerRole, isBuyerRow, buyerGap, companyRole, pdfTpl, tplRoles, rtypeOf, signersOut, defaultUpRecips, upList, valid, draftable, hasInput, doPreview, tie, go };
}
