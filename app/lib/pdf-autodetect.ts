// Auto-map an uploaded PDF: find every blank on its pages and decide what it
// is — a signature, initials or date for one recipient, a value the record
// already has (seller.name, deal.purchase_price…), or something a recipient
// types — so the field editor opens with the document already set up, the
// way PandaDoc does it.
//
// Three cues on each page:
//   text     underscore or dot-leader blanks, checkbox glyphs, and captions
//            ("Seller Signature") printed under a drawn line
//   boxes    empty rectangles drawn where a value goes (PandaDoc and
//            DocuSign exports, the Acme Homes amendment)
//   rules    drawn horizontal lines with nothing written on them
// Forms exported with their words drawn as outlines (zipForm / Lone Wolf, so
// most TXR and TREC paper from agents) have no text layer: lib/pdf-ocr reads
// those pages and its words come in marked `ocr`. Whatever text such a page
// does carry is what someone typed into the form, never a label.
// The words beside, above or under a blank are its label; the nearest party
// heading ("SELLER (TENANT):") or signature above it, in the same column, says
// whose it is.
//
// Pure: no DOM, no pdf.js (lib/pdf-shapes and the editor read the PDF). Output
// is FieldDef (supabase/functions/_shared/pdf-fields.ts), so it drops straight
// into the editor. Anything it gets wrong is one drag or one dropdown away,
// so it errs toward placing a field rather than skipping one.
//   npx tsx tools/pdf-autodetect.test.ts

import type { FieldDef, FieldType } from '../supabase/functions/_shared/pdf-fields';
import type { Shape } from './pdf-shapes';

/** One run of text as pdf.js reports it: points, top-left origin, `y` on the baseline. `page` is 1-based. `ocr` marks a word read off the page image (lib/pdf-ocr). */
export type TextItem = { page: number; str: string; x: number; y: number; w: number; h: number; ocr?: boolean };
export type PageDim = { width: number; height: number };
export type Side = 'acquisition' | 'disposition';
/** A party in the document's own words. */
/** `other`: the party on the far side of a paper that is not about a house (a contractor, a client). */
export type Who = 'seller' | 'seller2' | 'buyer' | 'assignor' | 'assignee' | 'company' | 'other';
/** Who a recipient on the template is (lib/pdf-docs PdfRole.party). */
export type Party = 'seller' | 'seller2' | 'buyer' | 'company' | 'other';

/** A blank found on a page, before it is given to a recipient on the template. */
export type Found = {
  page: number; x: number; y: number; w: number; h: number;
  type: FieldType;
  who: Who | null;
  /** The printed-name line of a signature block: bound to that recipient's name. */
  printedName?: boolean;
  variable_key?: string | null;
  label?: string | null;
  required: boolean;
};

// ------------------------------------------------------------------ parties

const ROLE_WORDS: [RegExp, Who][] = [
  [/\b(co-?seller|second seller|seller\s*(?:#|no\.?\s*)?2|seller two)\b/, 'seller2'],
  [/\bassignor\b/, 'assignor'],
  [/\bassignee\b/, 'assignee'],
  // An affiant on a title affidavit (T-47) is the owner.
  [/\b(seller|owner|grantor|optionor|landlord|lessor|affiant)s?\b/, 'seller'],
  // "Prospect" signs a broker's notice as the would-be buyer or tenant.
  [/\b(buyer|purchaser|grantee|optionee|tenant|lessee|investor|prospect)s?\b/, 'buyer'],
  // Never "Title Company": "Company" is us only leading a phrase or after a colon, "by", "the"… ("COMPANY:", "Initials: Company", "signed by the Company").
  [/\b(acme homes|wholesaler|employer)\b|(?:^|[:;,(]\s*|\b(?:by|for|of|the|and)\s+)company\b/, 'company'],
  // A listing agreement's broker ("Initialed by Broker/Associate", "Broker's Signature") is our side. Only those
  // phrases: a contract's broker-information block ("Listing Broker Firm") names other brokerages too.
  [/\bbroker\s*\/\s*associate\b|\bbroker['’]?s?\s+(signature|printed name)\b/, 'company'],
  // Agreements that are not about a house: whoever is on the other side from us.
  [/\b(contractor|subcontractor|consultant|employee|client|customer|vendor|supplier|licensee|recipient|representative|lender|borrower)s?\b/, 'other'],
];
const PARTY_WORD = /\b(contractor|subcontractor|consultant|employee|client|customer|vendor|supplier|licensee|recipient|representative|lender|borrower)\b/i;
const WHO_LABELS: Record<Who, string> = { seller: 'Seller', seller2: 'Seller 2', buyer: 'Buyer', assignor: 'Assignor', assignee: 'Assignee', company: 'Company', other: 'Other party' };

/** A recipient's name for a party: "Contractor" where the document says contractor, not "Other party". */
export function partyLabel(who: Who, items: { str: string }[] = []): string {
  if (who !== 'other') return WHO_LABELS[who];
  for (const it of items) {
    const m = PARTY_WORD.exec(it.str);
    if (m) return m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  }
  return WHO_LABELS.other;
}

/**
 * The party a phrase names. Parenthesised roles are second names for the
 * same person — "Seller (Tenant)" is the seller, "Buyer (Landlord)" the
 * buyer — so the words outside the brackets decide.
 */
export function whoIn(text: string): Who | null {
  const t = text.toLowerCase();
  const outside = t.replace(/\([^)]*\)/g, ' ');
  for (const src of [outside, t]) for (const [re, who] of ROLE_WORDS) if (re.test(src)) return who;
  return null;
}

/** Which side of the deal the paper is: on a purchase agreement Acme Homes buys; on a dispo or assignment it sells. */
export function sideOf(name: string, kind: string): Side {
  return kind === 'assignment' || kind === 'novation' || kind === 'jv' || /dispo|assign|novation|end buyer|\bjv\b/i.test(name) ? 'disposition' : 'acquisition';
}

/** The party behind a document role on this side of the deal. */
export function partyOf(who: Who, side: Side): Party {
  switch (who) {
    case 'seller': return side === 'acquisition' ? 'seller' : 'company';
    case 'seller2': return 'seller2';
    case 'buyer': return side === 'acquisition' ? 'company' : 'buyer';
    case 'assignor': case 'company': return 'company';
    case 'assignee': return 'buyer';
    case 'other': return 'other';
  }
}

const PARTY_VARS: Record<Party, Partial<Record<'name' | 'email' | 'phone' | 'entity', string>>> = {
  seller: { name: 'seller.name', email: 'seller.email', phone: 'seller.phone' },
  seller2: { name: 'seller2.name', email: 'seller2.email' },
  buyer: { name: 'buyer.name', email: 'buyer.email', phone: 'buyer.phone', entity: 'buyer.entity' },
  company: { name: 'company.entity', email: 'company.email', phone: 'company.phone', entity: 'company.entity' },
  other: {},
};
/** The name a printed-name line takes, by party. */
const SIGNER_NAME: Record<Party, string | null> = { seller: 'seller.name', seller2: 'seller2.name', buyer: 'buyer.name', company: 'company.signer', other: null };

// ------------------------------------------------------------------- labels

type Rule = { re: RegExp; type: FieldType; v?: string | ((side: Side) => string); label?: string };

/**
 * Labels that mean a known value whoever signs. First match wins, so the
 * specific ("cash portion of sales price") sits above the general ("price").
 * A rule without `v` still names the field and gives it the right type.
 */
const RULES: Rule[] = [
  { re: /legal description/, type: 'text', v: 'property.legal_description', label: 'Legal description' },
  { re: /\b(apn|parcel|tax id)\b/, type: 'text', v: 'property.apn', label: 'Parcel number' },
  { re: /(property|premises|subject).*(address|located)|address of (the )?property|located at|know[n]? as$|^the property$|(property|premises|real estate) at$|concerning the property|street address|^address$|^property$/, type: 'text', v: 'property.address', label: 'Property address' },
  { re: /\bcounty\b/, type: 'text', v: 'property.county', label: 'County' },
  { re: /laws of the state of$|^state of$/, type: 'text', v: 'property.state_name', label: 'State' },
  { re: /\bzip\b|postal code/, type: 'text', v: 'property.zip', label: 'ZIP' },
  { re: /^city\b|city of$/, type: 'text', v: 'property.city', label: 'City' },
  { re: /\blot$/, type: 'text', label: 'Lot' },
  { re: /\bblock$/, type: 'text', label: 'Block' },
  // Leasebacks, holdbacks and amendments: named, typed, not on the record.
  { re: /daily rent/, type: 'currency', label: 'Daily rent' },
  { re: /total rent/, type: 'currency', label: 'Total rent due at closing' },
  { re: /security deposit/, type: 'currency', label: 'Security deposit' },
  { re: /per day|holdover/, type: 'currency', label: 'Holdover rent per day' },
  { re: /move-?\s?out/, type: 'date', label: 'Move-out date' },
  { re: /calendar days|within .*days|days follow|number of days/, type: 'number', label: 'Days' },
  { re: /hold ?back amount|amount of \$?$|the amount of/, type: 'currency', label: 'Amount' },
  { re: /cash portion/, type: 'currency', label: 'Cash portion of sales price' },
  { re: /sum of (all )?financing|financing described/, type: 'currency', label: 'Sum of financing' },
  { re: /assignment fee/, type: 'currency', v: 'deal.assignment_fee', label: 'Assignment fee' },
  { re: /waives?\b/, type: 'text', label: 'Waived (yes / no)' },
  { re: /option fee/, type: 'currency', label: 'Option fee' },
  { re: /option period|option days|end of the option/, type: 'date', v: 'deal.option_ends', label: 'Option period ends' },
  { re: /earnest|\bemd\b|escrow deposit/, type: 'currency', v: (s) => (s === 'acquisition' ? 'deal.inhouse_emd' : 'deal.buyer_emd'), label: 'Earnest money' },
  { re: /(purchase|sales?|contract|total) price|price of|consideration|\bprice\b|\bfor \$$/, type: 'currency', v: 'deal.purchase_price', label: 'Purchase price' },
  { re: /clos(ing|e) date|close of escrow|on or before|closing shall|date of closing|closing date/, type: 'date', v: 'deal.close_date', label: 'Closing date' },
  { re: /title (company|agent|insurer)|escrow (agent|company|holder)|closing agent/, type: 'text', v: 'title.company', label: 'Title company' },
  { re: /offer expires|acceptance deadline|expiration/, type: 'date', v: 'offer.expires', label: 'Offer expires' },
  { re: /executed (the|this) day|day of$/, type: 'date', v: 'doc.date', label: 'Date signed' },
  { re: /entered into (on|as of)|made and entered/, type: 'date', v: 'doc.date', label: 'Date' },
  { re: /effective date|contract date|execution date|date of (this|the) (agreement|contract)|agreement dated|this agreement is (made|dated)|dated$/, type: 'date', v: 'deal.contract_date', label: 'Contract date' },
  { re: /\barv\b|after repair/, type: 'currency', v: 'deal.arv', label: 'ARV' },
  { re: /\b(begin|start|commence|end)s? on$|\bend on the date of$|\beffective on$/, type: 'date' },
  { re: /\$$|\bamount\b|\bfee\b|\bcost\b|\bdollars\b/, type: 'currency' },
  { re: /\bdate\b|\bdeadline\b/, type: 'date' },
  { re: /\bdays?\b/, type: 'number' },
];

/** On an amendment the price and dates are the new ones being agreed, not what the record holds. */
const KEEPS_RECORD_ON_AMENDMENT = new Set(['property.address', 'property.legal_description', 'property.apn', 'property.county', 'property.city', 'property.zip', 'title.company', 'deal.contract_date', 'doc.date']);

const SIGN_RE = /\bsign(ature|ed)?\b|signed by|^by$|^x$/;
// Loose enough for OCR's "Initiled" and "Initaled".
const INITIAL_RE = /\binit\w{0,4}(ls?|led)\b/;
const DATE_RE = /^dated?$|\bdate\b/;
const NAME_RE = /print(ed)?\s*name|typed name|^name$|\bname\b/;

/** "1. Purchase Price: $" → "Purchase Price". Long sentence lead-ins keep their last few words. */
export function tidyLabel(s: string, keep: 'end' | 'start' = 'end'): string {
  let t = s.replace(/[_.…]{2,}/g, ' ').replace(/["“”]/g, '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(\(?[0-9a-z]{1,3}[.)]\s+)+/i, '').replace(/[:$#(\[\s]+$/, '').replace(/^[)\]:\s•●-]+/, '').trim();
  // Punctuation alone ("," between two initials blanks) says nothing.
  if (!/[a-z0-9]/i.test(t)) return '';
  const words = t.split(' ');
  // Inline ("…for the sum of $____") the words nearest the blank matter; a caption over a box reads from its start.
  if (words.length > 8) t = keep === 'end' ? words.slice(-8).join(' ') : words.slice(0, 8).join(' ');
  return t;
}
const pretty = (s: string, keep: 'end' | 'start' = 'end') => {
  const t = tidyLabel(s, keep).replace(/\s*\(.*$/, '').trim();
  const words = t.split(' ');
  const short = words.length > 6 ? (keep === 'end' ? words.slice(-5) : words.slice(0, 6)).join(' ') : t;
  return short ? short.charAt(0).toUpperCase() + short.slice(1) : '';
};

/** The blank beside a signature or initials with nothing between: the same thing for a second person (null when there is no second one). */
function secondOf(prev: Classified, side: Side): Classified | null {
  if (prev.type !== 'initials' && prev.type !== 'signature') return null;
  if (prev.who === 'seller') return { type: prev.type, who: 'seller2', explicit: true };
  // Acme Homes buys as one entity: a second buyer box stays empty.
  if (prev.who === 'buyer' && partyOf('buyer', side) === 'company') return null;
  return prev;
}

/**
 * A signature block with a generic label ("Signature", "By", "X") stacked
 * under another block inherits its context, so without help every block is
 * the seller's. The second generic block is the other side; a third is the
 * second seller. Explicit labels ("Signature of Seller" twice) already go
 * through secondOf above, so only context-inherited blocks promote here.
 */
function stackedNext(who: Who, sigs: { who: Who }[]): Who | null {
  const has = (w: Who) => sigs.some((g) => g.who === w);
  if (who === 'seller') return has('buyer') ? (has('seller2') ? null : 'seller2') : 'buyer';
  if (who === 'buyer') return has('seller') ? (has('seller2') ? null : 'seller2') : 'seller';
  return null;
}

export type Classified =
  | { type: 'signature' | 'initials' | 'date_signed'; who: Who; /** The label itself named the party (not inherited context). */ explicit?: boolean }
  | { type: 'text'; who: Who; printedName: true }
  | { type: FieldType; who: Who | null; variable_key: string | null; label: string };

/**
 * What one blank is, from the words around it. `ctx` is the party the block
 * around it is about; `inSignBlock` is true just under or beside a signature.
 */
export function classify(raw: string, o: { ctx: Who | null; inSignBlock: boolean; side: Side; kind: string; longBlank?: boolean; box?: boolean;
  /** The words right after the blank: "___ days" is a number whatever came before it. */
  after?: string;
  /** The label came from a bracketed party after the blank ("____ (Seller)"): it is that party's name. */
  named?: boolean;
  /** Past the opening of the document: a bare "Buyer: ____" up top names the party, down here it is where they sign. */
  late?: boolean }): Classified {
  const keep = o.box ? 'start' : 'end';
  const label = tidyLabel(raw, keep);
  const l = label.toLowerCase();
  const own = whoIn(l);
  const who = own ?? o.ctx;
  if (o.named && own) {
    const v = PARTY_VARS[partyOf(own, o.side)].name;
    if (v) return { type: 'text', who: null, variable_key: v, label: pretty(label) || label };
  }
  if (o.after && /^\s*((calendar|business)\b|days?\b)/i.test(o.after) && !INITIAL_RE.test(l)) return { type: 'number', who, variable_key: null, label: 'Days' };
  if (o.after && /^\s*(months?|years?|weeks?)\b/i.test(o.after) && !INITIAL_RE.test(l)) return { type: 'number', who, variable_key: null, label: pretty(label) || 'Number' };
  if (o.after && /^\s*per day\b/i.test(o.after)) return { type: 'currency', who, variable_key: null, label: /holdover/i.test(o.after) ? 'Holdover rent per day' : 'Per day' };
  if (/^print(ed)?( name)?$/.test(l) && who) return { type: 'text', who, printedName: true };
  if (INITIAL_RE.test(l)) return { type: 'initials', who: who ?? 'seller', explicit: !!own };
  if (SIGN_RE.test(l) && !/date/.test(l)) return { type: 'signature', who: who ?? 'seller', explicit: !!own };
  // A bare "Seller: ________" on a long line is where the seller signs.
  const bare = l.replace(/\([^)]*\)/g, '').replace(/['’]s?\b/g, '').replace(/[^a-z\s-]/g, '').trim();
  if (own && o.longBlank && !o.box && o.late !== false && bare.split(/\s+/).length <= 2 && whoIn(bare) === own && !/name|email|phone|address/.test(l) && !/tenant|landlord/.test(l)) return { type: 'signature', who: own, explicit: true };
  if (o.inSignBlock && who) {
    if (DATE_RE.test(l)) return { type: 'date_signed', who };
    if (NAME_RE.test(l) && !/company|entity|llc/.test(l)) return { type: 'text', who, printedName: true };
  }
  // "SELLER PRINT NAME": the seller's own name line, theirs in the editor too.
  if (own && /\bprint(ed)?\b/.test(l) && !/e-?mail|phone/.test(l)) return { type: 'text', who: own, printedName: true };
  // "Seller's email", "Buyer (Landlord): ____" — the record has it.
  if (own) {
    const party = partyOf(own, o.side);
    // Only a short label is about the party itself; "payable by Buyer at closing" is about money.
    // "Buyer is ___ / is not ___" is a choice, not a name.
    const short = bare.split(/\s+/).length <= 2 && !/\b(is|are|shall|will|agrees?|may|not)\b/.test(bare);
    const attr = /e-?mail/.test(l) ? 'email' : /phone|tel\b|mobile|cell/.test(l) ? 'phone' : /company|entity|llc/.test(l) && short ? 'entity' : NAME_RE.test(l) || (short && whoIn(bare) === own) ? 'name' : null;
    const v = attr ? PARTY_VARS[party][attr] : undefined;
    if (v) return { type: 'text', who: null, variable_key: v, label: pretty(label, keep) || label };
  }
  // Under a contractor's or our own heading, an address or phone is that party's, not the property's.
  if (!own && (who === 'other' || who === 'company') && /address|\bcity\b|\bstate\b|\bzip\b|postal|phone|e-?mail|business name/.test(l) && !/propert|premises|subject/.test(l)) {
    return { type: /e-?mail/.test(l) ? 'email' : /phone/.test(l) ? 'phone' : 'text', who, variable_key: null, label: pretty(label, keep) || 'Text' };
  }
  for (const r of RULES) {
    if (!r.re.test(l)) continue;
    let v = typeof r.v === 'function' ? r.v(o.side) : r.v ?? null;
    if (v && o.kind === 'amendment' && !KEEPS_RECORD_ON_AMENDMENT.has(v)) v = null;
    return { type: r.type, who: v ? null : who, variable_key: v, label: r.label && (v || !pretty(label, keep) || o.box) ? r.label : pretty(label, keep) || r.label || 'Value' };
  }
  return { type: 'text', who, variable_key: null, label: pretty(label, keep) || 'Text' };
}

// --------------------------------------------------------------------- PDF

type Line = { page: number; y: number; h: number; text: string; xs: number[]; endX: number; items: TextItem[] };

/** Group runs into lines (same page, baselines within a few points), left to right, with an x for every character. */
export function toLines(items: TextItem[]): Line[] {
  const sorted = items.filter((i) => i.str.length).slice().sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  const lines: Line[] = [];
  for (const it of sorted) {
    const last = lines[lines.length - 1];
    const tol = Math.max(2.5, it.h * 0.35);
    if (last && last.page === it.page && Math.abs(last.y - it.y) <= tol) last.items.push(it);
    else lines.push({ page: it.page, y: it.y, h: it.h, text: '', xs: [], endX: 0, items: [it] });
  }
  for (const ln of lines) {
    ln.items.sort((a, b) => a.x - b.x);
    let text = ''; const xs: number[] = []; let endX = 0;
    for (const it of ln.items) {
      if (text && it.x - endX > Math.max(1.5, it.h * 0.2) && !text.endsWith(' ')) { text += ' '; xs.push(endX); }
      const cw = it.w / Math.max(1, it.str.length);
      for (let i = 0; i < it.str.length; i++) { text += it.str[i]; xs.push(it.x + cw * i); }
      endX = Math.max(endX, it.x + it.w);
      ln.h = Math.max(ln.h, it.h);
    }
    ln.text = text; ln.xs = xs; ln.endX = endX;
  }
  return lines;
}

const BLANK = /_{3,}|\.{6,}|…{3,}/g;
const BOX = /[☐□❑▢]|\[\s?\]/g;
const SIGN_CAPTION = /^(.{0,30}\b)?signature\b|^signature of|^by:?$/i;

/** Fields a person signs with: what is left on a form that is already filled in. */
export const isSigning = (f: Pick<Found, 'type' | 'printedName'>) => f.type === 'signature' || f.type === 'initials' || f.type === 'date_signed' || !!f.printedName;

/**
 * Every blank on the document. `name` and `kind` (lib/contracts guessKind)
 * decide which side of the deal it is, and so who "Buyer" means.
 * `signOnly` keeps just the signatures, initials, dates and printed names;
 * left out, it is on when the document is a form someone already filled in.
 */
export function detectFields(items: TextItem[], pages: PageDim[], shapes: Shape[] = [],
  meta: { name?: string; kind?: string; signOnly?: boolean; /** Pages whose words are drawn as outlines (lib/pdf-shapes), read or not. */ outlined?: number[] } = {}): { found: Found[]; side: Side; signOnly: boolean } {
  const kind = meta.kind ?? 'other';
  const side = sideOf(meta.name ?? '', kind);
  // On a page that had to be read off its image, the real text is what was typed into the form: an "X" in a box, "Unknown" on a line.
  const ocrPages = new Set([...(meta.outlined ?? []), ...items.filter((i) => i.ocr).map((i) => i.page)]);
  // An outlined page OCR never read has no labels at all: every drawn line on it would come out as a nameless "Text" box.
  const unread = new Set([...ocrPages].filter((p) => !items.some((i) => i.ocr && i.page === p)));
  const isFill = (i: TextItem) => !i.ocr && ocrPages.has(i.page);
  const fills = items.filter((i) => isFill(i) && /[a-z0-9]/i.test(i.str)).length;
  // A filled-in form (a seller's disclosure back from the listing agent) needs signing, not filling.
  const signOnly = meta.signOnly ?? fills >= 3;
  // Fills say a blank is taken (textIn reads every item) but never name one.
  const lines = toLines(items.filter((i) => !isFill(i)));
  const found: Found[] = [];
  const sigs: { page: number; x0: number; x1: number; y: number; who: Who; skip?: boolean }[] = [];
  const heads: { page: number; x: number; y: number; who: Who }[] = [];

  const add = (page: number, xPt: number, yTopPt: number, wPt: number, hPt: number, c: Classified) => {
    const p = pages[page - 1] ?? { width: 612, height: 792 };
    if ((c.type === 'signature' || c.type === 'initials') && c.who && !((c as { explicit?: boolean }).explicit ?? false)) {
      // A generic block stacked under another inherits its context. The
      // second generic block is the other side's, not the same seller twice.
      // Only same-type boxes count (initials beside a signature are not a
      // second signature), and an explicit party label never promotes.
      const prior = found.filter((g) => g.page === page && g.type === c.type && g.who != null).map((g) => ({ who: g.who as Who }));
      if (prior.some((g) => g.who === (c as { who: Who }).who)) {
        const next = stackedNext((c as { who: Who }).who, prior);
        if (next) c = { type: c.type, who: next, explicit: true };
      }
    }
    if (c.type === 'signature' && c.who) {
      // "Signature of Seller" twice on one row: the second is the second seller's (or nobody's, for Acme Homes buying as one).
      const twin = sigs.find((g) => g.page === page && g.who === c.who && Math.abs(g.y - (yTopPt + hPt)) < 10 && (xPt >= g.x1 - 4 || xPt + wPt <= g.x0 + 4));
      if (twin) {
        const again = secondOf(c, side);
        if (!again || again.who == null) { sigs.push({ page, x0: xPt, x1: xPt + wPt, y: yTopPt + hPt, who: c.who, skip: true }); return; }
        c = { type: 'signature', who: again.who, explicit: true };
      }
    } else if (c.type === 'date_signed' || 'printedName' in c) {
      // The date and name under a signature nobody gets go with it.
      if (sigAt(page, xPt, yTopPt + hPt)?.skip) return;
    }
    const w = Math.min(1, wPt / p.width), h = Math.min(1, hPt / p.height);
    const f: Found = {
      page, x: clamp(xPt / p.width, 0, 1 - w), y: clamp(yTopPt / p.height, 0, 1 - h), w, h,
      type: c.type, who: c.who,
      ...('printedName' in c ? { printedName: true, label: 'Printed name' } : {}),
      ...('variable_key' in c ? { variable_key: c.variable_key, label: c.label } : {}),
      required: c.type !== 'checkbox' && !('variable_key' in c && !c.variable_key && !c.who),
    };
    if (found.some((g) => g.page === f.page && overlap(g, f) > 0.45)) return;
    found.push(f);
    if (c.type === 'signature' && c.who) sigs.push({ page, x0: xPt, x1: xPt + wPt, y: yTopPt + hPt, who: c.who });
  };
  const sigAt = (page: number, x: number, y: number) => {
    let best: (typeof sigs)[number] | null = null;
    for (const g of sigs) {
      // A block runs signature, printed name, title, date: the date can sit four roomy lines down.
      if (g.page !== page || y < g.y - 4 || y - g.y > 110 || x < g.x0 - 80 || x > g.x1 + 40) continue;
      if (!best || g.y > best.y) best = g;
    }
    return best;
  };
  const headAt = (page: number, x: number, y: number) => {
    let best: (typeof heads)[number] | null = null;
    for (const h of heads) {
      if (h.page !== page || h.y > y + 2 || y - h.y > 140 || h.x > x + 12) continue;
      if (!best || h.x > best.x + 20 || (Math.abs(h.x - best.x) <= 20 && h.y > best.y)) best = h;
    }
    return best;
  };
  /** The signature just left of a blank on its row: "Seller ____ Date ____ | Seller ____ Date ____". */
  const rowSigAt = (page: number, x: number, y: number) =>
    sigs.filter((g) => g.page === page && Math.abs(g.y - y) < 8 && g.x1 <= x + 4).sort((a, b) => b.x1 - a.x1)[0];
  // The nearer of the two wins: a "BUYER (LANDLORD):" heading under the seller's block starts the buyer's.
  const ctxAt = (page: number, x: number, y: number): Who | null => {
    const g = sigAt(page, x, y), h = headAt(page, x, y);
    // "Signature of Seller" under the second seller's line still says seller; the signature knows it is the second.
    if (g && h) return h.y > g.y - 2 && !(h.who === 'seller' && g.who === 'seller2') ? h.who : g.who;
    return g?.who ?? h?.who ?? null;
  };
  const isLate = (page: number, y: number) => page > 1 || pages.length === 1 ? page === pages.length || y > (pages[page - 1]?.height ?? 792) * 0.5 : y > (pages[0]?.height ?? 792) * 0.55;

  // Text that sits inside a drawn box or on a drawn rule means that shape is filled in already (or is decoration).
  const textIn = (page: number, x0: number, y0: number, x1: number, y1: number) =>
    items.some((it) => it.page === page && it.str.trim() && !/^[_.…\s]+$/.test(it.str) && it.x + it.w / 2 > x0 && it.x + it.w / 2 < x1 && it.y - it.h * 0.3 > y0 && it.y - it.h * 0.3 < y1);

  const doLine = (li: number) => {
    const ln = lines[li];
    const below = lines[li + 1] && lines[li + 1].page === ln.page && lines[li + 1].y - ln.y < Math.max(26, ln.h * 2.6) ? lines[li + 1] : null;
    const trimmed = ln.text.trim();

    // Underscore blanks: the words before one (or the caption under it) are its label.
    const blanks = [...ln.text.matchAll(BLANK)];
    let prevEnd = 0;
    let prev: Classified | null = null;
    for (const [bi, m] of blanks.entries()) {
      const start = m.index!, end = start + m[0].length;
      const x0 = ln.xs[start] ?? 0;
      const x1 = end < ln.xs.length ? ln.xs[end] : ln.endX;
      let label = ln.text.slice(prevEnd, start);
      const after = ln.text.slice(end, blanks[bi + 1]?.index ?? ln.text.length);
      // "____ (Seller) and ____ (Buyer)": a party in brackets right after the blank names it.
      const tag = /^\s*\(([^)]{2,30})\)/.exec(after);
      const referred = /^\W*(hereinafter )?(referred to as|called)\s+["“']?([a-z ]{3,20})/i.exec(after);
      const named = !!(tag && whoIn(tag[1])) || !!(referred && whoIn(referred[3]));
      if (referred && whoIn(referred[3])) label = referred[3];
      else if (tag && (named || !tidyLabel(label))) label = tag[1];
      else if (!tidyLabel(label) && bi === blanks.length - 1) label = after.replace(BLANK, ' ');
      // Two blanks side by side with nothing between them ("Seller ____ ____"): the second is the first again, for a second person.
      const under = below ? textUnder(below, x0, x1) : '';
      if (!tidyLabel(label) && !tidyLabel(under) && prev && bi > 0 && (prev.type === 'initials' || prev.type === 'signature')) {
        const again = secondOf(prev, side);
        prevEnd = end;
        if (again) add(ln.page, x0, ln.y - (again.type === 'signature' ? 28 : 20), Math.max(24, x1 - x0), again.type === 'signature' ? 30 : 22, again);
        continue;
      }
      let caption = '';
      if (!tidyLabel(label) && below) caption = textUnder(below, x0, x1);
      let from = prevEnd;
      while (from < start && ln.text[from] === ' ') from++;
      const lx = Math.min(ln.xs[from] ?? x0, x0);
      prevEnd = end;
      const width = Math.max(24, x1 - x0);
      // On a row like "Seller: ____ Print: ____", the print name belongs to whoever signs just left of it.
      const rowSig = rowSigAt(ln.page, x0, ln.y);
      // Two blocks side by side ("COMPANY | CONTRACTOR" over "Signature ___ Signature ___"): the heading over this column says whose it is, not the signature to its left.
      const head = rowSig ? headAt(ln.page, lx, ln.y) : null;
      const colHead = head && head.x >= rowSig!.x1 - 4 ? head.who : null;
      // "Initials: Company ___ Contractor ___": a bare party name after an initials or signature box is that party's box.
      const partyOnly = tidyLabel(label).replace(/[^a-z\s]/gi, ' ').trim();
      const sameKind: Who | null = prev && (prev.type === 'initials' || prev.type === 'signature') && partyOnly && partyOnly.split(/\s+/).length <= 2 ? whoIn(partyOnly) : null;
      const c: Classified = sameKind && prev ? { type: prev.type as 'initials' | 'signature', who: sameKind, explicit: true } : classify(tidyLabel(label) ? label : caption, { ctx: colHead ?? (prev && prev.type === 'signature' ? prev.who : null) ?? rowSig?.who ?? ctxAt(ln.page, lx, ln.y), inSignBlock: !!sigAt(ln.page, lx, ln.y) || !!sigAt(ln.page, x0, ln.y) || !!rowSig || /sign/i.test(caption + label), side, kind, longBlank: width >= 150, late: isLate(ln.page, ln.y), after, named });
      prev = c;
      // Never taller than the gap to the line above, or it would swallow that line's blank.
      const room = li > 0 && lines[li - 1].page === ln.page ? ln.y - lines[li - 1].y - 1 : 40;
      const tall = Math.max(Math.min(ln.h * 1.25, room), Math.min(c.type === 'signature' ? 30 : c.type === 'initials' ? 22 : Math.max(12, ln.h * 1.25), room));
      add(ln.page, x0, ln.y - tall + 2, width, tall, c);
    }

    // Checkbox glyphs: the words after one are its label.
    for (const m of ln.text.matchAll(BOX)) {
      const at = m.index!;
      const x0 = ln.xs[at] ?? 0;
      const after = ln.text.slice(at + m[0].length).split(BOX)[0];
      const label = pretty(after).split(' ').slice(0, 6).join(' ') || 'Option';
      const size = Math.max(9, ln.h);
      add(ln.page, x0, ln.y - size + 1, size, size, { type: 'checkbox', who: ctxAt(ln.page, x0, ln.y), variable_key: null, label });
    }

    // A caption under a drawn signature line: "Seller Signature", "Signature of Buyer", "By:".
    if (!blanks.length && trimmed.length <= 60 && SIGN_CAPTION.test(trimmed) && !/date of signature/i.test(trimmed)) {
      const x0 = ln.items[0].x;
      const who = whoIn(trimmed) ?? ctxAt(ln.page, x0, ln.y) ?? 'seller';
      const di = trimmed.toLowerCase().lastIndexOf('date');
      const dx = di > 10 ? ln.xs[ln.text.indexOf(trimmed) + di] ?? null : null;
      // A drawn rule just under or above the caption is the line itself; otherwise the box sits above the caption.
      const rule = shapes.find((s) => s.page === ln.page && s.kind === 'rule' && s.x <= x0 + 20 && s.x + s.w >= x0 + 40 && s.y > ln.y - ln.h - 26 && s.y < ln.y + 44);
      if (/^by:?$/i.test(trimmed)) add(ln.page, ln.endX + 4, ln.y - 26, 200, 30, { type: 'signature', who });
      else if (rule && rule.y > ln.y) add(ln.page, Math.max(rule.x, x0), Math.max(ln.y + 2, rule.y - 30), Math.min(rule.w, 260), Math.min(29, rule.y - ln.y - 2), { type: 'signature', who });
      else add(ln.page, x0, ln.y - ln.h - 32, dx != null ? Math.max(90, Math.min(210, dx - x0 - 8)) : 210, 30, { type: 'signature', who });
      if (dx != null) add(ln.page, dx, ln.y - ln.h - 16, 110, 14, { type: 'date_signed', who });
    }
  };

  // Drawn boxes: an empty rectangle is a blank. Its label is the text just above it, or to its left.
  const doBox = (s: Shape) => {
    const p = pages[s.page - 1] ?? { width: 612, height: 792 };
    if (s.h >= 90 || s.y < p.height * 0.07 || s.w > p.width * 0.95) return;
    if (textIn(s.page, s.x, s.y, s.x + s.w, s.y + s.h)) return;
    const label = labelNear(lines, s, shapes);
    const c = classify(label, { ctx: ctxAt(s.page, s.x, s.y), inSignBlock: !!sigAt(s.page, s.x, s.y), side, kind, box: true });
    add(s.page, s.x + 1, s.y + 1, s.w - 2, s.h - 2, c);
  };

  // Drawn rules with nothing written on them, a row at a time so that a row of
  // initials ("Initialed by Buyer ___ ___ and Seller ___ ___") reads as one.
  type RowPrev = { s: Shape; c: Classified };
  let rowPrev = null as RowPrev | null;
  const doRule = (s: Shape) => {
    const p = pages[s.page - 1] ?? { width: 612, height: 792 };
    if (s.w > p.width * 0.9 || s.y < p.height * 0.025) return;
    if (textIn(s.page, s.x + 2, s.y - 14, s.x + s.w - 2, s.y + 1)) return;
    // A page-wide divider under a line that already has its own blank ("Original Contract Date: ____") is a separator, not a write-in line.
    if (s.w > p.width * 0.65 && !tidyLabel(leftOf(lines, s, shapes))) {
      const above = lines.filter((l) => l.page === s.page && l.y <= s.y && s.y - l.y < 36).sort((a, b) => b.y - a.y)[0];
      if (above && (/_{3,}/.test(above.text) || /[.!?]$/.test(above.text.trim()))) return;
    }
    const last: RowPrev | null = rowPrev;
    const sameRow: RowPrev | null = last && last.s.page === s.page && Math.abs(last.s.y - s.y) < 4 ? last : null;
    const left = leftOf(lines, s, shapes);
    const row = lines.filter((l) => l.page === s.page && Math.abs(l.y - s.y) < Math.max(8, l.h)).map((l) => l.text).join(' ');
    let c: Classified;
    // A caption under it ("Signature of Seller ____ Date") makes it its own blank, not the one before it again.
    const cap = captionUnder(lines, s);
    const captioned = /\b(date|sign|name|initial)/i.test(cap) || !!whoIn(cap);
    if (sameRow && !tidyLabel(left) && !captioned && (sameRow.c.type === 'initials' || sameRow.c.type === 'signature')) {
      const again = secondOf(sameRow.c, side);
      rowPrev = { s, c: sameRow.c };
      if (again) add(s.page, s.x, s.y - 22, s.w, 22, again);
      return;
    }
    if (INITIAL_RE.test(row.toLowerCase()) && s.w < 120) c = { type: 'initials', who: whoIn(left) ?? (sameRow?.c.who ?? null) ?? 'seller', explicit: !!whoIn(left) };
    else {
      const right = rightOf(lines, s, shapes);
      const tag = /^\s*\(([^)]{2,30})\)/.exec(right) ?? /^\W*(?:hereinafter )?(?:referred to as|called)\s+["“']?([a-z ]{3,20})/i.exec(right);
      const rowSig = rowSigAt(s.page, s.x, s.y);
      c = classify(tag && whoIn(tag[1]) ? tag[1] : labelNear(lines, s, shapes), { ctx: rowSig?.who ?? ctxAt(s.page, s.x, s.y), inSignBlock: !!sigAt(s.page, s.x, s.y) || !!rowSig, side, kind, longBlank: s.w >= 150, late: isLate(s.page, s.y), after: right, named: !!(tag && whoIn(tag[1])) });
    }
    rowPrev = { s, c };
    const tall = c.type === 'signature' ? 30 : c.type === 'initials' ? 22 : 14;
    add(s.page, s.x, s.y - tall, c.type === 'signature' ? Math.min(s.w, 300) : s.w, tall, c);
  };

  // Short heading-like runs naming a party ("SELLER (TENANT):", "BUYER:") set context for their column.
  for (const ln of lines) {
    const t = ln.text.trim();
    if (!whoIn(t) || t.length > 60 || /_{3,}/.test(t)) continue;
    for (const it of ln.items) { const w = whoIn(it.str); if (w && it.str.trim().length <= 34) heads.push({ page: ln.page, x: it.x, y: ln.y, who: w }); }
  }
  // Then every blank in reading order, so a signature drawn as a line is known before the "Print name" and "Date" under it.
  type Step = { page: number; y: number; x: number; run: () => void };
  const steps: Step[] = [
    ...lines.map((ln, li) => ({ page: ln.page, y: ln.y, x: ln.items[0]?.x ?? 0, run: () => doLine(li) })),
    ...shapes.filter((sh) => sh.kind === 'box').map((sh) => ({ page: sh.page, y: sh.y + Math.min(sh.h, 14), x: sh.x, run: () => doBox(sh) })),
    ...shapes.filter((sh) => sh.kind === 'rule').map((sh) => ({ page: sh.page, y: sh.y, x: sh.x, run: () => doRule(sh) })),
  ];
  // Rows a point or two apart are one row, read left to right.
  steps.sort((p, q) => p.page - q.page || (Math.abs(p.y - q.y) < 3 ? p.x - q.x : p.y - q.y));
  for (const st of steps) st.run();

  const out = found.filter((f) => !unread.has(f.page) && (!signOnly || isSigning(f)));
  out.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  return { found: out, side, signOnly };
}

/** The words that name a drawn blank: on its line to the left, else just above it, else just under it. */
/** The words on a blank's own line, to its left, since the previous blank on that row ("Lot ___ Block ___"). */
function leftOf(lines: Line[], s: Shape, shapes: Shape[]): string {
  const mid = s.kind === 'rule' ? s.y : s.y + Math.min(s.h, 24) / 2;
  const fence = Math.max(0, ...shapes.filter((o) => o !== s && o.page === s.page && o.kind === s.kind && Math.abs(o.y - s.y) < 4 && o.x + o.w <= s.x + 2).map((o) => o.x + o.w));
  return lines.filter((l) => l.page === s.page && Math.abs(l.y - mid) < Math.max(8, l.h) && l.items.some((it) => it.x < s.x))
    .map((l) => l.items.filter((it) => it.x + it.w <= s.x + 4 && it.x >= fence - 2).map((it) => it.str).join(' ')).find((t) => tidyLabel(t)) ?? '';
}

/** The words on a blank's own line, to its right, up to the next blank on that row. */
function rightOf(lines: Line[], s: Shape, shapes: Shape[]): string {
  const mid = s.kind === 'rule' ? s.y : s.y + Math.min(s.h, 24) / 2;
  const end = s.x + s.w;
  const fence = Math.min(Infinity, ...shapes.filter((o) => o !== s && o.page === s.page && o.kind === s.kind && Math.abs(o.y - s.y) < 4 && o.x >= end - 2).map((o) => o.x));
  return (lines.filter((l) => l.page === s.page && Math.abs(l.y - mid) < Math.max(8, l.h))
    .map((l) => l.items.filter((it) => it.x >= end - 4 && it.x + it.w <= fence + 2).map((it) => it.str).join(' ').trim()).find(Boolean) ?? '');
}

/** The words printed straight under a blank, within its span. */
function captionUnder(lines: Line[], s: Shape): string {
  const bottom = s.kind === 'rule' ? s.y : s.y + s.h;
  const capLine = lines.filter((l) => l.page === s.page && l.y > bottom && l.y - bottom < 14).sort((a, b) => a.y - b.y)[0];
  return capLine ? textUnder(capLine, s.x, s.x + s.w) : '';
}

function labelNear(lines: Line[], s: Shape, shapes: Shape[]): string {
  const onPage = lines.filter((l) => l.page === s.page);
  // A bracketed caption straight under the line, or right after it, names it outright: "(Address of Property)", "(Seller)".
  const cap = captionUnder(lines, s);
  if (/^\(.{3,40}\)/.test(cap)) return cap.replace(/^\((.*?)\).*$/, '$1');
  // TXR forms caption a signing line underneath: "Seller's Signature   Date", "Buyer's Printed Name".
  // The broker (or their associate) signing is our side of the paper.
  if (s.kind === 'rule' && /\b(signature|printed name|initials)\b/i.test(cap)) {
    return cap.replace(/\s+(date|license no\.?)\s*$/i, '').replace(/\bbroker(['’]s)?(\s+associate(['’]s)?)?\b/i, 'Company').trim();
  }
  // A party name or "Date" printed under a bare line: the line is where they sign, or the date they do.
  if (s.kind === 'rule' && !tidyLabel(leftOf(lines, s, shapes))) {
    // "Buyer          Date" under one line, sometimes with no space characters between them.
    const c0 = cap.split(/\s{2,}/)[0].trim().replace(/\s*date$/i, '').trim();
    if (c0 && c0.split(/\s+/).length <= 3 && whoIn(c0)) return `${c0} signature`;
    if (/^date\b/i.test(c0)) return 'Date';
  }
  const right = rightOf(lines, s, shapes);
  if (/^\(.{3,40}\)/.test(right)) return right.replace(/^\((.*?)\).*$/, '$1');
  let left = leftOf(lines, s, shapes);
  // "____ Addition": nothing before it on the row, so the words after it are its name.
  if (!/[a-z]{2}/i.test(left) && s.kind === 'rule' && /[a-z]{3}/i.test(right)) left = right.split(/[,.;]/)[0];
  if (left && s.kind === 'rule') return left;
  const above = onPage.filter((l) => l.y <= s.y + 2 && s.y - l.y < 34 && l.items.some((it) => it.x < s.x + s.w && it.x + it.w > s.x - 30)).sort((a, b) => b.y - a.y)[0];
  if (above) return above.text;
  if (left) return left;
  const under = onPage.filter((l) => l.y > s.y + s.h && l.y - (s.y + s.h) < 16 && l.items.some((it) => it.x < s.x + s.w && it.x + it.w > s.x)).sort((a, b) => a.y - b.y)[0];
  return under ? textUnder(under, s.x, s.x + s.w) : '';
}

function textUnder(line: Line, x0: number, x1: number): string {
  let s = '';
  for (let i = 0; i < line.text.length; i++) {
    const x = line.xs[i];
    if (x >= x0 - 6 && x <= x1 + 2) s += line.text[i];
  }
  return s.trim();
}

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
function overlap(a: Found, b: Found): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return (ix * iy) / Math.max(1e-9, Math.min(a.w * a.h, b.w * b.h));
}

// ------------------------------------------------------------ form fields

/** A fillable box the PDF itself defines (an AcroForm widget), in fractions of the page like Found. */
export type FormWidget = {
  page: number; x: number; y: number; w: number; h: number; kind: 'text' | 'checkbox' | 'choice' | 'signature'; name: string;
  /** The PDF's own field name (radios share one), whether it is a radio and the answer it gives, and what the box holds now. */
  field?: string; radio?: boolean; choice?: string; readOnly?: boolean; value?: string | null; options?: string[];
};

/** "Text1", "Check Box 12", "undefined_3": a name that says nothing about the box. */
const GENERIC_NAME = /^(text|check ?box|checkbox|field|undefined|untitled|button|group|txt|cb)?[\s_#.-]*\d*(\.\d+)*$/i;

/**
 * A fillable PDF (TREC and TXR forms, most government forms) already says
 * where every value goes: use its boxes exactly. What each box is comes, in
 * order, from:
 * 1. the words right after it: "____ (Seller)" is the seller's name, "____
 *    (Escrow Agent)" the title company, "$____ as the Option Fee" the option
 *    fee (TREC states a box's role after it);
 * 2. a signature, initials or signed date the page found there;
 * 3. the field's tooltip or name (TREC names a box after the words before it:
 *    "Addition, City of", "County of", "Email Address"), where a bare
 *    "Address", "City" or "Phone" in a contact block is typed, never filled
 *    from the property;
 * 4. what the page found there, for a box with a name like "Text12".
 * Values go to whoever prepares the paper; signatures, initials and signed
 * dates stay with their party, and a box right after one ("Buyer [ ] [ ]")
 * is the second of the same. On a page that is a real form (3+ boxes) every
 * value box is the form's own, so blanks found only on the page there (dotted
 * leaders) are dropped; signature lines with no box over them are kept.
 */
/**
 * A fillable PDF's own boxes as fields, one each, holding what the PDF holds
 * now: fill-only opens such a form ready to type in, the way a PDF reader does.
 * Read-only boxes stay the PDF's.
 */
export function formFieldsOf(widgets: FormWidget[], role: string): FieldDef[] {
  const group = (s: string) => s.replace(/[^a-z0-9_.]/gi, '_').slice(0, 60) || 'question';
  return widgets.filter((w) => !w.readOnly).map((w): FieldDef => {
    const name = GENERIC_NAME.test(w.name.trim()) ? '' : w.name.trim();
    const label = (name && pretty(name)) || null;
    const at = { role, page: w.page, x: w.x, y: w.y, w: w.w, h: w.h, required: false, read_only: false, value: w.value ?? null };
    if (w.kind === 'signature') return { ...at, type: 'signature', label, value: null };
    // A radio's answer is its export value, unless the form numbers them (0, 1, 2).
    if (w.radio) return { ...at, type: 'radio', group_key: group(w.field || name), label: w.choice && !/^\d+$/.test(w.choice) ? w.choice : label };
    if (w.kind === 'checkbox') return { ...at, type: 'checkbox', label };
    if (w.kind === 'choice' && w.options?.length) return { ...at, type: 'dropdown', options: w.options, label };
    return { ...at, type: 'text', label };
  });
}

export function withFormFields(found: Found[], widgets: FormWidget[], o: { side: Side; kind: string; items?: TextItem[]; pages?: PageDim[] }): Found[] {
  if (!widgets.length) return found;
  const used = new Set<Found>();
  const out: Found[] = [];
  /** Boxes the words right after them named ("(Escrow Agent)", "days", "as the Option Fee"): their type and label are sure. */
  const sure = new Set<Found>();
  const plainHit = (f: Found) => f.type === 'text' && !f.variable_key && !f.printedName;
  const signs = (t: FieldType) => t === 'signature' || t === 'initials' || t === 'date_signed';
  const fromClass = (c: Classified, box: Found): Found => {
    if (c.type === 'signature' || c.type === 'initials' || c.type === 'date_signed') return { ...box, type: c.type, who: c.who, required: c.type !== 'date_signed' };
    if ('printedName' in c) return { ...box, type: 'text', who: c.who, printedName: true };
    return 'variable_key' in c ? { ...box, type: c.type, who: null, variable_key: c.variable_key, label: c.label } : box;
  };
  for (const wd of widgets) {
    const box: Found = { page: wd.page, x: wd.x, y: wd.y, w: wd.w, h: wd.h, type: 'text', who: null, required: false };
    const hit = found.filter((f) => f.page === wd.page && overlap(f, box) > 0.3).sort((a, b) => overlap(b, box) - overlap(a, box))[0];
    if (hit) used.add(hit);
    const at = { page: box.page, x: box.x, y: box.y, w: box.w, h: box.h };
    const name = GENERIC_NAME.test(wd.name.trim()) ? '' : wd.name.trim();
    if (wd.kind === 'checkbox') { out.push({ ...box, type: 'checkbox', label: hit?.label || (name && pretty(name, 'end')) || null }); continue; }
    if (wd.kind === 'signature') { out.push({ ...box, type: 'signature', who: hit?.who ?? whoIn(name.toLowerCase()) ?? null, required: true }); continue; }
    // 1. The words right after the box.
    const after = o.items && o.pages ? textAfter(wd, o.items, o.pages) : '';
    const cls = (t: string) => classify(t, { ctx: null, inSignBlock: false, side: o.side, kind: o.kind, after });
    const cap = /^\s*\(([^)]{1,40})\)/.exec(after)?.[1]?.trim();
    if (cap) {
      const who = whoIn(cap.toLowerCase());
      const v = who && cap.split(/\s+/).length <= 2 ? PARTY_VARS[partyOf(who, o.side)].name : undefined;
      const f = v ? { ...box, variable_key: v, label: WHO_LABELS[who!] }
        : /address\s*\/\s*zip/i.test(cap) ? { ...box, variable_key: 'property.address', label: 'Property address' }
        : CONTACT_LABEL.test(cap) ? { ...box, type: contactType(cap), label: pretty(cap) || cap }
        : { ...fromClass(cls(cap), box), label: pretty(cap) || cap };
      out.push(f); sure.add(f); continue;
    }
    const role = /^\s*as\s+(?:the\s+)?(.{3,40})/i.exec(after)?.[1];
    if (role) {
      const c = cls(role);
      if (!(c.type === 'text' && !('printedName' in c) && !('variable_key' in c && c.variable_key))) { const f = fromClass(c, box); out.push(f); sure.add(f); continue; }
    }
    // 2. A signing box the page found here.
    if (hit && signs(hit.type)) { out.push({ ...hit, ...at }); continue; }
    // 3. The field's own name.
    if (name) {
      // "EXECUTED the __ day of ____, 20__": the month, typed.
      if (/\bday of$/i.test(name)) { out.push({ ...box, label: 'Month' }); continue; }
      if (CONTACT_LABEL.test(name)) { const f = { ...box, type: contactType(name), label: pretty(name) || name }; out.push(f); sure.add(f); continue; }
      const c = cls(name);
      const plain = c.type === 'text' && !('printedName' in c) && !('variable_key' in c && c.variable_key);
      if (!plain || !hit || plainHit(hit)) { out.push(plain && hit ? { ...hit, ...at, label: hit.label || ('label' in c ? c.label : null) } : fromClass(c, box)); continue; }
    }
    // 4. What the page found here.
    out.push(hit ? { ...hit, ...at } : box);
  }
  // "... and Seller [ ]" on a row of initials: a box too small for a name is that party's initials.
  for (const f of out) {
    if (f.type !== 'text' || f.w > 0.08 || !f.variable_key) continue;
    const who = whoIn(String(f.label ?? '').toLowerCase());
    if (!who || !out.some((g) => g.type === 'initials' && g.page === f.page && Math.abs(g.y - f.y) < 0.01)) continue;
    Object.assign(f, { type: 'initials', who, variable_key: null, label: null, required: true });
  }
  // "Initialed by Buyer [ ] [ ] and Seller [ ] [ ]": a small box right after an initials or signature box is the second of that party.
  for (let i = out.length - 1; i >= 0; i--) {
    const f = out[i];
    if (f.type !== 'text' || f.w > 0.12) continue;
    const prev = out.find((g) => g !== f && g.page === f.page && (g.type === 'initials' || g.type === 'signature') && g.who
      && Math.abs((g.y + g.h / 2) - (f.y + f.h / 2)) < Math.max(g.h, f.h) * 0.6 && f.x >= g.x + g.w - 0.005 && f.x - (g.x + g.w) < 0.03 && f.h < g.h * 1.6 && g.h < f.h * 1.6);
    if (!prev) continue;
    const next = secondOf({ type: prev.type as 'initials' | 'signature', who: prev.who! }, o.side);
    if (!next) { out.splice(i, 1); continue; }
    out[i] = { page: f.page, x: f.x, y: f.y, w: f.w, h: f.h, type: next.type, who: next.who, required: true };
  }
  // A value in the form's own box is filled in by whoever prepares the paper, not asked of a signer.
  // A box nothing sure names is plain text with no guessed caption: a wrong "Currency" on a date box
  // would refuse what is typed, and TREC's names ("Q", "12A") are not captions.
  for (const f of out) {
    if (signs(f.type) || f.printedName) continue;
    f.who = null;
    if (f.variable_key || sure.has(f) || f.type === 'checkbox') continue;
    f.type = /^\s*days?\b/i.test(o.items && o.pages ? textAfter(f as unknown as FormWidget, o.items, o.pages) : '') ? 'number' : 'text';
    f.label = null;
  }
  const formPages = new Set([...new Set(widgets.map((w) => w.page))].filter((n) => widgets.filter((w) => w.page === n).length >= 3));
  const signing = (f: Found) => signs(f.type) || !!f.printedName;
  // Signature lines and anything else the page shows that no box covers.
  for (const f of found) {
    if (used.has(f) || out.some((g) => g.page === f.page && overlap(f, g) > 0.3)) continue;
    if (formPages.has(f.page) && !signing(f)) continue;
    out.push(f);
  }
  return out;
}

/** A bare contact label ("Address", "City", "Phone", "License No."): someone's contact block, typed, never the property's. */
const CONTACT_LABEL = /^(address|city|state|zip( code)?|phone( no\.?| number)?|telephone|fax|e-?mail( address)?|license( no\.?| number)?|date\/time)$/i;
const contactType = (l: string): FieldType => (/e-?mail/i.test(l) ? 'email' : /phone|fax/i.test(l) ? 'phone' : 'text');

/** The words right after a box: on its line, or starting the next when the box runs to the margin. */
function textAfter(wd: FormWidget, items: TextItem[], pages: PageDim[]): string {
  const p = pages[wd.page - 1];
  if (!p) return '';
  const top = wd.y * p.height, bottom = (wd.y + wd.h) * p.height, right = (wd.x + wd.w) * p.width;
  const onPage = items.filter((it) => it.page === wd.page && it.str.trim());
  const line = onPage.filter((it) => it.y >= top - 2 && it.y <= bottom + 3 && it.x >= right - 3 && it.x - right < 14).sort((a, b) => a.x - b.x);
  if (line.length) return line.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
  if (right < p.width * 0.8) return '';
  const next = onPage.filter((it) => it.y > bottom + 1 && it.y - bottom < 22 && it.x < p.width * 0.3).sort((a, b) => a.y - b.y || a.x - b.x)[0];
  return next?.str.trim() ?? '';
}

// ------------------------------------------------------------ recipients

export type TemplateRole = { role: string; label?: string | null; party?: string | null; recipient_type?: string | null };

/**
 * Give every found blank to a recipient on the template, as the editor's
 * FieldDef. A party in the document ("Seller", "Buyer (Landlord)") goes to the
 * template role for that party; a value the record fills, and anything nobody
 * is named for, goes to the side that prepares the paper (our company signer
 * when there is one), locked when it is bound to the record.
 */
export function assignRoles(found: Found[], roles: TemplateRole[], side: Side): FieldDef[] {
  if (!roles.length) return [];
  const signers = roles.filter((r) => r.recipient_type !== 'filler');
  const byParty = (p: Party) => roles.find((r) => r.party === p) ?? roles.find((r) => (r.role + ' ' + (r.label ?? '')).toLowerCase().includes(p === 'company' ? 'company' : p));
  const forWho = (w: Who): TemplateRole | undefined =>
    byParty(partyOf(w, side)) ?? roles.find((r) => whoIn(`${r.role} ${r.label ?? ''}`.replace(/_/g, ' ')) === w)
    // No second seller on the template: their boxes go to the seller, who can hand them on.
    ?? (w === 'seller2' ? byParty(partyOf('seller', side)) : undefined);
  const preparer = byParty('company') ?? roles[0];
  // Roles that say which party they are (Seller, Buyer...), not just "Signer 1".
  const named = roles.some((r) => (r.party && r.party !== 'other') || whoIn(`${r.role} ${r.label ?? ''}`.replace(/_/g, ' ')));
  // A one-time send to one person: the paper says "Contractor" (or Client, Consultant…), the contract's only
  // outside signer is filed as a seller or buyer. Nobody else on the paper claims that signer, so the boxes are theirs.
  const claimed = new Set(found.map((f) => (f.who && f.who !== 'other' ? forWho(f.who)?.role : undefined)).filter(Boolean));
  const spare = signers.filter((r) => !claimed.has(r.role) && r.party !== 'company' && whoIn(`${r.role} ${r.label ?? ''}`.replace(/_/g, ' ')) !== 'company');
  const otherRole = spare.length === 1 ? spare[0] : undefined;
  const out: FieldDef[] = [];
  for (const f of found) {
    const signs = f.type === 'signature' || f.type === 'initials' || f.type === 'date_signed';
    let r = f.who ? forWho(f.who) ?? (f.who === 'other' ? otherRole : undefined) : undefined;
    // A party nobody on this contract signs for (the seller's boxes on a buyer-only send) is left off,
    // never handed to whoever is listed first.
    if (!r && f.who && signs && named) continue;
    if (!r) r = f.variable_key ? preparer : signs ? signers[0] ?? roles[0] : preparer;
    if (signs && r.recipient_type === 'filler') r = signers[0] ?? r;
    let variable = f.variable_key ?? null;
    if (f.printedName) {
      // The person the block is about decides the name, even when their boxes went to someone else (no Seller 2 role).
      const p = f.who ? partyOf(f.who, side) : ((r.party ?? 'other') as Party);
      variable = SIGNER_NAME[p] ?? null;
    }
    out.push({
      role: r.role, type: f.type, page: f.page, x: f.x, y: f.y, w: f.w, h: f.h,
      required: signs ? f.type !== 'date_signed' : !variable && f.required,
      read_only: !!variable || f.type === 'date_signed',
      label: f.label ?? null, variable_key: variable,
    });
  }
  return out;
}
