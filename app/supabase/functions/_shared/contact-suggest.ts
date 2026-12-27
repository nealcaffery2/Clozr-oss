/**
 * Agents, escrow officers and title reps in the team's mail who are not in
 * CLOZR yet (migration 259). Pure: google.ts reads the headers and writes the
 * rows; this decides who is worth suggesting and what they are.
 *
 * A known title domain comes from a Title Company vendor a person filed
 * (the app, or Podio). A vendor the Gmail sync created, including one a
 * person accepted from a mail suggestion, does not teach a domain.
 *
 * Auto-add is one sender per title company per deal (planTitleContacts).
 * Cc and To stay suggestions. A deal that already has that company gets
 * nobody new. Generic mailboxes and addresses with no name are skipped.
 * Anyone else is suggested only on a clear signal: a brokerage or title
 * domain, or real-estate words in the subject, the first lines or the
 * attachment names.
 */

export type SuggestKind = 'agent' | 'title';
export type Stranger = { email: string; name: string | null; kind: SuggestKind; company: string | null; known_company: boolean };

/** Personal mail domains: they say nothing about the company and never match a title company. */
export const FREEMAIL = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'ymail.com', 'hotmail.com', 'outlook.com', 'live.com', 'msn.com', 'aol.com',
  'icloud.com', 'me.com', 'mac.com', 'att.net', 'sbcglobal.net', 'comcast.net', 'verizon.net', 'protonmail.com', 'proton.me',
  'gmx.com', 'mail.com', 'zoho.com', 'yandex.com', 'charter.net', 'cox.net', 'bellsouth.net', 'earthlink.net',
]);

/** Addresses that are machines or shared mailboxes, not people. */
const ROBOT = /^(no-?reply|do-?not-?reply|donotreply|notifications?|mailer-daemon|postmaster|bounce[s]?|alerts?|updates?|news(letter)?|marketing|support|billing|receipts?|calendar-notification|intake|orders?|admin|closings?)([+.\-_]|@)/i;

/** Brokerages and the listing tools agents send from. */
const AGENT_DOMAINS = [
  'kw.com', 'kwrealty.com', 'exprealty.com', 'exprealty.net', 'compass.com', 'remax.net', 'remax.com', 'century21.com',
  'coldwellbanker.com', 'cbrealty.com', 'bhhs.com', 'bhhsnw.com', 'redfin.com', 'sothebysrealty.com', 'realtyonegroup.com',
  'kellerwilliams.com', 'elliman.com', 'corcoran.com', 'weichert.com', 'era.com', 'c21.com', 'phyllisbrowning.com',
  'fathomrealty.com', 'lpthomes.com', 'lpt.com', 'realbroker.com', 'onereal.com', 'homesmart.com', 'unitedrealestate.com',
];
const AGENT_DOMAIN_WORD = /(realty|realtor|realestate|real-estate|properties|homes|brokerage|kwsa|remax|century21|coldwell|keller)/i;

/** National underwriters and the words title and escrow shops put in their domains. */
const TITLE_DOMAINS = [
  'stewart.com', 'firstam.com', 'fnf.com', 'ctt.com', 'chicagotitle.com', 'fidelitytitle.com', 'oldrepublictitle.com',
  'ortc.com', 'wfgnationaltitle.com', 'titleresourcesguaranty.com', 'independencetitle.com', 'alamotitle.com', 'qualitytitle.com',
];
const TITLE_DOMAIN_WORD = /(title|escrow|abstract|closings?|settlement)/i;

const AGENT_WORDS = /\b(realtor|listing agent|buyer'?s agent|seller'?s agent|mls|showing(s)?|listing|brokerage|broker|trec|cda|commission|co-?op)\b/i;
const TITLE_WORDS = /\b(escrow( officer)?|title (commitment|company|work|policy|insurance|search|exam)|closing disclosure|settlement statement|hud(-1)?|earnest money|emd|wire instructions|payoff|tax certs?|closing (date|package|docs?)|gf ?#?\d|file ?#\s*\d)\b/i;

export const domainOf = (email: string) => String(email ?? '').toLowerCase().split('@')[1]?.trim() ?? '';

const onList = (domain: string, list: string[]) => list.some((d) => domain === d || domain.endsWith('.' + d));

/** Each address in a header with the display name in front of it: "Doe, Jane" <j@x.com> → j@x.com → Jane Doe. */
export function namesOf(header: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /(?:"([^"]*)"|([^,<>"]*?))\s*<\s*([^<>\s]+@[^<>\s]+)\s*>/g;
  for (let m = re.exec(header); m; m = re.exec(header)) {
    let name = (m[1] ?? m[2] ?? '').replace(/\s+/g, ' ').trim();
    const email = m[3].toLowerCase();
    if (/^[^,]+,\s*[^,]+$/.test(name)) { const [last, first] = name.split(',').map((x) => x.trim()); name = `${first} ${last}`; }
    if (name && !name.includes('@') && !out.has(email)) out.set(email, name.slice(0, 120));
  }
  return out;
}

/** A Title Company vendor the Gmail sync wrote. Those rows do not teach a domain. */
export type TitleVendorRow = {
  id?: number;
  business_name: string | null;
  email: string | null;
  source?: string | null;
  source_id?: string | null;
};

/**
 * True when this vendor may teach a title domain. Gmail auto-add
 * (`gmail-title:`) and a vendor born from accepting a mail suggestion
 * (`source` gmail) do not. A row with no source was filed by a person or
 * imported, and still does.
 */
export function confirmsTitleDomain(v: { source?: string | null; source_id?: string | null }): boolean {
  if (String(v.source_id ?? '').toLowerCase().startsWith('gmail-title:')) return false;
  if (String(v.source ?? '').toLowerCase() === 'gmail') return false;
  return true;
}

const vendorAddresses = (email: string | null) => String(email ?? '').split(/[;,\s]+/).map((e) => e.trim().toLowerCase()).filter(Boolean);

/** Title company names by mail domain, from vendors a person confirmed. Personal domains never count. */
export function titleDomains(vendors: TitleVendorRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const v of vendors) {
    if (!confirmsTitleDomain(v)) continue;
    const company = String(v.business_name ?? '').trim();
    if (!company) continue;
    for (const e of vendorAddresses(v.email)) {
      const d = domainOf(e);
      if (d && d.includes('.') && !FREEMAIL.has(d) && !out.has(d)) out.set(d, company);
    }
  }
  return out;
}

const companyKey = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase();

/** A display name that is a person. Blank, an address, or whitespace is not. */
export function personName(name: string | null | undefined): string | null {
  const n = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!n || n.includes('@')) return null;
  return n.slice(0, 120);
}

export type MailSight = {
  from: string;
  /** To and Cc, the way the sync reads a message. */
  to: string[];
  names: Map<string, string>;
  /** Subject, snippet and attachment names. Empty when the words must not count. */
  text: string;
  dealId: number | null;
  subject: string;
  seenAt: string;
};

export type TitlePartyRef = {
  dealId: number;
  email: string | null;
  company: string | null;
  vendorId: number | null;
};

export type PlannedTitle = {
  email: string;
  name: string;
  company: string | null;
  kind: SuggestKind;
  knownCompany: boolean;
  dealId: number | null;
  subject: string;
  seenAt: string;
  /** This sender is the one auto-added party for their company on this deal. */
  auto: boolean;
  /** Vendor to attach. Null means the sync creates one. */
  vendorId: number | null;
};

const vendorDomains = (v: TitleVendorRow) => vendorAddresses(v.email).map(domainOf).filter((d) => d && d.includes('.') && !FREEMAIL.has(d));

/** The deal already has a title party from this company: same domain, vendor, or company name. */
export function titleCompanyOnDeal(parties: TitlePartyRef[], vendors: TitleVendorRow[], dealId: number, domain: string, company: string): boolean {
  const byId = new Map<number, TitleVendorRow>();
  for (const v of vendors) if (v.id != null) byId.set(v.id, v);
  const co = companyKey(company);
  for (const p of parties) {
    if (p.dealId !== dealId) continue;
    if (domain && domainOf(p.email ?? '') === domain) return true;
    if (co && companyKey(p.company) === co) return true;
    const v = p.vendorId != null ? byId.get(p.vendorId) : undefined;
    if (!v) continue;
    if (co && companyKey(v.business_name) === co) return true;
    if (domain && vendorDomains(v).includes(domain)) return true;
  }
  return false;
}

/** Exact email first, then a vendor at the same domain. A person-filed vendor wins a domain tie. */
export function reuseTitleVendor(vendors: TitleVendorRow[], email: string, domain: string): number | null {
  const exact = vendors
    .filter((v) => v.id != null && vendorAddresses(v.email).includes(email))
    .sort((a, b) => Number(a.id) - Number(b.id))[0];
  if (exact?.id != null) return exact.id;
  const same = vendors
    .filter((v) => v.id != null && vendorDomains(v).includes(domain))
    .sort((a, b) => {
      const rank = (v: TitleVendorRow) => confirmsTitleDomain(v) ? 0 : 1;
      return rank(a) - rank(b) || Number(a.id) - Number(b.id);
    })[0];
  return same?.id ?? null;
}

type Hit = {
  email: string;
  name: string;
  company: string | null;
  kind: SuggestKind;
  knownCompany: boolean;
  dealId: number | null;
  subject: string;
  seenAt: string;
  /** The deal this person sent mail on, when they were the From. */
  senderDealId: number | null;
};

/**
 * Who this run may add, and who is only a suggestion.
 * At most one auto-added title party per title company per deal, and only
 * the sender. Cc and To are suggestions. A company already on the deal
 * adds nobody. Generic mailboxes and nameless addresses are left out.
 */
export function planTitleContacts(args: {
  messages: MailSight[];
  vendors: TitleVendorRow[];
  parties: TitlePartyRef[];
  known?: (email: string) => boolean;
  alreadySuggested?: Set<string>;
}): { auto: PlannedTitle[]; suggestions: PlannedTitle[] } {
  const titles = titleDomains(args.vendors);
  const known = args.known ?? (() => false);
  const prior = args.alreadySuggested ?? new Set<string>();
  const parties = args.parties.map((p) => ({ ...p }));
  const hits = new Map<string, Hit>();

  for (const m of args.messages) {
    const sender = String(m.from ?? '').trim().toLowerCase();
    const addresses = [sender, ...m.to.map((e) => String(e ?? '').trim().toLowerCase())];
    const seen = new Set<string>();
    for (const email of addresses) {
      if (!email || seen.has(email) || known(email)) continue;
      seen.add(email);
      const name = personName(m.names.get(email) ?? null);
      if (!name) continue;
      const c = classifyStranger(email, name, m.text, titles);
      if (!c) continue;
      const isSender = email === sender;
      const prev = hits.get(email);
      if (!prev) {
        hits.set(email, {
          email: c.email, name, company: c.company, kind: c.kind, knownCompany: c.known_company,
          dealId: m.dealId, subject: m.subject, seenAt: m.seenAt,
          senderDealId: isSender ? m.dealId : null,
        });
        continue;
      }
      let senderDealId = prev.senderDealId;
      if (isSender && m.dealId != null && senderDealId == null) senderDealId = m.dealId;
      let dealId = prev.dealId;
      let subject = prev.subject;
      let seenAt = prev.seenAt;
      if (dealId == null && m.dealId != null) {
        dealId = m.dealId;
        subject = m.subject;
        seenAt = m.seenAt;
      }
      hits.set(email, { ...prev, name: prev.name || name, dealId, subject, seenAt, senderDealId });
    }
  }

  const claimed = new Set<string>();
  const auto: PlannedTitle[] = [];
  const suggestions: PlannedTitle[] = [];
  for (const hit of hits.values()) {
    const domain = domainOf(hit.email);
    const dealForAuto = hit.senderDealId;
    const key = dealForAuto != null ? `${dealForAuto}|${domain}` : '';
    const take = hit.kind === 'title' && hit.knownCompany && !!hit.company && dealForAuto != null && !prior.has(hit.email)
      && !claimed.has(key) && !titleCompanyOnDeal(parties, args.vendors, dealForAuto, domain, hit.company!);
    if (take && dealForAuto != null && hit.company) {
      claimed.add(key);
      const vendorId = reuseTitleVendor(args.vendors, hit.email, domain);
      const row: PlannedTitle = {
        email: hit.email, name: hit.name, company: hit.company, kind: 'title', knownCompany: true,
        dealId: dealForAuto, subject: hit.subject, seenAt: hit.seenAt, auto: true, vendorId,
      };
      auto.push(row);
      suggestions.push(row);
      parties.push({ dealId: dealForAuto, email: hit.email, company: hit.company, vendorId });
      continue;
    }
    suggestions.push({
      email: hit.email, name: hit.name, company: hit.company, kind: hit.kind, knownCompany: hit.knownCompany,
      dealId: hit.dealId, subject: hit.subject, seenAt: hit.seenAt, auto: false, vendorId: null,
    });
  }
  return { auto, suggestions };
}

/**
 * What a person on a message is, or null when there is nothing to go on.
 * `text` is the subject, Gmail's snippet and the attachment names.
 */
export function classifyStranger(email: string, name: string | null, text: string, titles: Map<string, string>): Stranger | null {
  const e = String(email ?? '').toLowerCase().trim();
  if (!e.includes('@') || ROBOT.test(e)) return null;
  const domain = domainOf(e);
  const nm = name?.trim() || null;
  const known = titles.get(domain);
  if (known) return { email: e, name: nm, kind: 'title', company: known, known_company: true };
  const free = FREEMAIL.has(domain);
  const label = `${nm ?? ''} ${text}`;
  if (!free && (onList(domain, TITLE_DOMAINS) || TITLE_DOMAIN_WORD.test(domain.split('.')[0]))) {
    return { email: e, name: nm, kind: 'title', company: null, known_company: false };
  }
  if (!free && (onList(domain, AGENT_DOMAINS) || AGENT_DOMAIN_WORD.test(domain.split('.')[0]))) {
    return { email: e, name: nm, kind: 'agent', company: null, known_company: false };
  }
  if (TITLE_WORDS.test(label)) return { email: e, name: nm, kind: 'title', company: null, known_company: false };
  if (AGENT_WORDS.test(label)) return { email: e, name: nm, kind: 'agent', company: null, known_company: false };
  return null;
}
