// Underwrite decline notices: reason, the off switch, one email per submitter,
// portal deals, and no-reply addresses.
// Run: npx tsx tools/underwrite-decline.test.ts
import assert from 'node:assert/strict';
import { slopFindings } from '../supabase/functions/_shared/no-ai-slop';
import {
  BUY_BOX_LINE, DEFAULT_DECLINE_BODY, DEFAULT_DECLINE_SUBJECT, dealForSellerDecline, declineQuickReasons, highK, declineReasonOk, deliveryMode, emailBlock, isPortalDeal, isPortalLabel,
  parseDeclineSettings, planDeclineNotice, rankSubmitters, renderDeclineEmail, type DeclineSettings, type Submitter,
} from '../lib/underwrite-decline';

let passed = 0;
const test = (name: string, fn: () => void) => {
  try { fn(); passed++; } catch (e) { console.error('FAIL', name); throw e; }
};

const onDraft = (): DeclineSettings => parseDeclineSettings({ enabled: true, mode: 'draft' });
const wholesaler: Submitter = { email: 'pat@goldline.example', name: 'Pat Ruiz', company: 'Goldline', via: 'wholesaler' };

const base = (over: Partial<Parameters<typeof planDeclineNotice>[0]> = {}) => planDeclineNotice({
  settings: onDraft(),
  reason: 'The price is too far from what we can pay.',
  note: '',
  address: '1842 Maple Ave, Austin, TX',
  portal: false,
  submitters: [wholesaler],
  prior: [],
  ...over,
});

test('a blank reason is not a reason', () => {
  assert.equal(declineReasonOk(''), false);
  assert.equal(declineReasonOk('   '), false);
  assert.equal(declineReasonOk('Price'), true);
});

test('reason required: nothing is drafted or sent', () => {
  for (const reason of ['', '  ', '\n']) {
    const plan = base({ reason });
    assert.equal(plan.action, 'none');
    assert.equal(plan.code, 'no_reason');
  }
});

test('flag off sends nothing', () => {
  const off = parseDeclineSettings({});
  assert.equal(off.enabled, false);
  assert.equal(deliveryMode(off), 'off');
  const plan = base({ settings: off });
  assert.equal(plan.action, 'none');
  assert.equal(plan.code, 'off');
  assert.equal('email' in plan, false);
});

test('turning the flag on drafts, and auto-send stays a draft until it is approved', () => {
  assert.equal(deliveryMode(onDraft()), 'draft');
  const unapproved = parseDeclineSettings({ enabled: true, mode: 'send', send_approved: false });
  assert.equal(deliveryMode(unapproved), 'draft');
  const approved = parseDeclineSettings({ enabled: true, mode: 'send', send_approved: true });
  assert.equal(deliveryMode(approved), 'send');
  assert.equal(base().action, 'draft');
  assert.equal(base({ settings: unapproved }).action, 'draft');
  assert.equal(base({ settings: approved }).action, 'send');
});

test('dedupe: one notice per deal per submitter', () => {
  const sent = base({ prior: [{ email: 'Pat@Goldline.example', status: 'sent' }] });
  assert.equal(sent.action, 'skip');
  assert.equal(sent.code, 'duplicate');
  const drafted = base({ prior: [{ email: 'pat@goldline.example', status: 'draft' }] });
  assert.equal(drafted.action, 'skip');
  assert.equal(drafted.code, 'duplicate');
  const cancelled = base({ prior: [{ email: 'pat@goldline.example', status: 'cancelled' }] });
  assert.equal(cancelled.action, 'draft');
  const other = base({ prior: [{ email: 'sam@other.example', status: 'sent' }] });
  assert.equal(other.action, 'draft');
  if (other.action === 'draft') assert.equal(other.email, 'pat@goldline.example');
});

test('portal deals are skipped', () => {
  for (const label of ['Orchard', 'Offerpad', 'Place', 'Express', 'Express Offers', 'Easy Street', 'Easy Street Offers']) {
    assert.equal(isPortalLabel(label), true, label);
    const plan = base({ portal: isPortalDeal({ leadSource: label }) });
    assert.equal(plan.action, 'skip', label);
    assert.equal(plan.code, 'portal', label);
  }
  assert.equal(isPortalDeal({ source: 'portal' }), true);
  assert.equal(isPortalDeal({ tags: ['Portal', 'Offerpad'] }), true);
  assert.equal(isPortalDeal({ company: 'Place Institutional' }), true);
  assert.equal(isPortalDeal({ leadSource: 'Goldline Investments' }), false);
  assert.equal(isPortalLabel('Marketplace'), false);
  assert.equal(isPortalLabel('My Place Homes'), false);
  const domain = base({
    submitters: [{ email: 'deals@offerpad.com', name: 'Offerpad', company: 'Offerpad', via: 'wholesaler' }],
  });
  assert.equal(domain.action, 'skip');
  assert.equal(domain.code, 'portal');
});

test('a submission on the partner contact itself is a portal deal', () => {
  for (const name of ['Orchard', 'Orchard Offers', 'Place', 'Offerpad']) assert.equal(isPortalDeal({ sellerName: name }), true, name);
  assert.equal(isPortalDeal({ sellerName: 'Ana Place' }), false);
  assert.equal(isPortalDeal({ sellerName: 'Paula Orchard' }), false);
});

test('iFinder has no portal: it gets the decline email', () => {
  for (const label of ['iFinder', 'ifinder', 'iFinder Offers']) assert.equal(isPortalLabel(label), false, label);
  assert.equal(isPortalDeal({ leadSource: 'iFinder', source: 'portal', tags: ['Portal', 'iFinder'], company: 'iFinder', sellerName: 'iFinder' }), false);
  const plan = base({
    portal: isPortalDeal({ leadSource: 'iFinder', tags: ['Portal', 'iFinder'] }),
    submitters: [{ email: 'deals@ifinder.example', name: 'iFinder', company: 'iFinder', via: 'wholesaler' }],
  });
  assert.equal(plan.action, 'draft');
  if (plan.action === 'draft') assert.equal(plan.email, 'deals@ifinder.example');
});

test('no-reply and generic inboxes are skipped', () => {
  for (const email of ['noreply@goldline.example', 'no-reply@goldline.example', 'donotreply@goldline.example', 'No.Reply@goldline.example', 'info@goldline.example', 'notifications@goldline.example']) {
    assert.equal(emailBlock(email), 'no_reply', email);
    const plan = base({ submitters: [{ ...wholesaler, email }] });
    assert.equal(plan.action, 'skip', email);
    assert.equal(plan.code, 'no_reply', email);
  }
  assert.equal(emailBlock('pat+deals@goldline.example'), null);
  const fallback = base({
    submitters: [
      { email: 'noreply@goldline.example', name: 'Desk', company: 'Goldline', via: 'wholesaler' },
      wholesaler,
    ],
  });
  assert.equal(fallback.action, 'draft');
  if (fallback.action === 'draft') assert.equal(fallback.email, 'pat@goldline.example');
});

test('our own addresses are not the submitter', () => {
  const plan = base({ submitters: [{ ...wholesaler, email: 'sam@yourcompany.com' }] });
  assert.equal(plan.action, 'skip');
  assert.equal(plan.code, 'own_address');
});

test('submitter order is wholesaler, agent, vendor, source, seller', () => {
  const ranked = rankSubmitters({
    parties: [
      { role: 'seller', email: 'seller@x.example', name: 'Sam Seller', vendorId: 4 },
      { role: 'listing_agent', email: 'agent@x.example', name: 'Ada Agent' },
      { role: 'wholesaler', email: '', name: '', company: 'Goldline', vendorId: 9 },
    ],
    vendors: [{ id: 9, email: 'pat@goldline.example', name: 'Pat Ruiz', company: 'Goldline' }],
    seller: { email: 'homeowner@x.example', name: 'Home Owner' },
    sourceEmail: 'source@x.example',
  });
  assert.deepEqual(ranked.map((s) => s.via), ['wholesaler', 'agent', 'vendor', 'source', 'seller']);
  assert.equal(ranked[0]?.email, 'pat@goldline.example');
});

test('the default copy names the house, the reason, and an invite, with no machine tells', () => {
  const mail = renderDeclineEmail({
    subjectTemplate: DEFAULT_DECLINE_SUBJECT,
    bodyTemplate: DEFAULT_DECLINE_BODY,
    address: '1842 Maple Ave, Austin, TX',
    reason: 'The price is too far from what we can pay.',
    note: 'Happy to look again if the number moves.',
    name: 'Pat Ruiz',
    company: 'Goldline',
  });
  assert.equal(mail.subject, 'Passing on 1842 Maple Ave, Austin, TX');
  assert.match(mail.text, /^Hey Pat,/);
  assert.match(mail.text, /Sam at Acme Homes/);
  assert.match(mail.text, /1842 Maple Ave, Austin, TX/);
  assert.match(mail.text, /The price is too far from what we can pay/);
  assert.match(mail.text, /Happy to look again if the number moves/);
  assert.match(mail.text, /photos or a new price/);
  assert.match(mail.text, /another deal/);
  assert.match(mail.text, /Sam Carter\nAcme Homes$/);
  assert.equal(mail.text.includes('—'), false);
  assert.equal(mail.text.includes('--'), false);
  assert.deepEqual(slopFindings(mail.text), []);
  assert.deepEqual(slopFindings(DEFAULT_DECLINE_BODY.replace(/\{\{[^}]+\}\}/g, 'the house')), []);
  const bare = renderDeclineEmail({
    subjectTemplate: DEFAULT_DECLINE_SUBJECT,
    bodyTemplate: DEFAULT_DECLINE_BODY,
    address: '9 Elm St',
    reason: 'No photos of the house.',
    name: 'Goldline Investments LLC',
    company: 'Goldline Investments LLC',
  });
  assert.match(bare.text, /^Hey,/);
  assert.doesNotMatch(bare.text, /\n\n\n/);
});

test('a seller move picks the declined house, else the newest open one', () => {
  const rows = [
    { id: 1, archived_at: null, lead_stage: 'New Submission', submitted_at: '2026-01-01' },
    { id: 2, archived_at: null, lead_stage: 'Underwrite Declined', submitted_at: '2026-02-01' },
    { id: 3, archived_at: '2026-03-01', lead_stage: 'Underwrite Declined', submitted_at: '2026-03-01' },
  ];
  assert.equal(dealForSellerDecline(rows)?.id, 2);
  assert.equal(dealForSellerDecline([rows[0]!, { id: 4, archived_at: null, lead_stage: 'Underwriting', submitted_at: '2026-04-01' }])?.id, 4);
});

test('quick reasons: too far apart carries the underwrite high as 100k+', () => {
  assert.equal(highK(102_400), '102k+');
  assert.equal(highK(null), null);
  assert.equal(declineQuickReasons(100_000)[0]!.text, `We are too far apart on your asking price over 100k+. ${BUY_BOX_LINE}`);
  assert.equal(declineQuickReasons(null)[0]!.text, `We are too far apart on your asking price. ${BUY_BOX_LINE}`);
  for (const q of declineQuickReasons(null)) assert.ok(q.text.endsWith('yourcompany.com/dealsubmit.'), q.label);
  assert.deepEqual(declineQuickReasons(1).map((q) => q.label), ['Too far apart on price', 'Outside buybox - Location', 'No Comps', 'Bad Market', 'Under 25k', 'Out of Buybox - Too Small', 'Outside of Buybox - MLS', 'Outside of Buybox - Floodzone', 'Outside of Buybox - Property Type', 'Rehab too high']);
  for (const q of declineQuickReasons(250_000)) assert.deepEqual(slopFindings(q.text), [], q.label);
});

console.log(`underwrite-decline: ${passed} passed`);
