// Underwrite decline notices.
//
// Moving a deal to Underwrite Declined can email the person who sent it
// (wholesaler, agent, or the vendor on the deal) with the reason. The
// workspace setting starts off. On, the notice is a draft on the deal until
// someone sends it. Auto-send runs only when the setting says send and
// send_approved is true, which the settings screen does not turn on.
//
// Pure: tools/underwrite-decline.test.ts. The database write is
// lib/underwrite-decline-write.ts.

export const UNDERWRITE_DECLINED_STAGE = 'Underwrite Declined';

export const DECLINE_DRAFTS_EVENT = 'clozr:decline-drafts';

export const DEFAULT_DECLINE_SUBJECT = 'Passing on {{address}}';

export const DEFAULT_DECLINE_BODY = `{{greeting}}

Sam at Acme Homes. We looked at {{address}} and we're passing.

{{reason}}

{{note}}

If you get photos or a new price, send them over. Or send another deal.

Sam Carter
Acme Homes`;

/**
 * Partners that take decisions in their own portal, by submission source label.
 * iFinder is left out on purpose: it has no portal, so it gets the decline email.
 */
const PORTAL_EXACT = [
  'orchard', 'orchard offers',
  'offerpad',
  'place', 'place institutional',
  'express', 'express offers',
  'easy street', 'easy street offers', 'easystreet', 'easystreet offers',
  'mark spain',
  'exp off market', 'strata sfr', 'private partners group',
  'exp cash offers', 'opendoor', 'zoodealio', 'blanket homes',
];

const PORTAL_DOMAINS = [
  'offerpad.com', 'easystreetoffers.com', 'orchard.com', 'orchardoffers.com',
  'zoodealio.com', 'zoodealioinvestors.com', 'placeinstitutional.com',
  'markspain.com', 'blankethomes.com', 'stratasfr.com',
  'privatepartnersgrp.com', 'opendoor.com',
];

const OWN_DOMAINS = ['yourcompany.com', 'acmehomes.com', 'underwriting.example.com', 'underwriting.example.com'];

/** Role inboxes and no-reply locals. The part before a plus-tag is what counts. */
const ROLE_LOCAL = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|notifications?|mailer-daemon|postmaster|bounce|bounces|nobody|automated|auto-reply|info|admin|support|hello|contact|team|office|sales|partners|submissions|inquiries|inbox)$/i;

export type DeclineSettings = {
  enabled: boolean;
  /** 'send' emails on the stage move. It still drafts unless sendApproved. */
  mode: 'draft' | 'send';
  sendApproved: boolean;
  subject: string;
  body: string;
};

export type DeclineDelivery = 'off' | 'draft' | 'send';

export type SubmitterVia = 'wholesaler' | 'agent' | 'vendor' | 'source' | 'seller';

export type Submitter = {
  email: string;
  name: string;
  company: string;
  via: SubmitterVia;
};

export type PartyBits = {
  role: string;
  email?: string | null;
  name?: string | null;
  company?: string | null;
  vendorId?: number | null;
};

export type VendorBits = {
  id: number;
  email?: string | null;
  name?: string | null;
  company?: string | null;
};

export type NoticeStatus = 'draft' | 'sent' | 'skipped' | 'cancelled';

export type PriorNotice = { email: string; status: NoticeStatus };

export type DeclinePlan =
  | { action: 'none'; code: 'off' | 'no_reason' }
  | { action: 'skip'; code: 'portal' | 'no_submitter' | 'no_reply' | 'own_address' | 'invalid' | 'duplicate'; email?: string; detail: string }
  | { action: 'draft' | 'send'; email: string; name: string; company: string; via: SubmitterVia; subject: string; text: string; html: string };

const blank = (v: string | null | undefined) => {
  const t = (v ?? '').trim();
  return !t || t === '—' ? '' : t;
};

export function declineReasonOk(reason: string): boolean {
  return reason.trim().length > 0;
}

const words = (v: string | null | undefined) => (v ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** A portal or institutional source label. "Place" matches. "Marketplace" does not. */
export function isPortalLabel(value: string | null | undefined): boolean {
  const t = words(value);
  if (!t) return false;
  if (t === 'portal' || t.startsWith('portal ')) return true;
  return PORTAL_EXACT.some((n) => t === n || t.startsWith(n + ' ') || t.endsWith(' ' + n));
}

export function isPortalDomain(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@')[1] ?? '';
  if (!domain) return false;
  return PORTAL_DOMAINS.some((d) => domain === d || domain.endsWith('.' + d));
}

export function isPortalDeal(input: {
  source?: string | null;
  leadSource?: string | null;
  tags?: readonly string[] | null;
  company?: string | null;
  sellerSource?: string | null;
  /** The contact the deal sits on. A partner filed by its own name ("Orchard") counts; matched whole, so a seller named Ana Place does not. */
  sellerName?: string | null;
}): boolean {
  const labels = [input.source, input.leadSource, input.company, input.sellerSource, ...(input.tags ?? [])];
  // iFinder deals carry the "Portal" tag like the rest, and still get the email.
  if ([...labels, input.sellerName].some((v) => words(v).startsWith('ifinder'))) return false;
  return labels.some((v) => isPortalLabel(v)) || PORTAL_EXACT.includes(words(input.sellerName));
}

/** Why this address cannot take the notice, or null when it can. */
export function emailBlock(email: string): 'invalid' | 'no_reply' | 'own_address' | null {
  const e = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return 'invalid';
  const [local, domain] = e.split('@');
  if (OWN_DOMAINS.some((d) => domain === d || domain.endsWith('.' + d))) return 'own_address';
  const bare = local.replace(/\+.*/, '');
  if (ROLE_LOCAL.test(bare)) return 'no_reply';
  return null;
}

export function parseDeclineSettings(raw: unknown): DeclineSettings {
  const o = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const subject = typeof o.subject === 'string' && o.subject.trim() ? o.subject : DEFAULT_DECLINE_SUBJECT;
  const body = typeof o.body === 'string' && o.body.trim() ? o.body : DEFAULT_DECLINE_BODY;
  return {
    enabled: o.enabled === true,
    mode: o.mode === 'send' ? 'send' : 'draft',
    sendApproved: o.send_approved === true,
    subject,
    body,
  };
}

export function deliveryMode(s: DeclineSettings): DeclineDelivery {
  if (!s.enabled) return 'off';
  if (s.mode === 'send' && s.sendApproved) return 'send';
  return 'draft';
}

/** What Settings saves. Leaves mode and send_approved as they already are. */
export function declineSettingsValue(current: DeclineSettings, next: { enabled: boolean; subject: string; body: string }) {
  return {
    enabled: next.enabled,
    mode: current.mode,
    send_approved: current.sendApproved,
    subject: next.subject.trim() || DEFAULT_DECLINE_SUBJECT,
    body: next.body.trim() || DEFAULT_DECLINE_BODY,
  };
}

const AGENT_ROLES = new Set(['listing_agent', 'buyers_agent', 'realtor']);

function vendorOf(vendors: readonly VendorBits[], id: number | null | undefined): VendorBits | undefined {
  if (id == null) return undefined;
  return vendors.find((v) => v.id === id);
}

function fromParty(p: PartyBits, vendors: readonly VendorBits[], via: SubmitterVia): Submitter | null {
  const v = vendorOf(vendors, p.vendorId);
  const email = blank(p.email) || blank(v?.email);
  if (!email) return null;
  const company = blank(p.company) || blank(v?.company);
  const name = blank(p.name) || blank(v?.name) || company;
  return { email, name, company, via };
}

/**
 * Who sent the deal, best first. A wholesaler on the deal, then an agent,
 * then a vendor attached as the seller, then a source email, then the
 * seller row. The same address is kept once, at its first place.
 */
export function rankSubmitters(input: {
  parties?: readonly PartyBits[] | null;
  vendors?: readonly VendorBits[] | null;
  seller?: { email?: string | null; name?: string | null; company?: string | null } | null;
  sourceEmail?: string | null;
}): Submitter[] {
  const vendors = input.vendors ?? [];
  const parties = input.parties ?? [];
  const out: Submitter[] = [];
  const push = (s: Submitter | null) => {
    if (!s) return;
    const key = s.email.trim().toLowerCase();
    if (!key || out.some((x) => x.email.trim().toLowerCase() === key)) return;
    out.push({ ...s, email: key });
  };
  for (const p of parties) if (p.role === 'wholesaler') push(fromParty(p, vendors, 'wholesaler'));
  for (const p of parties) if (AGENT_ROLES.has(p.role)) push(fromParty(p, vendors, 'agent'));
  for (const p of parties) if (p.role === 'seller' && p.vendorId != null) push(fromParty(p, vendors, 'vendor'));
  const source = blank(input.sourceEmail);
  if (source) push({ email: source, name: '', company: '', via: 'source' });
  const sellerEmail = blank(input.seller?.email);
  if (sellerEmail) {
    push({
      email: sellerEmail,
      name: blank(input.seller?.name),
      company: blank(input.seller?.company),
      via: 'seller',
    });
  }
  return out;
}

/** A person's first name, or '' when the name is a company. */
export function declineFirstName(name: string, company = ''): string {
  const n = name.trim();
  if (!n) return '';
  if (company && n.toLowerCase() === company.trim().toLowerCase()) return '';
  if (/\b(llc|inc|offers|homes|group|realty|partners|investments)\b/i.test(n)) return '';
  const first = n.split(/\s+/)[0] ?? '';
  return first.length >= 2 ? first : '';
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function declineTextToHtml(text: string): string {
  return text.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('');
}

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (_, key: string) => vars[key.toLowerCase()] ?? '');
}

export function renderDeclineEmail(input: {
  subjectTemplate: string;
  bodyTemplate: string;
  address: string;
  reason: string;
  note?: string | null;
  name?: string | null;
  company?: string | null;
}): { subject: string; text: string; html: string } {
  const reason = input.reason.trim();
  const note = (input.note ?? '').trim();
  const name = (input.name ?? '').trim();
  const company = (input.company ?? '').trim();
  const first = declineFirstName(name, company);
  const address = input.address.trim() || 'the property';
  const vars: Record<string, string> = {
    address,
    reason,
    note,
    name,
    company,
    first_name: first,
    greeting: first ? `Hey ${first},` : 'Hey,',
  };
  const subject = fill(input.subjectTemplate, vars).replace(/\s+/g, ' ').trim() || `Passing on ${address}`;
  let text = fill(input.bodyTemplate, vars).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (reason && !text.toLowerCase().includes(reason.toLowerCase())) text = `${text}\n\n${reason}`.trim();
  return { subject, text, html: declineTextToHtml(text) };
}

const priorHit = (prior: readonly PriorNotice[], email: string) => {
  const key = email.trim().toLowerCase();
  return prior.find((p) => p.email.trim().toLowerCase() === key && (p.status === 'draft' || p.status === 'sent'));
};

/**
 * What to do for one deal. `none` writes nothing (flag off, or no reason).
 * `skip` writes no email. `draft` and `send` are the notice.
 */
export function planDeclineNotice(input: {
  settings: DeclineSettings;
  reason: string;
  note?: string | null;
  address: string;
  portal: boolean;
  submitters: readonly Submitter[];
  prior?: readonly PriorNotice[];
}): DeclinePlan {
  const mode = deliveryMode(input.settings);
  if (mode === 'off') return { action: 'none', code: 'off' };
  if (!declineReasonOk(input.reason)) return { action: 'none', code: 'no_reason' };
  if (input.portal) return { action: 'skip', code: 'portal', detail: 'Portal deals do not get a decline email.' };
  const prior = input.prior ?? [];
  let blocked: DeclinePlan | null = null;
  for (const s of input.submitters) {
    if (isPortalDomain(s.email)) {
      blocked = { action: 'skip', code: 'portal', email: s.email, detail: 'That address is a portal inbox.' };
      continue;
    }
    const block = emailBlock(s.email);
    if (block) {
      blocked = {
        action: 'skip',
        code: block,
        email: s.email,
        detail: block === 'no_reply' ? 'That address is a no-reply or a shared inbox.'
          : block === 'own_address' ? 'That address is one of ours.'
            : 'That address is not usable.',
      };
      continue;
    }
    if (priorHit(prior, s.email)) {
      return { action: 'skip', code: 'duplicate', email: s.email, detail: 'This deal already has a decline notice for that address.' };
    }
    const mail = renderDeclineEmail({
      subjectTemplate: input.settings.subject,
      bodyTemplate: input.settings.body,
      address: input.address,
      reason: input.reason,
      note: input.note,
      name: s.name,
      company: s.company,
    });
    return { action: mode, email: s.email, name: s.name, company: s.company, via: s.via, ...mail };
  }
  if (blocked) return blocked;
  return { action: 'skip', code: 'no_submitter', detail: 'No submitter email on this deal.' };
}

/** The house a seller-stage move is about: the one just declined, else the newest open deal. */
export function dealForSellerDecline<T extends { id: number; archived_at?: string | null; lead_stage?: string | null; submitted_at?: string | null }>(rows: readonly T[]): T | null {
  const open = rows.filter((d) => !d.archived_at);
  const pool = open.length ? open : rows.slice();
  const declined = pool.filter((d) => d.lead_stage === UNDERWRITE_DECLINED_STAGE);
  const list = declined.length ? declined : pool;
  return list.slice().sort((a, b) => (b.submitted_at ?? '').localeCompare(a.submitted_at ?? '') || b.id - a.id)[0] ?? null;
}

export function declineResultLine(r: { off: boolean; drafted: number; sent: number; skipped: { code: string }[] }): string | null {
  if (r.off) return null;
  const parts: string[] = [];
  if (r.sent) parts.push(r.sent === 1 ? 'Decline notice sent' : `${r.sent} decline notices sent`);
  if (r.drafted) parts.push(r.drafted === 1 ? 'Decline notice saved for review' : `${r.drafted} decline notices saved for review`);
  if (!parts.length && r.skipped.length) {
    const code = r.skipped[0]?.code;
    if (code === 'portal') return 'No decline email. Portal deals stay quiet.';
    if (code === 'no_reply') return 'No decline email. That address is a no-reply.';
    if (code === 'duplicate') return 'A decline notice is already on this deal.';
    if (code === 'no_submitter') return 'No decline email. No submitter email on this deal.';
    if (code === 'own_address') return 'No decline email. That address is one of ours.';
    return 'No decline email.';
  }
  return parts.join('. ') || null;
}

/** Our underwrite high as the decline says it: $102,400 -> "102k+". */
export const highK = (high: number | null | undefined): string | null =>
  high != null && Number.isFinite(high) && high > 0 ? `${Math.round(high / 1000)}k+` : null;

/**
 * One-click reasons in the Underwrite Declined dialog.
 * "Too far apart on price" carries the deal's underwrite high (its high offer,
 * else the MAO) when the move knows the deal.
 */
/** Where a submitter reads what we buy. Every one-click reason ends on it. */
export const BUY_BOX_LINE = 'You can check our buy box at yourcompany.com/dealsubmit.';

export function declineQuickReasons(high: number | null | undefined): { label: string; text: string }[] {
  const k = highK(high);
  return [
    { label: 'Too far apart on price', text: k ? `We are too far apart on your asking price over ${k}.` : 'We are too far apart on your asking price.' },
    { label: 'Outside buybox - Location', text: 'The location is outside our buy box.' },
    { label: 'No Comps', text: 'There are not enough comparable sales nearby for us to price it.' },
    { label: 'Bad Market', text: 'That market is not one we are buying in right now.' },
    { label: 'Under 25k', text: 'Our numbers come in under $25k, so we are passing on this one.' },
    { label: 'Out of Buybox - Too Small', text: 'The property is too small for our buy box.' },
    { label: 'Outside of Buybox - MLS', text: 'The property is listed on the MLS, and we only buy off-market.' },
    { label: 'Outside of Buybox - Floodzone', text: 'The property is in a flood zone, which is outside our buy box.' },
    { label: 'Outside of Buybox - Property Type', text: 'This property type is outside our buy box.' },
    { label: 'Rehab too high', text: 'The rehab on this one is more than we can take on at your price.' },
  ].map((q) => ({ label: q.label, text: `${q.text} ${BUY_BOX_LINE}` }));
}
