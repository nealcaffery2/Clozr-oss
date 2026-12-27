// Settings > Contracts > Signing emails and texts. The colors, logo and wording
// a signer sees, saved at workspaces.settings.company.brand. The preview is the
// real renderer the server sends with (supabase/functions/_shared/emails.ts),
// so what shows here is what arrives.
'use client';

import React, { useId, useState } from 'react';
import { Button } from '@/components/ds/Button';
import {
  type BrandText, type EmailKey, type MailBrand, type SmsKey,
  BRAND_DEFAULTS, EMAIL_DEFAULTS, EMAIL_FIELDS, SMS_DEFAULTS, brandProblems, cleanBrand, isHex, smsFields,
} from '@/supabase/functions/_shared/branding';
import { type MailCompany, completedEmail, signingEmail } from '@/supabase/functions/_shared/emails';
import { codeText, signingText } from '@/supabase/functions/_shared/docs-people';

const EMAILS: [EmailKey, string][] = [['request', 'Email: signature request'], ['reminder', 'Email: reminder'], ['completed', 'Email: everyone signed']];
const TEXTS: [SmsKey, string][] = [['request', 'Text: signing link'], ['reminder', 'Text: reminder'], ['approval', 'Text: approval request'], ['code', 'Text: access code']];
const COLORS: ['action' | 'heading' | 'page', string][] = [['action', 'Button color'], ['heading', 'Heading color'], ['page', 'Background color']];
const PARTS: [keyof BrandText, string][] = [['subject', 'Subject'], ['heading', 'Heading'], ['intro', 'Opening line'], ['button', 'Button label']];

const SAMPLE = { doc: '412 Maple St purchase agreement', signer: 'Jordan Lee', url: 'https://example.com/sign/?t=sample' };

function preview(company: MailCompany, key: EmailKey) {
  if (key === 'completed') {
    return completedEmail({ company, contractName: SAMPLE.doc, recipientName: SAMPLE.signer, pdfUrl: SAMPLE.url, url: SAMPLE.url, sha256: null, signers: [{ name: SAMPLE.signer, label: 'Seller', signedAt: null }] });
  }
  return signingEmail({ company, contractName: SAMPLE.doc, signerName: SAMPLE.signer, role: 'Seller', url: SAMPLE.url, senderName: null, reminder: key === 'reminder' });
}

export function SigningBrand({ company, readOnly, onSave }: {
  company: MailCompany; readOnly: boolean;
  onSave: (brand: MailBrand | undefined) => Promise<{ ok: boolean; message?: string }>;
}) {
  const uid = useId();
  const [draft, setDraft] = useState<MailBrand | null>(null);
  const [message, setMessage] = useState('email.request');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const b: MailBrand = draft ?? company.brand ?? {};
  const problems = brandProblems(b);
  const change = (next: MailBrand) => { setDraft(next); setNote(null); };

  const [channel, key] = message.split('.') as ['email' | 'sms', string];
  const live: MailCompany = { ...company, name: company.name || 'Acme Homes', brand: b };
  const mail = channel === 'email' ? preview(live, key as EmailKey) : null;
  const text = channel === 'sms'
    ? key === 'code' ? codeText(live.name, SAMPLE.doc, '482913', b)
      : signingText({ company: live.name, name: SAMPLE.signer, doc: SAMPLE.doc, url: SAMPLE.url, reminder: key === 'reminder', approve: key === 'approval', brand: b })
    : '';

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!draft || busy) return;
    const first = Object.keys(problems)[0];
    if (first) {
      const [ch, k] = first.split('.');
      if (k) setMessage(`${ch}.${k}`);
      setNote({ ok: false, text: 'Fix the marked field, then save again.' });
      return;
    }
    setBusy(true);
    const r = await onSave(cleanBrand(draft));
    setBusy(false);
    setNote({ ok: r.ok, text: r.ok ? 'Saved. The next email or text uses it.' : r.message ?? 'Could not save. Check your connection and try again.' });
    if (r.ok) setDraft(null);
  }

  const field = (id: string, label: string, value: string, onChange: (v: string) => void, o: { placeholder?: string; hint?: string; rows?: number; before?: React.ReactNode } = {}) => {
    const fid = `${uid}-${id}`;
    const err = problems[id];
    const props = {
      id: fid, value, disabled: readOnly, placeholder: o.placeholder, 'aria-invalid': !!err || undefined,
      'aria-describedby': err || o.hint ? `${fid}-d` : undefined, className: 'sb-field',
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(e.target.value),
    };
    return (
      <div>
        <label htmlFor={fid} className="sb-label">{label}</label>
        <div className="sb-row">{o.before}{o.rows ? <textarea {...props} rows={o.rows} /> : <input {...props} />}</div>
        {err || o.hint ? <p id={`${fid}-d`} className={err ? 'sb-hint sb-err' : 'sb-hint'}>{err ?? o.hint}</p> : null}
      </div>
    );
  };

  const fields = channel === 'email' ? EMAIL_FIELDS : smsFields(key as SmsKey);
  return (
    <form onSubmit={save} className="sb-card" noValidate>
      <style>{CSS}</style>
      <h2 className="sb-title">Signing emails and texts</h2>
      <p className="sb-lede">
        What a signer sees when a document goes out: your colors and logo on the emails and the signing page, and your words in each message. Leave a box empty to use the standard wording.
        {readOnly ? ' Only an owner or admin can change this.' : ''}
      </p>
      <div className="sb-cols">
        <div className="sb-stack">
          <div className="sb-colors">
            {COLORS.map(([k, label]) => (
              <React.Fragment key={k}>
                {field(k, label, b[k] ?? '', (v) => change({ ...b, [k]: v }), {
                  placeholder: BRAND_DEFAULTS[k],
                  before: <input type="color" aria-label={`Pick the ${label.toLowerCase()}`} disabled={readOnly} className="sb-swatch"
                    value={isHex(b[k]) ? b[k]!.trim().toLowerCase() : BRAND_DEFAULTS[k].toLowerCase()} onChange={(e) => change({ ...b, [k]: e.target.value.toUpperCase() })} />,
                })}
              </React.Fragment>
            ))}
          </div>
          {field('logo_url', 'Logo link', b.logo_url ?? '', (v) => change({ ...b, logo_url: v }), {
            placeholder: 'https://yourcompany.com/logo.png', hint: 'A PNG or JPEG on your website, about 380 px wide. Mail apps block the uploaded letterhead logo, so emails need a link.',
          })}
          {field('credit', 'Footer line', b.credit ?? BRAND_DEFAULTS.credit, (v) => change({ ...b, credit: v }), { hint: 'Clear it to show no product name. The legal notice under it always stays.' })}
          <div>
            <label htmlFor={`${uid}-message`} className="sb-label">Message to edit</label>
            <select id={`${uid}-message`} value={message} onChange={(e) => setMessage(e.target.value)} className="sb-field">
              {EMAILS.map(([k, l]) => <option key={k} value={`email.${k}`}>{l}</option>)}
              {TEXTS.map(([k, l]) => <option key={k} value={`sms.${k}`}>{l}</option>)}
            </select>
          </div>
          {channel === 'email' ? PARTS.map(([f, label]) => {
            const k = key as EmailKey;
            return (
              <React.Fragment key={`${k}.${f}`}>
                {field(`email.${k}.${f}`, label, b.email?.[k]?.[f] ?? '', (v) => change({ ...b, email: { ...b.email, [k]: { ...b.email?.[k], [f]: v } } }), {
                  placeholder: EMAIL_DEFAULTS[k][f] || undefined, rows: f === 'intro' ? 3 : undefined,
                  hint: f === 'intro' ? 'Empty: Clozr writes one that names the sender and the due date.' : undefined,
                })}
              </React.Fragment>
            );
          }) : field(`sms.${key}`, 'Text message', b.sms?.[key as SmsKey] ?? '', (v) => change({ ...b, sms: { ...b.sms, [key]: v } }), { placeholder: SMS_DEFAULTS[key as SmsKey], rows: 4 })}
          <p className="sb-hint">Fields you can use: {fields.map((f) => <code key={f} className="sb-code">{`{{${f}}}`}</code>)}</p>
        </div>
        <div>
          <p className="sb-label">Preview with sample details</p>
          {mail ? (
            <div className="sb-preview">
              <p className="sb-subject"><span>Subject</span> {mail.subject}</p>
              <iframe title="Email preview" sandbox="" srcDoc={mail.html} className="sb-frame" />
            </div>
          ) : (
            <div className="sb-preview sb-thread">
              <p className="sb-bubble">{text}</p>
              <p className="sb-hint">{text.length} characters</p>
            </div>
          )}
        </div>
      </div>
      {!readOnly ? (
        <div className="sb-actions">
          <Button type="submit" kind="primary" busy={busy} disabled={busy || !draft}>{busy ? 'Saving…' : 'Save signing messages'}</Button>
          {draft ? <Button onClick={() => { setDraft(null); setNote(null); }} disabled={busy}>Discard changes</Button> : null}
        </div>
      ) : null}
      <p role="status" className={note && !note.ok ? 'sb-note sb-err' : 'sb-note'}>{note?.text ?? ''}</p>
    </form>
  );
}

const CSS = `
.sb-card { background: var(--surface, #fff); border: 1px solid var(--divider); border-radius: var(--r-card, 12px); padding: 16px; margin-bottom: 12px; }
.sb-title { margin: 0 0 4px; font-size: 13.5px; font-weight: 650; color: var(--ink); }
.sb-lede { margin: 0 0 14px; max-width: 72ch; font-size: 12.5px; line-height: 1.5; color: var(--muted); }
.sb-cols { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 340px), 1fr)); gap: 20px; align-items: start; }
.sb-stack { display: grid; gap: 12px; }
.sb-colors { display: grid; grid-template-columns: repeat(auto-fit, minmax(136px, 1fr)); gap: 12px; }
.sb-label { display: block; margin: 0 0 5px; font-size: 11.5px; font-weight: 500; color: var(--muted); }
.sb-row { display: flex; gap: 6px; }
.sb-field { width: 100%; min-width: 0; min-height: 34px; padding: 7px 10px; border: 1px solid var(--divider); border-radius: var(--r-control, 8px); background: var(--surface, #fff); color: var(--ink); font: inherit; font-size: 13px; line-height: 1.45; }
textarea.sb-field { resize: vertical; }
.sb-field::placeholder { color: var(--muted-2); }
.sb-field:focus-visible, .sb-swatch:focus-visible { outline: 2px solid var(--c-action, #0A8560); outline-offset: 1px; }
.sb-field[aria-invalid] { border-color: #b91c1c; }
.sb-field:disabled { background: var(--surface-2, #f4f4f5); }
.sb-swatch { flex: none; width: 34px; height: 34px; padding: 3px; border: 1px solid var(--divider); border-radius: var(--r-control, 8px); background: var(--surface, #fff); cursor: pointer; }
.sb-hint { margin: 5px 0 0; font-size: 12px; line-height: 1.5; color: var(--muted); }
.sb-err { color: #b91c1c; }
.sb-code { display: inline-block; margin: 0 6px 4px 0; padding: 1px 5px; border-radius: 6px; background: var(--surface-2, #f4f4f5); color: var(--ink-2); font-size: 11.5px; }
.sb-preview { border: 1px solid var(--divider); border-radius: var(--r-control, 8px); overflow: hidden; }
.sb-subject { margin: 0; padding: 9px 12px; border-bottom: 1px solid var(--divider); font-size: 12.5px; font-weight: 600; color: var(--ink); overflow-wrap: anywhere; }
.sb-subject span { margin-right: 6px; font-weight: 500; color: var(--muted); }
.sb-frame { display: block; width: 100%; height: 620px; border: 0; background: #fff; }
.sb-thread { padding: 14px; background: var(--sms-thread, #fff); }
.sb-bubble { width: fit-content; max-width: 88%; margin: 0; padding: 9px 13px; border-radius: 16px; background: var(--sms-in, #E9E9EB); color: var(--ink); font-size: 13.5px; line-height: 1.45; overflow-wrap: anywhere; white-space: pre-wrap; }
.sb-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 16px; }
.sb-note { margin: 8px 0 0; font-size: 12.5px; color: var(--tx-green, #15803d); }
.sb-note.sb-err { color: #b91c1c; }
.sb-note:empty { display: none; }
@media (max-width: 767px) { .sb-field { font-size: 16px; } .sb-frame { height: 520px; } }
`;
