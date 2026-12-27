// Demo documents for /demo: no workspace, so Signr shows a believable desk.
// Every name, address and figure here is made up.
import type { ContractRow } from '@/lib/contracts';
import type { Signer } from './model';

const H = 36e5;
const at = (now: number, hoursAgo: number) => new Date(now - hoursAgo * H).toISOString();

type Seed = { id: number; kind: string; name: string; party: string; status: string; created: number; sent?: number; viewed?: number; done?: number;
  /** Hours from now the signing link expires; default 14 days after sending. */
  expires?: number;
  signers: [label: string, name: string, status: 'pending' | 'viewed' | 'signed' | 'declined', viewedH?: number, signedH?: number, bounce?: boolean][] };

const SEEDS: Seed[] = [
  { id: 9101, kind: 'psa', name: 'Purchase agreement · 4127 Rigsby Ave', party: 'Maria Delgado · 4127 Rigsby Ave', status: 'viewed', created: 54, expires: 40, sent: 52, viewed: 40,
    signers: [['Seller', 'Maria Delgado', 'viewed', 40], ['Buyer (Acme Homes)', 'Sam Carter', 'signed', 52, 52]] },
  { id: 9102, kind: 'amendment', name: 'Amendment · price to $142,500 · 918 W Mistletoe Ave', party: 'Robert Garza · 918 W Mistletoe Ave', status: 'viewed', created: 30, sent: 28, viewed: 20,
    signers: [['Seller', 'Robert Garza', 'signed', 20, 6], ['Buyer (Acme Homes)', 'Sam Carter', 'pending']] },
  { id: 9103, kind: 'termination', name: 'Termination · option period · 2210 Fredericksburg Rd', party: 'Linda Ortiz · 2210 Fredericksburg Rd', status: 'sent', created: 150, sent: 146,
    signers: [['Seller', 'Linda Ortiz', 'pending'], ['Buyer (Acme Homes)', 'Sam Carter', 'signed', 146, 146]] },
  { id: 9104, kind: 'assignment', name: 'Assignment · 335 Eaton St', party: 'Hill Country Homes · 335 Eaton St', status: 'completed', created: 60, sent: 58, viewed: 50, done: 22,
    signers: [['Assignee', 'Dana Whitfield', 'signed', 50, 30], ['Assignor (Acme Homes)', 'Sam Carter', 'signed', 24, 22]] },
  { id: 9105, kind: 'psa', name: 'Purchase agreement · 7406 Cuero Way', party: 'James Whitfield · 7406 Cuero Way', status: 'viewed', created: 12, expires: 60, sent: 10, viewed: 9,
    signers: [['Seller', 'James Whitfield', 'viewed', 9], ['Seller 2', 'Ana Whitfield', 'pending'], ['Buyer (Acme Homes)', 'Sam Carter', 'signed', 10, 10]] },
  { id: 9106, kind: 'amendment', name: 'Amendment · close date to Dec 12 · 1502 Hackberry St', party: 'Teresa Molina · 1502 Hackberry St', status: 'sent', created: 75, sent: 72,
    signers: [['Seller', 'Teresa Molina', 'pending', undefined, undefined, true], ['Buyer (Acme Homes)', 'Sam Carter', 'signed', 72, 72]] },
  { id: 9107, kind: 'psa', name: 'Purchase agreement · 611 Pleasanton Rd', party: 'Gilbert Ortega · 611 Pleasanton Rd', status: 'draft', created: 3,
    signers: [['Seller', 'Gilbert Ortega', 'pending'], ['Buyer (Acme Homes)', '', 'pending']] },
  { id: 9108, kind: 'offer', name: 'Cash offer · 2908 Culebra Rd', party: 'Patricia Long · 2908 Culebra Rd', status: 'draft', created: 1,
    signers: [['Seller', 'Patricia Long', 'pending']] },
  { id: 9109, kind: 'assignment', name: 'Assignment · 1418 Nogalitos St', party: 'Alamo Flip Co · 1418 Nogalitos St', status: 'awaiting_approval', created: 5,
    signers: [['Assignee', 'Marcus Lee', 'pending'], ['Assignor (Acme Homes)', 'Sam Carter', 'pending']] },
  { id: 9110, kind: 'psa', name: 'Purchase agreement · 5023 Callaghan Rd', party: 'Eduardo Salinas · 5023 Callaghan Rd', status: 'completed', created: 260, sent: 258, viewed: 250, done: 200,
    signers: [['Seller', 'Eduardo Salinas', 'signed', 250, 205], ['Buyer (Acme Homes)', 'Sam Carter', 'signed', 258, 200]] },
  { id: 9111, kind: 'termination', name: 'Termination · 87 Burleson St', party: 'Kevin Pham · 87 Burleson St', status: 'voided', created: 300, sent: 298,
    signers: [['Seller', 'Kevin Pham', 'pending'], ['Buyer (Acme Homes)', 'Sam Carter', 'signed', 298, 298]] },
  { id: 9112, kind: 'disclosure', name: 'Seller disclosure · 4127 Rigsby Ave', party: 'Maria Delgado · 4127 Rigsby Ave', status: 'completed', created: 100, sent: 98, viewed: 90, done: 88,
    signers: [['Seller', 'Maria Delgado', 'signed', 90, 88]] },
];

export type DemoDoc = { row: ContractRow; party: string };

export function demoDesk(now: number): { docs: DemoDoc[]; signers: Signer[] } {
  const signers: Signer[] = [];
  const docs = SEEDS.map((s) => {
    s.signers.forEach(([label, name, status, v, g, bounce], i) => signers.push({
      contract_id: s.id, role: `r${i}`, label, name: name || null, email: name ? `${name.split(' ')[0].toLowerCase()}@example.com` : null, status,
      viewed_at: v != null ? at(now, v) : null, signed_at: g != null ? at(now, g) : null, view_seconds: v != null ? 120 + i * 90 : null,
      recipient_type: 'signer', last_delivery_status: bounce ? 'bounced' : 'delivered',
    }));
    const row = {
      id: s.id, workspace_id: 0, deal_id: null, seller_id: null, buyer_id: null, kind: s.kind, template_id: null, template_name: null, pandadoc_id: null,
      name: s.name, status: s.status, recipients: [], tokens: [], sent_at: s.sent != null ? at(now, s.sent) : null, viewed_at: s.viewed != null ? at(now, s.viewed) : null,
      completed_at: s.done != null ? at(now, s.done) : null, last_event: null, created_by: null, created_at: at(now, s.created), updated_at: at(now, s.sent ?? s.created),
      provider: 'clozr', template_key: null, body_md: null, pdf_path: null, sha256: null, offer_id: null, expires_at: s.expires != null ? at(now, -s.expires) : s.sent != null ? at(now, s.sent - 14 * 24) : null, message: null,
    } as ContractRow;
    return { row, party: s.party };
  });
  return { docs, signers };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
type Line = { label: string; name: string | null; signed_at: string | null };

/** The body each kind of document says, filled with this deal's names; `v` holds the terms typed in the composer. */
export function demoBody(kind: string, name: string, party: string, lines: Line[] = [], v: { price?: string; close?: string } = {}) {
  const [who, addr = 'the property'] = party.split(' · ').map(esc);
  const change = esc(name.split(' · ').slice(1, -1).join(' · '));
  const price = v.price !== undefined ? `<mark>${esc(v.price) || '__________'}</mark>` : '<b>$138,000</b>';
  const close = v.close !== undefined ? `<mark>${esc(v.close) || '__________'}</mark>` : '<b>December 19, 2026</b>';
  const parties = `This agreement is between <b>${who}</b> ("Seller") and <b>Acme Homes LLC</b> and/or assigns ("Buyer") for the property at <b>${addr}</b>, San Antonio, Texas.`;
  const body: Record<string, string> = {
    amendment: `<h1>Amendment to purchase agreement</h1><p>${parties}</p><h2>1. Change</h2><p>The parties change the purchase agreement as follows: <b>${change || 'see below'}</b>.</p><h2>2. Everything else</h2><p>All other terms of the purchase agreement stay as signed.</p>`,
    termination: `<h1>Termination of contract</h1><p>${parties}</p><h2>1. Termination</h2><p>Buyer ends the contract ${change ? `under the <b>${change}</b>` : 'by mutual agreement'}.</p><h2>2. Earnest money</h2><p>Lone Star Title releases the earnest money to Buyer within 5 business days.</p>`,
    assignment: `<h1>Assignment of contract</h1><p>Acme Homes LLC ("Assignor") assigns its rights to buy <b>${addr}</b> to <b>${who}</b> ("Assignee").</p><h2>1. Assignment fee</h2><p>Assignee pays an assignment fee of <b>$12,500</b> at closing.</p><h2>2. Closing</h2><p>Assignee closes on or before ${close} at Lone Star Title.</p>`,
    disclosure: `<h1>Seller disclosure</h1><p><b>${who}</b> discloses what they know about <b>${addr}</b>: roof replaced 2019, no known foundation repairs, no flooding.</p>`,
    offer: `<h1>Cash offer</h1><p>Acme Homes LLC offers to buy <b>${addr}</b> from <b>${who}</b> for ${price} cash, as is, closing on or before ${close}.</p>`,
  };
  const main = body[kind] ?? `<h1>Purchase and sale agreement</h1><p>${parties}</p><h2>1. Purchase price</h2><p>Buyer pays ${price} in cash at closing. Earnest money of <b>$1,000</b> goes to Lone Star Title within 3 business days.</p><h2>2. Closing</h2><p>Closing takes place on or before ${close} at Lone Star Title, San Antonio.</p><h2>3. Condition</h2><p>The property is sold as is. Buyer has a 10 day option period to inspect.</p>`;
  const sigs = (lines.length ? lines : [{ label: 'Seller', name: null, signed_at: null }, { label: 'Buyer', name: null, signed_at: null }]).map((l) =>
    `<div class="sg-sigline"><span class="sg-ink">${l.signed_at && l.name ? esc(l.name) : ''}</span><small>${esc(l.label)}${l.signed_at ? ` · signed ${new Date(l.signed_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}</small></div>`).join('');
  return `${main}<h2>Signatures</h2>${sigs}`;
}
