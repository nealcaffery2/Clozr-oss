/**
 * The two emails the contract engine sends: "please sign this" and "everyone
 * signed it".
 *
 * They are written the way email has to be written rather than the way a page
 * is — nested tables, inline styles, no flexbox, no external CSS — because
 * Outlook renders with Word and Gmail strips <style> blocks it does not like.
 * The one media query is the only progressive part, and the layout is correct
 * without it.
 *
 * Branding comes from the workspace's own company settings, so a second
 * workspace does not send mail wearing the first one's name. `logo` is a URL
 * when the workspace has one; otherwise the header is a typographic lockup,
 * which is better than a broken image.
 */

import { type MailBrand, brandKit, emailText } from './branding.ts';

export type MailCompany = {
  name?: string; legal?: string; address?: string; signer?: string; title?: string;
  email?: string; phone?: string; logo?: string;
  /** Colors, logo link and wording, Settings > Contracts (branding.ts). */
  brand?: MailBrand | null;
};

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

/** A URL is only safe to put in href/src if it is plainly http(s). */
const safeUrl = (u: unknown): string => {
  const s = String(u ?? '').trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(s) || /^http:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
};

// Neutral default look: dark structure, warm off-white page, slate text, and one
// accent for the thing to press. Each workspace can change the colors, the logo and
// the wording (branding.ts); this is the kit a template body is written with.
const NAVY = '#0B1F3A';
const NAVY_SOFT = '#EEF2F7';
const BLUE = '#1F3FFF';
const ACT = '#E8590C';
const INK = '#1E293B';
const MUTE = '#56647A';
const LINE = '#E2E8F0';
const FONT = "'DM Sans',-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const SERIF = "'DM Serif Display',Georgia,'Times New Roman',serif";
/** The kit for content written to sit inside brandedEmail (lib/offer-email.ts). */
export const MAIL_KIT = { NAVY, NAVY_SOFT, ACT, INK, MUTE, LINE, FONT, SERIF } as const;

const firstName = (n: unknown) => String(n ?? '').trim().split(/\s+/)[0] || '';
const longDate = (v: unknown) =>
  v ? new Date(String(v)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'America/Chicago' }) : '';
const stamp = (v: unknown) =>
  v ? new Date(String(v)).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Chicago' }) + ' CT' : '';

/** The one thing to press: full width, and Outlook draws it through the VML it understands. */
function button(url: string, label: string, color: string, ink = '#FFFFFF'): string {
  const u = esc(url);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${color}" style="border-radius:8px;background:${color};">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${u}" style="height:58px;v-text-anchor:middle;width:520px;" arcsize="14%" stroke="f" fillcolor="${color}"><w:anchorlock/><center style="color:${ink};font-family:Arial,sans-serif;font-size:19px;font-weight:bold;"><![endif]-->
<a href="${u}" target="_blank" style="display:block;padding:18px 24px;font-family:${FONT};font-size:19px;font-weight:700;line-height:22px;color:${ink};text-decoration:none;border-radius:8px;">${esc(label)}</a>
<!--[if mso]></center></v:roundrect><![endif]-->
</td></tr></table>`;
}

const headline = (html: string, NAVY: string) =>
  `<h1 class="h1" style="margin:0;font-family:${SERIF};font-size:36px;line-height:42px;font-weight:400;color:${NAVY};">${html}</h1>`;

type SignLine = { name?: string | null; label?: string | null; mark?: string };
/** The document's own signature lines, two to a row: the ink on the line, who it belongs to under it. */
function signLines(people: SignLine[], NAVY: string): string {
  const cell = (p: SignLine | undefined, side: 'left' | 'right') => `<td width="50%" valign="bottom" style="padding:0 ${side === 'left' ? '14px 0 0' : '0 0 14px'};">${p ? `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr><td height="44" valign="bottom" style="height:44px;padding:0 0 7px;border-bottom:2px solid ${NAVY};font-family:${FONT};font-size:15px;line-height:20px;font-weight:700;color:${BLUE};">${esc(p.mark ?? '') || '&nbsp;'}</td></tr>
      <tr><td style="padding:8px 0 0;font-family:${FONT};font-size:15px;line-height:20px;font-weight:700;color:${NAVY};">${esc(p.name || p.label || '')}</td></tr>
      ${p.name && p.label ? `<tr><td style="font-family:${FONT};font-size:14px;line-height:20px;color:${MUTE};">${esc(p.label)}</td></tr>` : ''}
    </table>` : '&nbsp;'}</td>`;
  const rows: string[] = [];
  for (let i = 0; i < people.length; i += 2) rows.push(`<tr>${cell(people[i], 'left')}${cell(people[i + 1], 'right')}</tr>`);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join(`<tr><td colspan="2" height="14" style="height:14px;font-size:1px;line-height:1px;">&nbsp;</td></tr>`)}</table>`;
}

function header(company: MailCompany): string {
  const { heading: NAVY, logo: link } = brandKit(company.brand);
  const logo = link || safeUrl(company.logo);
  const inner = logo
    ? `<img src="${esc(logo)}" width="190" alt="${esc(company.name || 'Acme Homes')}" style="display:block;width:190px;max-width:60%;height:auto;border:0;">`
    : `<p style="margin:0;font-family:${SERIF};font-size:24px;line-height:28px;color:${NAVY};">${esc(company.name || 'Acme Homes')}</p>`;
  return `<tr><td class="px" style="padding:30px 40px 0;">${inner}</td></tr>`;
}

function footer(company: MailCompany, why: string, esign = true): string {
  const { credit } = brandKit(company.brand);
  const bits = [company.address, company.phone, company.email].filter(Boolean).map((b) => esc(b)).join('<br>');
  return `<tr><td class="px" style="padding:26px 40px 30px;border-top:1px solid ${LINE};">
  ${esign && credit ? `<p style="margin:0 0 14px;font-family:${FONT};font-size:14px;line-height:20px;font-weight:700;color:${INK};">${esc(credit)}</p>` : ''}
  <p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${INK};font-weight:700;">${esc(company.legal || company.name || '')}</p>
  ${bits ? `<p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTE};">${bits}</p>` : ''}
  <p style="margin:14px 0 0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTE};">${esc(why)}${esign ? ' Signatures collected here are legally binding under the U.S. ESIGN Act and UETA; every view and signature is time-stamped on a certificate attached to the completed document.' : ''}</p>
</td></tr>`;
}

function shell(preheader: string, company: MailCompany, body: string, why: string, esign = true): string {
  const { heading: NAVY, page: PAGE } = brandKit(company.brand);
  return `<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light only">
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<!--[if !mso]><!--><link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;700&family=DM+Serif+Display&display=swap" rel="stylesheet"><!--<![endif]-->
<style>
  body,table,td,p,a{font-family:${FONT};}
  a{color:${NAVY};}
  @media only screen and (max-width:600px){
    .wrap{width:100% !important;border-radius:0 !important;}
    .px{padding-left:22px !important;padding-right:22px !important;}
    .h1{font-size:30px !important;line-height:36px !important;}
    .stack{display:block !important;width:100% !important;padding:0 !important;}
  }
</style>
</head>
<body style="margin:0;padding:0;background:${PAGE};">
<div style="display:none;max-height:0;overflow:hidden;font-size:1px;line-height:1px;color:${PAGE};opacity:0;">${esc(preheader)}</div>
<div style="display:none;max-height:0;overflow:hidden;">&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${PAGE};">
<tr><td align="center" style="padding:28px 0;">
<table role="presentation" class="wrap" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background:#FFFFFF;border:1px solid ${LINE};border-radius:12px;overflow:hidden;">
${header(company)}
${body}
${footer(company, why, esign)}
</table>
</td></tr>
</table>
</body>
</html>`;
}

// ------------------------------------------------------------- a rep's email

/**
 * A rep's email written from a template (the offer, the decline), in the same
 * branded frame as the signing emails: logo header, the body as written, the company
 * footer. `body` is the composer's HTML, signature included.
 */
export function brandedEmail(company: MailCompany, body: string, preheader = ''): string {
  const inner = `<tr><td class="px" style="padding:26px 40px 30px;font-family:${FONT};font-size:15.5px;line-height:24px;color:${INK};">${body}</td></tr>`;
  return shell(preheader, company, inner, `Sent by ${company.name || 'Acme Homes'}.`, false);
}

// ------------------------------------------------------------- short notices

/** An access code, an approval request or a notary request, in the same frame. `body` is escaped here. */
export function noticeEmail(company: MailCompany, n: { heading: string; body: string; code?: string; button?: { label: string; url: string } }): string {
  const { heading: NAVY, action, actionInk } = brandKit(company.brand);
  return shell(n.body.slice(0, 110), company, `<tr><td class="px" style="padding:30px 40px 30px;">
  ${headline(esc(n.heading), NAVY)}
  <p style="margin:12px 0 0;font-family:${FONT};font-size:17px;line-height:26px;color:${INK};">${paras(n.body)}</p>
  ${n.code ? `<p style="margin:18px 0 0;font-family:${FONT};font-size:32px;line-height:40px;letter-spacing:4px;font-weight:700;color:${NAVY};">${esc(n.code)}</p>` : ''}
  ${n.button ? `<div style="height:24px;line-height:24px;font-size:1px;">&nbsp;</div>${button(safeUrl(n.button.url), n.button.label, action, actionInk)}` : ''}
</td></tr>`, `Sent by ${company.name || 'Acme Homes'}.`, false);
}

// ------------------------------------------------------------- please sign

export type SigningMail = {
  company: MailCompany;
  contractName: string;
  /** What the sender typed for the signers, if anything. */
  message?: string | null;
  /** The rep who sent it, so the request reads as coming from a person. */
  senderName?: string | null;
  signerName?: string | null;
  /** How this signer is described on the document — "Seller", "Buyer". */
  role?: string | null;
  url: string;
  expiresAt?: string | null;
  /** The other parties, so a signer can see who else is on it. */
  others?: { name?: string | null; label?: string | null; status?: string }[];
  /** True when this is a nudge rather than the first ask. */
  reminder?: boolean;
};

/** Plain text a person typed, kept to their own line breaks. */
const paras = (s: string) => esc(s.trim()).replace(/\r?\n/g, '<br>');

export function signingEmail(m: SigningMail): { subject: string; html: string; text: string } {
  const { heading: NAVY, headingSoft: NAVY_SOFT, action, actionInk } = brandKit(m.company.brand);
  const who = firstName(m.signerName);
  const brand = m.company.name || 'Acme Homes';
  const sender = String(m.senderName ?? '').trim();
  const from = sender ? `${sender} at ${brand}` : brand;
  const by = m.expiresAt ? longDate(m.expiresAt) : '';
  const url = safeUrl(m.url) || m.url;
  const message = String(m.message ?? '').trim();
  const words = emailText(m.company.brand, m.reminder ? 'reminder' : 'request', {
    first_name: who, name: m.signerName, document: m.contractName, company: brand, sender: sender || brand, due_date: by,
  });
  const { subject } = words;
  const preheader = message
    ? `${sender || brand}: ${message.replace(/\s+/g, ' ').slice(0, 110)}`
    : m.reminder
      ? `Still waiting on your signature${by ? `, due ${by}` : ''}. It takes about two minutes.`
      : `${from} is requesting your signature. It takes about two minutes, no account needed.`;

  const self = !!sender && sender.toLowerCase() === String(m.signerName ?? '').trim().toLowerCase();
  const lead = words.intro ? paras(words.intro) : m.reminder
    ? `${who ? `${esc(who)}, this` : 'This'} is still waiting for your signature.`
    : self
      ? `${esc(who)}, your signature is needed on this document.`
      : `${who ? `${esc(who)}, ` : ''}<strong style="color:${NAVY};">${esc(from)}</strong> sent you this document to sign.`;
  const lines: SignLine[] = [
    { name: m.signerName, label: m.role, mark: 'Sign here' },
    ...(m.others ?? []).filter((o) => o.name || o.label).map((o) => ({ name: o.name, label: o.label, mark: o.status === 'signed' ? 'Signed' : '' })),
  ];

  const body = `<tr><td class="px" style="padding:30px 40px 0;">
  ${headline(esc(words.heading), NAVY)}
  <p style="margin:12px 0 0;font-family:${FONT};font-size:17px;line-height:26px;color:${INK};">${lead}${by && !words.intro ? ` Please sign by ${esc(by)}.` : ''}</p>
</td></tr>

${message ? `<tr><td class="px" style="padding:24px 40px 0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${NAVY_SOFT};border-radius:8px;"><tr><td style="padding:16px 20px 18px;font-family:${FONT};">
    <p style="margin:0 0 4px;font-family:${FONT};font-size:14px;line-height:20px;font-weight:700;color:${NAVY};">Message from ${esc(sender || brand)}</p>
    <p style="margin:0;font-family:${FONT};font-size:16px;line-height:25px;color:${INK};">${paras(message)}</p>
  </td></tr></table>
</td></tr>` : ''}

<tr><td class="px" style="padding:18px 40px 0;">${signLines(lines, NAVY)}</td></tr>

<tr><td class="px" style="padding:32px 40px 0;">
  ${button(url, words.button, action, actionInk)}
  <p style="margin:12px 0 0;font-family:${FONT};font-size:14px;line-height:21px;color:${MUTE};">Takes about two minutes on your phone or computer. No account or download needed.</p>
</td></tr>

<tr><td class="px" style="padding:26px 40px 30px;">
  <p style="margin:0;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTE};">
    Questions? Reply to this email${m.company.phone ? ` or call ${esc(m.company.phone)}` : ''}. This link is yours alone, please do not forward it.${by ? ` It stops working after ${esc(by)}.` : ''}
  </p>
  <p style="margin:12px 0 0;font-family:${FONT};font-size:13px;line-height:20px;color:${MUTE};word-break:break-all;">
    Button not working? Paste this into your browser:<br><a href="${esc(url)}" style="color:${NAVY};">${esc(url)}</a>
  </p>
</td></tr>`;

  const contact = [m.company.address, m.company.phone, m.company.email].filter(Boolean).join(' · ');
  const text = ([
    m.reminder ? 'REMINDER: SIGNATURE NEEDED' : 'SIGNATURE REQUESTED',
    '',
    who ? `${who},` : 'Hello,',
    '',
    words.intro || `${from} ${m.reminder ? 'is still waiting on your signature for' : 'is requesting your signature on'} "${m.contractName}"${m.role ? ` (signing as ${m.role})` : ''}.`,
    message ? '' : null,
    message ? `Message from ${sender || brand}:` : null,
    message || null,
    by ? '' : null,
    by ? `Please sign by ${by}.` : null,
    '',
    `${words.button}:`,
    url,
    '',
    'This link is yours alone, please do not forward it.',
    '',
    m.company.legal || brand,
    contact || null,
  ] as (string | null)[]).filter((l): l is string => l !== null).join('\n');

  return { subject, html: shell(preheader, m.company, body, `You are receiving this because ${brand} sent you a document to sign.`), text };
}

// -------------------------------------------------------------- all signed

export type CompletedMail = {
  company: MailCompany;
  contractName: string;
  recipientName?: string | null;
  /** A time-boxed link to the signed PDF, when one could be minted. */
  pdfUrl?: string | null;
  /** The permanent signing link, which always serves the latest copy. */
  url?: string | null;
  signers: { name?: string | null; label?: string | null; signedAt?: string | null }[];
  sha256?: string | null;
  offlineSigners?: boolean;
};

export function completedEmail(m: CompletedMail): { subject: string; html: string; text: string } {
  const { heading: NAVY } = brandKit(m.company.brand);
  const brand = m.company.name || 'Acme Homes';
  const who = firstName(m.recipientName);
  const link = safeUrl(m.pdfUrl ?? '') || safeUrl(m.url ?? '') || '';
  // Someone still signs on paper: that fact is not the workspace's to reword.
  const words = m.offlineSigners ? null : emailText(m.company.brand, 'completed', {
    first_name: who, name: m.recipientName, document: m.contractName, company: brand, sender: brand,
  });
  const title = words?.heading ?? 'Online signing is complete';
  const summary = m.offlineSigners
    ? `Online signing is complete for "${m.contractName}". The remaining parties sign on paper.`
    : words?.intro || `Every party has signed "${m.contractName}".`;
  const subject = words?.subject ?? `${title}: ${m.contractName}`;
  const preheader = `${title}. The signed copy and audit trail are attached.`;

  const body = `<tr><td class="px" style="padding:30px 40px 0;">
  ${headline(esc(title), NAVY)}
  <p style="margin:12px 0 0;font-family:${FONT};font-size:17px;line-height:26px;color:${INK};">
    Thank you${who ? `, ${esc(who)}` : ''}. ${esc(summary)}
    The signed copy and a separate audit trail (who signed, when, and from where) are attached to this email.
  </p>
</td></tr>

<tr><td class="px" style="padding:18px 40px 0;">
  ${signLines(m.signers.map((s) => ({ name: s.name, label: s.label, mark: s.signedAt ? `Signed ${stamp(s.signedAt)}` : 'Signed' })), NAVY)}
</td></tr>

${link ? `<tr><td class="px" style="padding:32px 40px 0;">
  ${button(link, words?.button ?? 'Download the signed copy', NAVY)}
  ${m.pdfUrl ? `<p style="margin:12px 0 0;font-family:${FONT};font-size:14px;line-height:21px;color:${MUTE};">This download link expires shortly for your security.${m.url ? ` Your signing link always has the latest copy.` : ''}</p>` : ''}
</td></tr>` : ''}

<tr><td class="px" style="padding:${m.sha256 ? '24px 40px 30px' : '0 40px 32px'};">
  ${m.sha256 ? `<p style="margin:0;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTE};word-break:break-all;">Document fingerprint (SHA-256): ${esc(m.sha256)}</p>` : '&nbsp;'}
</td></tr>`;

  const text = ([
    who ? `${who},` : 'Hello,',
    '',
    summary,
    '',
    ...(link ? ['Download your completed copy:', link, ''] : []),
    'Signed by:',
    ...m.signers.map((s) => `  ${s.name || s.label || ''}: ${stamp(s.signedAt) || 'signed'}`),
    m.sha256 ? '' : null,
    m.sha256 ? `Document fingerprint (SHA-256): ${m.sha256}` : null,
    '',
    m.company.legal || brand,
  ] as (string | null)[]).filter((l): l is string => l !== null).join('\n');

  return { subject, html: shell(preheader, m.company, body, `You are receiving this because you signed a document sent by ${brand}.`), text };
}

