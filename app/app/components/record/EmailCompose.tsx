'use client';

// The record's Send email tab, packed the way Follow Up Boss's is: To chips,
// Cc / Bcc, Subject, a row of quick template chips, a formatting toolbar over
// a rich box with the rep's signature already in it, and a footer with
// Attachments and Templates on the left, clear and Send on the right. Sends
// through lib/google sendEmail (Gmail), filed on the seller or buyer; the
// clock writes to scheduled_emails (migration 373) and the scheduled-send
// tick sends it through the same path later.
//
// The box is a contentEditable div driven by execCommand: no editor library,
// and Gmail renders the same tags (b, i, u, ul, ol, a, img, pre).

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Bold, Code, Image as ImageIcon, Italic, Link as LinkIcon, List, ListOrdered, Paperclip, RemoveFormatting, Trash2, Underline, Video, X } from '@/lib/icons';
import type { ClozrView } from '@/app/clozr/view';
import { EmojiButton } from '@/app/components/talkr/EmojiPicker';
import { TemplatePicker } from '@/app/components/templates/TemplatePicker';
import { useTemplates } from '@/app/components/templates/useTemplates';
import { UserAvatar } from '@/components/UserAvatar';
import { gmailSignature, sendEmail, uploadOutgoing, type OutgoingFile } from '@/lib/google';
import { scheduleProblem, sendsLabel } from '@/lib/inbox-schedule';
import { useScheduled } from '@/lib/use-scheduled';
import { takeEmailEdit } from './scheduled-edit';
import { WhenMenu } from './WhenMenu';
import { fieldsUsed, type MessageTemplate } from '@/lib/message-templates';
import { comprReportLink } from '@/lib/compr';
import { renderMerge } from '@/lib/sms';
import { supabase } from '@/lib/supabase';
import { BLOCK_SHELL } from '@/lib/message-templates';
import { brandedEmail, type MailCompany } from '@/supabase/functions/_shared/emails';
import { blankFields, factFields, labelOf } from '@/lib/merge-gaps';
import { MergeGapNotice } from '@/components/MergeGapNotice';
import { displayName, useSession } from '@/lib/session';
import { ghostBtn, primaryBtn } from './ui';
import { parseDollars } from '@/lib/money';
import { lastUnderwriteDecline } from '@/lib/underwrite-decline-write';
import { DECLINE_REASONS, DECLINE_TEMPLATE, type DeclineKey, OFFER_TEMPLATE, createOfferLink, declineText, greetingAt, offerLinkUrl } from '@/lib/offer-email';
import { type EmailContact, PARTY_ROLE_LABEL, loadDealEmailContacts } from '@/lib/deal-parties';

export type EmailTarget = {
  kind: 'seller' | 'buyer';
  name: string; email: string; avatar?: string | null;
  sellerId?: number | null; buyerId?: number | null;
  /** The house the record shows, so the send files there and not on another of the seller's deals. */
  dealId?: number | null;
};

/** FUB's quick chips, matched to the workspace's email templates by name; the rest of the row is the first templates on file. */
const QUICK = ['Introduction', 'Follow up', 'Still buying', 'Nurture lead'];

/** The Accept and Counter links for an offer link, or blanks (the gap notice names them) when there is none. */
const linkFields = (l: { token: string } | null): Record<string, string> =>
  ({ offer_accept_link: l ? offerLinkUrl(l.token, 'accept') : '', offer_counter_link: l ? offerLinkUrl(l.token, 'counter') : '' });

/**
 * A template built from blocks carries its own gray page and white card
 * (lib/message-templates blocksToEmail). Sent as a template it is wrapped in
 * the Acme Homes frame, so only its rows' contents go in the box: no card in a
 * card, and no table rows for the app's zebra striping to paint.
 */
function unwrapBlockShell(html: string): string {
  if (!html.startsWith(BLOCK_SHELL) || typeof DOMParser === 'undefined') return html;
  const card = new DOMParser().parseFromString(html, 'text/html').querySelector('table[width="600"]');
  if (!card) return html;
  const rows = Array.from(card.querySelectorAll(':scope > tbody > tr > td'))
    .filter((td) => !/^height:\s*\d+px/.test(td.getAttribute('style') ?? ''))
    .map((td) => td.innerHTML.trim()).filter(Boolean);
  return rows.length ? rows.join('') : html;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** A typed To address, or null when it is not one. */
const addrOf = (v: string) => { const a = v.trim().replace(/^<|>$/g, '').toLowerCase(); return /^[^\s@<>,"]+@[^\s@<>,"]+\.[^\s@<>,"]+$/.test(a) ? a : null; };
const typedParts = (v: string) => v.split(/[,;\s]+/).filter(Boolean);

const toHtml = (text: string) => text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');

/**
 * `gaps`: where the merge fields come from, so a template with {{beds}} on a
 * house with no beds says so above the box, links to the facts and saves a
 * quick fill to the record. Left out (a buyer), blanks are only named.
 */
export type GapFix = { where: string; open?: () => void; save?: (field: string, value: string) => Promise<{ ok: true } | { ok: false; message?: string }> };

export function EmailCompose({ V, to, mergeFields, onSent, gaps }: { V: ClozrView; to: EmailTarget; mergeFields: Record<string, string>; onSent?: () => void; gaps?: GapFix }) {
  const session = useSession();
  const workspaceId = V.templatesWorkspaceId ?? V.liveIds?.workspaceId ?? null;
  const templates = useTemplates(workspaceId);
  const rep = { name: session.profile?.full_name || displayName(session), phone: session.profile?.phone ?? '', email: session.user?.email ?? '', company: V.workspaceName || '' };
  // The rep's real Gmail signature when Gmail has one (lib/google gmailSignature), else the built one.
  const liveWs = V.liveIds?.workspaceId ?? null;
  const [gmailSig, setGmailSig] = useState<string | null>(null);
  // The workspace's company settings, for Preview: the same frame google-sync sends a template email in.
  const [company, setCompany] = useState<MailCompany | null>(null);
  useEffect(() => {
    if (liveWs == null || !supabase) return;
    let on = true;
    void supabase.from('workspaces').select('name, settings').eq('id', liveWs).maybeSingle().then(({ data }) => {
      const row = data as { name?: string | null; settings?: { company?: MailCompany } | null } | null;
      const c = row?.settings?.company ?? {};
      if (on) setCompany({ ...c, name: c.name || row?.name || 'Acme Homes' });
    });
    return () => { on = false; };
  }, [liveWs]);
  useEffect(() => {
    if (liveWs == null) return;
    let on = true;
    void gmailSignature(liveWs).then((sig) => { if (on) setGmailSig(sig); });
    return () => { on = false; };
  }, [liveWs]);
  // The signature block is not editable: a click on it puts the caret on the line above, so typing never lands inside it.
  const signature = gmailSig
    ? `<p><br></p><div data-signature contenteditable="false">${gmailSig.replace(/<script[\s\S]*?<\/script>/gi, '')}</div>`
    : `<p><br></p><p data-signature contenteditable="false"><strong>${esc(rep.name)}</strong>${rep.company ? `<br><span style="color:#71717a">${esc(rep.company)}</span>` : ''}${rep.phone || rep.email ? `<br>${[rep.phone, rep.email].filter(Boolean).map(esc).join(' · ')}` : ''}</p>`;

  const scheduled = useScheduled(V.liveIds?.workspaceId ?? null);
  // A scheduled email being edited (scheduled-edit.ts) arrives with its words.
  const [edit] = useState(takeEmailEdit);
  // Who it goes to: the record's address to start, which the rep can remove,
  // add to, or swap for anyone on the deal's team.
  // Null until the rep changes it: the To line then follows `to`, which the composer
  // moves to the deal's point of contact once that has loaded (Composer.tsx).
  const [picked, setTo] = useState<string[] | null>(null);
  const [toDraft, setToDraft] = useState('');
  const [team, setTeam] = useState<EmailContact[]>([]);
  useEffect(() => {
    const dealId = to.dealId ?? null;
    if (dealId == null) return;
    let on = true;
    void loadDealEmailContacts(dealId).then((list) => { if (on) setTeam(list); });
    return () => { on = false; };
  }, [to.dealId]);
  // A record with no address of its own (a wholesaler filed as the seller) starts on the deal's seller or wholesaler.
  const teamLead = team.find((c) => c.role === 'seller' || c.role === 'wholesaler')?.email;
  const toList = picked ?? (to.email.includes('@') ? [to.email.trim().toLowerCase()] : teamLead ? [teamLead] : []);
  /** Commits what is typed in the To box. */
  const takeDraft = () => {
    const parts = typedParts(toDraft);
    if (!parts.length) return;
    const bad = parts.find((x) => !addrOf(x));
    if (bad) { setErr(`“${bad}” is not an email address.`); return; }
    setTo([...new Set([...toList, ...parts.map((x) => addrOf(x)!)])]);
    setToDraft('');
    setErr(null);
  };
  /** Everyone it goes to, a typed address not yet committed included; null when that one is not an address. */
  const recipients = (): string[] | null => {
    const parts = typedParts(toDraft);
    if (parts.some((x) => !addrOf(x))) return null;
    return [...new Set([...toList, ...parts.map((x) => addrOf(x)!)])];
  };
  const noTo = toList.length === 0 && !typedParts(toDraft).some((x) => addrOf(x));
  const [cc, setCc] = useState<string | null>(edit?.cc ?? null);
  const [bcc, setBcc] = useState<string | null>(edit?.bcc ?? null);
  // The house's full address until the rep types a subject or picks a template.
  const [subject, setSubject] = useState(edit?.subject ?? mergeFields.full_address ?? '');
  const [files, setFiles] = useState<OutgoingFile[]>(edit?.attachments ?? []);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [picker, setPicker] = useState(false);
  const [empty, setEmpty] = useState(!edit);
  // The editor is found by id when a handler runs: neither a ref (lint forbids reads in render paths) nor state (lint forbids mutating it).
  const editorId = useId();
  const editor = () => (typeof document === 'undefined' ? null : document.getElementById(editorId) as HTMLDivElement | null);
  const fileIn = useRef<HTMLInputElement | null>(null);

  // The signature is in the box from the start; a template drops in above it.
  // When the Gmail signature lands after the box is up, it takes the built one's place, whatever is typed above it.
  useEffect(() => {
    const el = document.getElementById(editorId);
    if (!el) return;
    if (!el.innerHTML) { el.innerHTML = edit?.html || signature; return; }
    const old = el.querySelector('[data-signature]');
    if (!old) return;
    const t = document.createElement('div');
    t.innerHTML = signature;
    const fresh = t.querySelector('[data-signature]');
    if (fresh && fresh.outerHTML !== old.outerHTML) old.replaceWith(fresh);
  }, [editorId, signature, edit]);
  const bodyOf = () => {
    const el = editor();
    if (!el) return { html: '', text: '', written: false };
    // Everything but the signature counts as written, the spacer line above it included: a click lands the caret there.
    const clone = el.cloneNode(true) as HTMLElement;
    clone.querySelector('[data-signature]')?.remove();
    // Select-all or Delete can take the signature out of the box; it still goes out.
    const html = el.querySelector('[data-signature]') ? el.innerHTML : el.innerHTML + signature;
    return { html, text: el.innerText.trim(), written: clone.innerText.trim().length > 0 };
  };
  const onInput = () => setEmpty(!bodyOf().written);
  // A click below the text or on the signature leaves the caret nowhere editable and typing goes nowhere: put it on the first line.
  const settleCaret = () => {
    const el = editor();
    const sel = window.getSelection();
    if (!el || !sel) return;
    const sig = el.querySelector('[data-signature]');
    if (sel.anchorNode && el.contains(sel.anchorNode) && !(sig && sig.contains(sel.anchorNode))) return;
    const r = document.createRange();
    r.setStart(el.firstChild ?? el, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  };

  const cmd = (name: string, value?: string) => { editor()?.focus(); document.execCommand(name, false, value); onInput(); };
  const insertHtml = (html: string) => cmd('insertHTML', html);
  const ask = (what: string) => { const v = window.prompt(what); return v && /^https?:\/\//i.test(v.trim()) ? v.trim() : null; };

  const emailTemplates = useMemo(() => templates.templates.filter((t) => t.channel === 'email' && (t.audience === to.kind || t.audience === 'general')), [templates.templates, to.kind]);
  const chips = useMemo(() => {
    const byName = (q: string) => emailTemplates.find((t) => t.name.toLowerCase().includes(q.toLowerCase()));
    // The offer and decline emails lead on a seller, by exact name.
    const offer = to.kind === 'seller' ? [OFFER_TEMPLATE, DECLINE_TEMPLATE].map((nm) => emailTemplates.find((t) => t.name === nm)).filter((t): t is MessageTemplate => !!t) : [];
    const picked = [...offer, ...QUICK.map((q) => byName(q)).filter((t): t is MessageTemplate => !!t && !offer.includes(t))];
    for (const t of emailTemplates) { if (picked.length >= 4 + offer.length) break; if (!picked.includes(t)) picked.push(t); }
    return picked;
  }, [emailTemplates, to.kind]);
  // The template in the box and what it rendered to, so a quick fill can put
  // the saved value in while the rep has not typed over the template yet.
  const [applied, setApplied] = useState<{ t: MessageTemplate; text: string; reportLink?: string } | null>(null);
  const [filled, setFilled] = useState<Record<string, string>>({});
  // The decline email's reason: the deal's likeliest, until the rep picks another.
  const [declineKey, setDeclineKey] = useState<DeclineKey | 'underwriting'>(V.offerCard.declineGuess);
  // What underwriting typed when it declined this house: the decline email's reason when there is one.
  const [uwDecline, setUwDecline] = useState<{ reason: string; note: string } | null>(null);
  useEffect(() => {
    const dealId = to.dealId ?? null;
    if (liveWs == null || dealId == null || to.kind !== 'seller') return;
    let live = true;
    void lastUnderwriteDecline(liveWs, dealId).then((d) => {
      if (!live || !d) return;
      setUwDecline(d);
      setDeclineKey('underwriting');
    });
    return () => { live = false; };
  }, [liveWs, to.dealId, to.kind]);
  const reasonText = (k: DeclineKey | 'underwriting') => (k === 'underwriting' && uwDecline
    ? [uwDecline.reason, uwDecline.note].filter(Boolean).join('\n\n')
    : declineText(k === 'underwriting' ? V.offerCard.declineGuess : k));
  // The offer link made for this box (one per amount), so re-applying does not make another.
  const [link, setLink] = useState<{ amount: number; token: string } | null>(null);
  const declineReason = reasonText(declineKey);
  const fieldsNow = useMemo((): Record<string, string> => ({ ...mergeFields, ...filled, greeting: greetingAt(new Date(), to.name), decline_reason: declineReason, report_link: applied?.reportLink ?? '' }), [mergeFields, filled, declineReason, to.name, applied?.reportLink]);
  const blank = useMemo(() => (applied ? blankFields([applied.t.subject, applied.t.body_html ?? applied.t.body_text], { ...fieldsNow, ...linkFields(link) }) : []), [applied, fieldsNow, link]);
  const usesOfferLink = (t: MessageTemplate) => /\{\{\s*offer_(accept|counter)_link\s*\}\}/.test(t.body_html ?? t.body_text);
  // No COMPR PDF rides along: it prints COMPR's own offer, not the one in this email.
  const pickTemplate = (t: MessageTemplate) => fillTemplate(t);
  const fillTemplate = async (t: MessageTemplate) => {
    if (busy) return;
    setErr(null);
    const fields = { ...fieldsNow, ...linkFields(link), report_link: '' };
    const sellerId = to.sellerId ?? null;
    if (to.kind === 'seller' && fieldsUsed(t.subject, t.body_html ?? t.body_text).includes('report_link')) {
      if (sellerId == null || to.dealId == null || V.liveIds == null) return setErr('Open the deal you want to share.');
      const draft = editor()?.innerText;
      setBusy('Getting the seller report link…');
      const report = await comprReportLink(V.liveIds.workspaceId, sellerId, 'seller', { dealId: to.dealId, existingOnly: true });
      setBusy(null);
      if (editor()?.innerText !== draft) return;
      if (!report.ok) return setErr(report.message);
      fields.report_link = report.url;
    }
    if (!usesOfferLink(t)) return applyTemplate(t, fields);
    const amount = parseDollars(fieldsNow.offer ?? '').value;
    if (!amount || sellerId == null || workspaceId == null || !V.liveIds?.canWrite || link?.amount === amount) return applyTemplate(t, fields);
    setBusy('Making the offer link…');
    const r = await createOfferLink(V.liveIds.workspaceId, { sellerId, dealId: to.dealId ?? null, amount });
    setBusy(null);
    if (!r.ok) { setErr(`The Accept and Counter links did not save: ${r.message}`); return applyTemplate(t, fields); }
    const next = { amount, token: r.token };
    setLink(next);
    applyTemplate(t, { ...fields, ...linkFields(next) });
  };
  const applyTemplate = (t: MessageTemplate, fields: Record<string, string> = { ...fieldsNow, ...linkFields(link) }) => {
    if (t.subject) setSubject(renderMerge(t.subject, fields));
    // A block-built template sheds its own page and card: the send wraps it in the Acme Homes frame.
    const body = t.body_html ? unwrapBlockShell(renderMerge(t.body_html, fields)) : toHtml(renderMerge(t.body_text, fields));
    const el = editor();
    if (el) el.innerHTML = body + signature;
    // Compared as text: a contentEditable box rewrites its own markup on focus.
    setApplied({ t, text: el?.innerText ?? '', reportLink: fields.report_link });
    setPicker(false);
    onInput();
    el?.focus();
  };
  /** A fact saved from the notice: in the merge set, and in the box when the box is still the template as it went in. */
  const takeFact = (name: string, value: string) => {
    const n = Number(value.replace(/[^0-9.]/g, ''));
    const facts = name === 'property_type' ? { property_type: value } : factFields({ ...readFacts(fieldsNow), [factKey(name)]: Number.isFinite(n) ? n : 0 });
    const next = { ...filled, ...(name === 'property_type' ? facts : Object.fromEntries(Object.entries(facts).filter(([k]) => k === name || k === 'specs' || k === 'beds_baths'))) };
    setFilled(next);
    if (applied && editor()?.innerText === applied.text) applyTemplate(applied.t, { ...fieldsNow, ...next, ...linkFields(link) });
    V.showToast(`${labelOf(name)} saved on ${gaps?.where || 'the property'}`, 'success');
  };
  const clear = () => { const el = editor(); if (el) el.innerHTML = signature; setSubject(''); setFiles([]); setErr(null); setApplied(null); onInput(); };

  const attach = async (list: FileList | null) => {
    if (!list?.length) return;
    if (workspaceId == null) { setErr('Attachments upload on a signed-in workspace.'); return; }
    setBusy('Uploading…');
    for (const f of Array.from(list)) {
      const r = await uploadOutgoing(workspaceId, f);
      if (!r.ok) { setErr(r.message); break; }
      setFiles((xs) => [...xs, r.data]);
    }
    setBusy(null);
  };

  const sendLater = async (at: Date | null): Promise<boolean> => {
    const b = bodyOf();
    setErr(null);
    const problem = scheduleProblem(at);
    if (problem) { setErr(problem); return false; }
    const rcpt = recipients();
    if (!rcpt) { setErr('Fix the address in To first.'); return false; }
    if (!rcpt.length) { setErr('Add who it goes to first.'); return false; }
    if (!b.written) { setErr('Write something above the signature first.'); return false; }
    if (!V.liveIds?.canWrite || workspaceId == null) { V.showToast(`${sendsLabel(at!)} (demo)`); clear(); return true; }
    setBusy('Scheduling…');
    const e = await scheduled.scheduleEmail({
      to: rcpt.join(', '), subject: subject.trim() || mergeFields.full_address || mergeFields.address || 'Following up', html: b.html, sendAt: at!,
      cc: cc?.trim() || null, bcc: bcc?.trim() || null, attachments: files, sellerId: to.sellerId ?? null, buyerId: to.buyerId ?? null,
    });
    setBusy(null);
    if (e) { setErr(e); return false; }
    V.showToast(`${sendsLabel(at!)} to ${to.name}`, 'success');
    clear();
    onSent?.();
    return true;
  };

  const send = async () => {
    const b = bodyOf();
    setErr(null);
    const rcpt = recipients();
    if (!rcpt) return setErr('Fix the address in To first.');
    if (!rcpt.length) return setErr('Add who it goes to first.');
    if (!b.written) return setErr('Write something above the signature first.');
    if (!V.liveIds?.canWrite || workspaceId == null) { V.showToast(`Email to ${to.name} (demo)`); clear(); return; }
    setBusy('Sending…');
    const r = await sendEmail(workspaceId, {
      to: rcpt.join(', '), subject: subject.trim() || mergeFields.full_address || mergeFields.address || 'Following up', body_html: b.html, body_text: b.text,
      cc: cc?.trim() || undefined, bcc: bcc?.trim() || undefined, attachments: files.length ? files : undefined,
      seller_id: to.sellerId ?? null, buyer_id: to.buyerId ?? null, deal_id: to.dealId ?? null,
      // A template email goes out in the Acme Homes frame with the logo; a typed one stays a plain Gmail.
      branded: !!applied,
    });
    setBusy(null);
    if (!r.ok || !r.data.connected || !r.data.ok) {
      setErr(!r.ok ? r.message : !r.data.connected ? 'Connect Gmail in Settings to send email.' : r.data.message ?? 'Gmail refused that send.');
      return;
    }
    V.showToast(`Email sent to ${rcpt.length === 1 ? rcpt[0] : rcpt.length + ' people'}${r.data.tracked ? ' · read receipt on' : ''}`, 'success');
    // An offer emailed before one was logged on the record: log it now, so the record moves to Offer Made.
    if (link && applied && usesOfferLink(applied.t) && !V.offerCard.sent) void V.sendOfferFromSheet(link.amount);
    clear();
    onSent?.();
  };

  const tool = (label: string, icon: React.ReactNode, run: () => void) => (
    <button type="button" className="rec-tool-btn" aria-label={label} title={label} onMouseDown={(e) => e.preventDefault()} onClick={run}>{icon}</button>
  );
  const first = to.name.split(' ')[0];

  return (
    <div className="rec-compose-form rec-email" data-testid="record-email-compose">
      <div className="rec-email-row" style={{ flexWrap: 'wrap', padding: '4px 0' }} data-testid="email-to">
        <label htmlFor="rec-email-to" className="rec-email-k">To</label>
        {toList.map((a) => {
          const own = a === to.email.trim().toLowerCase();
          const who = own ? to.name : team.find((c) => c.email === a)?.name;
          return (
            <span key={a} className="rec-email-chip" title={a} style={own ? undefined : { paddingLeft: '8px' }}>
              {own ? <UserAvatar name={to.name} src={to.avatar || null} size={18} radius="6px" /> : null}
              {who ? `${who} · ${a}` : a}
              <button type="button" className="rec-email-chip-x" aria-label={`Remove ${a}`} title={`Remove ${a}`} onClick={() => setTo(toList.filter((x) => x !== a))}><X size={11} aria-hidden /></button>
            </span>
          );
        })}
        <input id="rec-email-to" className="rec-email-in" style={{ minWidth: '180px' }} value={toDraft} inputMode="email" autoComplete="off"
          placeholder={toList.length ? 'Add another address' : 'Type an email address'}
          onChange={(e) => { setToDraft(e.target.value); setErr(null); }}
          onBlur={takeDraft}
          onKeyDown={(e) => {
            if ((e.key === 'Enter' || e.key === ',' || e.key === ';') && toDraft.trim()) { e.preventDefault(); takeDraft(); }
            else if (e.key === 'Backspace' && !toDraft && toList.length) setTo(toList.slice(0, -1));
          }} />
        {cc === null ? <button type="button" className="rec-link" onClick={() => setCc('')}>Cc</button> : null}
        {bcc === null ? <button type="button" className="rec-link" onClick={() => setBcc('')}>Bcc</button> : null}
      </div>
      {team.some((c) => !toList.includes(c.email)) ? (
        <div className="rec-email-row" style={{ flexWrap: 'wrap', gap: '6px', padding: '4px 0', fontSize: '12px', color: 'var(--meta, #71717a)' }} data-testid="email-to-team">
          <span>On this deal</span>
          {team.filter((c) => !toList.includes(c.email)).map((c) => (
            <button key={c.email} type="button" className="rec-qchip rec-press" title={`Add ${c.email} to To`} onClick={() => setTo([...toList, c.email])}>
              + {c.name} · {PARTY_ROLE_LABEL[c.role] ?? c.role}
            </button>
          ))}
        </div>
      ) : null}
      {cc !== null ? (
        <div className="rec-email-row"><label htmlFor="rec-email-cc" className="rec-email-k">Cc</label><input id="rec-email-cc" className="rec-email-in" value={cc} onChange={(e) => setCc(e.target.value)} placeholder="name@example.com, another@example.com" /></div>
      ) : null}
      {bcc !== null ? (
        <div className="rec-email-row"><label htmlFor="rec-email-bcc" className="rec-email-k">Bcc</label><input id="rec-email-bcc" className="rec-email-in" value={bcc} onChange={(e) => setBcc(e.target.value)} placeholder="name@example.com" /></div>
      ) : null}
      <div className="rec-email-row"><label htmlFor="rec-email-subject" className="rec-email-k">Subject</label><input id="rec-email-subject" className="rec-email-in" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder={mergeFields.full_address || mergeFields.address || 'Subject'} /></div>
      <div className="rec-email-quick" role="group" aria-label="Quick templates">
        {chips.map((t) => <button key={t.id} type="button" className="rec-qchip rec-press" onClick={() => void pickTemplate(t)}>{t.name}</button>)}
        <button type="button" className="rec-qchip rec-press" aria-pressed={picker} onClick={() => setPicker((o) => !o)}>+ Custom</button>
      </div>
      {applied && /\{\{\s*decline_reason\s*\}\}/.test(applied.t.body_html ?? applied.t.body_text) ? (
        <div className="rec-email-row">
          <label htmlFor="rec-email-decline" className="rec-email-k">Reason</label>
          <select id="rec-email-decline" className="rec-email-in" value={declineKey} data-testid="email-decline-reason"
            onChange={(e) => {
              const k = e.target.value as DeclineKey | 'underwriting';
              setDeclineKey(k);
              if (editor()?.innerText === applied.text) applyTemplate(applied.t, { ...fieldsNow, decline_reason: reasonText(k) });
            }}>
            {uwDecline ? <option value="underwriting">Underwriting: {uwDecline.reason.length > 60 ? uwDecline.reason.slice(0, 57) + '…' : uwDecline.reason}</option> : null}
            {DECLINE_REASONS.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </div>
      ) : null}
      {blank.length ? (
        <MergeGapNotice blank={blank} where={gaps?.where || to.name} onOpen={gaps?.open}
          onSave={gaps?.save ? (field, _name, value) => gaps.save!(field, value) : undefined}
          onUse={gaps?.save ? takeFact : undefined} testId="email-merge-gaps" />
      ) : null}
      {picker ? (
        <TemplatePicker channel="email" audience={to.kind} templates={templates.templates} team={templates.team} userId={session.user?.id ?? null}
          loading={templates.loading} error={templates.error} onPick={(t) => void pickTemplate(t)} onManage={() => setPicker(false)} onClose={() => setPicker(false)} />
      ) : null}
      <div className="rec-toolbar" role="toolbar" aria-label="Formatting">
        {tool('Bold', <Bold size={14} aria-hidden />, () => cmd('bold'))}
        {tool('Italic', <Italic size={14} aria-hidden />, () => cmd('italic'))}
        {tool('Underline', <Underline size={14} aria-hidden />, () => cmd('underline'))}
        <span className="rec-toolbar-rule" aria-hidden />
        {tool('Bulleted list', <List size={14} aria-hidden />, () => cmd('insertUnorderedList'))}
        {tool('Numbered list', <ListOrdered size={14} aria-hidden />, () => cmd('insertOrderedList'))}
        <span className="rec-toolbar-rule" aria-hidden />
        {tool('Link', <LinkIcon size={14} aria-hidden />, () => { const u = ask('Link address (https://…)'); if (u) cmd('createLink', u); })}
        {tool('Image', <ImageIcon size={14} aria-hidden />, () => { const u = ask('Image address (https://…)'); if (u) insertHtml(`<img src="${esc(u)}" alt="" style="max-width:100%">`); })}
        {tool('Video link', <Video size={14} aria-hidden />, () => { const u = ask('Video address (https://…)'); if (u) insertHtml(`<a href="${esc(u)}">${esc(u)}</a>`); })}
        <EmojiButton onPick={(e) => insertHtml(esc(e))} />
        <span className="rec-toolbar-rule" aria-hidden />
        {tool('Clear formatting', <RemoveFormatting size={14} aria-hidden />, () => cmd('removeFormat'))}
        {tool('Code', <Code size={14} aria-hidden />, () => cmd('formatBlock', 'pre'))}
      </div>
      <div id={editorId} className="rec-email-box dc17" contentEditable role="textbox" aria-multiline="true" aria-label={'Email to ' + first} data-placeholder={`Write to ${first}…`} onInput={onInput} onFocus={settleCaret} onMouseUp={settleCaret} suppressContentEditableWarning />
      {files.length ? (
        <div className="rec-email-files">
          {files.map((f) => (
            <span key={f.storage_path} className="rec-email-chip">
              <Paperclip size={12} aria-hidden />{f.filename}
              <button type="button" className="rec-email-chip-x" aria-label={`Remove ${f.filename}`} onClick={() => setFiles((xs) => xs.filter((x) => x !== f))}><X size={11} aria-hidden /></button>
            </span>
          ))}
        </div>
      ) : null}
      {err ? <p role="alert" className="rec-smart-hint" style={{ color: 'var(--tx-red, #b91c1c)', margin: '6px 0 0' }}>{err}</p> : null}
      <div className="rec-compose-foot">
        <input ref={fileIn} type="file" multiple hidden aria-hidden onChange={(e) => { void attach(e.target.files); e.target.value = ''; }} />
        <button type="button" className="dc2 rec-press" style={{ ...ghostBtn, height: '28px', display: 'inline-flex', alignItems: 'center', gap: '6px' }} onClick={() => fileIn.current?.click()}><Paperclip size={13} aria-hidden />Attachments</button>
        <button type="button" className="dc2 rec-press" style={{ ...ghostBtn, height: '28px' }} aria-pressed={picker} onClick={() => setPicker((o) => !o)}>Templates</button>
        {applied ? (
          <button type="button" className="dc2 rec-press" style={{ ...ghostBtn, height: '28px' }} data-testid="email-preview"
            title="See the email as it goes out: logo header, this body, navy footer"
            onClick={() => {
              const w = window.open('', '_blank');
              if (!w) { setErr('Allow pop-ups for CLOZR to see the preview.'); return; }
              w.document.write(brandedEmail(company ?? { name: V.workspaceName || 'Acme Homes' }, editor()?.innerHTML ?? '', subject));
              w.document.close();
            }}>Preview</button>
        ) : null}
        <span style={{ flex: 1, minWidth: 0, fontSize: '11.5px', color: 'var(--meta, #71717a)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{busy ?? (toList.length ? `From your Gmail to ${toList.join(', ')}${applied ? ', in the Acme Homes frame' : ''}` : '')}</span>
        <button type="button" className="rec-tool-btn" aria-label="Clear the draft" title="Clear the draft" onClick={clear}><Trash2 size={14} aria-hidden /></button>
        <span className="rec-split-btn" style={{ position: 'relative' }}>
          <button type="button" className="dc3 rec-press" disabled={!!busy || empty || noTo} title={noTo ? 'Add who it goes to' : empty ? 'Write something first' : undefined}
            style={{ ...primaryBtn, height: '30px', borderRadius: '8px 0 0 8px', opacity: busy || empty || noTo ? 0.5 : 1 }} onClick={() => void send()}>
            {busy === 'Sending…' ? 'Sending…' : busy === 'Scheduling…' ? 'Scheduling…' : 'Send email'}
          </button>
          <WhenMenu disabled={!!busy || empty || noTo} title={noTo ? 'Add who it goes to' : empty ? 'Write something first' : 'Send later'} onPick={sendLater} />
        </span>
      </div>
    </div>
  );
}

/** The facts already in a merge set, as numbers, so a quick fill can rebuild {{specs}} around them. */
function readFacts(f: Record<string, string>) {
  const n = (v: string | undefined) => Number((v ?? '').replace(/[^0-9.]/g, '')) || 0;
  return { beds: n(f.beds), baths: n(f.baths), sqft: n(f.sqft), year: n(f.year_built), type: f.property_type || '' };
}
const factKey = (name: string) => (name === 'year_built' ? 'year' : name);
