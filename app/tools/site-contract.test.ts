// npx tsx tools/site-contract.test.ts
import assert from 'node:assert/strict';
import { acceptTags, acceptTokens, fullAddress, longDate, mayCreate, money, readAccept, sameTerms } from '../supabase/functions/_shared/site-contract.ts';

const now = new Date('2026-11-10T15:00:00Z');
const good = {
  external_id: 'offer_WWotZZvwPsNt',
  seller: { name: 'Val Voice', email: 'Val@Example.com', phone: '(704) 555-0199' },
  property: { line1: '55 Records Rd', city: 'Concord', state: 'nc', zip: '28025' },
  price: 140000.4, close_date: '2026-12-01',
};

const a = readAccept(good, now);
assert.ok(!('error' in a));
if (!('error' in a)) {
  assert.equal(a.email, 'val@example.com');
  assert.equal(a.phone, '7045550199');
  assert.equal(a.state, 'NC');
  assert.equal(a.price, 140000);
  assert.equal(fullAddress(a), '55 Records Rd, Concord, NC 28025');
  const t = Object.fromEntries(acceptTokens(a, now).map((x) => [x.name, x.value]));
  assert.equal(t['deal.purchase_price'], '$140,000');
  assert.equal(t['deal.close_date'], 'December 1, 2026');
  assert.equal(t['deal.contract_date'], 'November 10, 2026');
  assert.equal(t['seller.name'], 'Val Voice');
  assert.equal(t['property.address'], '55 Records Rd, Concord, NC 28025');
  const tags = acceptTags(a);
  assert.ok(tags.includes('offer:offer_WWotZZvwPsNt'));
  assert.ok(sameTerms(tags, a));
  assert.ok(!sameTerms(tags, { ...a, price: 141000 }));
  assert.ok(!sameTerms(tags, { ...a, closeDate: '2026-12-02' }));
  assert.ok(!sameTerms(null, a));
  // Extra terms print in Other Agreements, and changing them is a new agreement.
  const withTerms = readAccept({ ...good, other_agreements: ' Seller pays a $500 fee. ' }, now);
  assert.ok(!('error' in withTerms));
  if (!('error' in withTerms)) {
    assert.equal(acceptTokens(withTerms, now).find((x) => x.name === 'deal.special_terms')?.value, 'Seller pays a $500 fee.');
    assert.ok(sameTerms(acceptTags(withTerms), withTerms));
    assert.ok(!sameTerms(acceptTags(withTerms), a));
    assert.ok(!sameTerms(tags, withTerms));
  }
  assert.ok(!acceptTokens(a, now).some((x) => x.name === 'deal.special_terms'));
  assert.ok(sameTerms(tags.filter((x) => !x.startsWith('terms:')), a), 'agreements made before the terms tag still match');
}

const bad = (patch: Record<string, unknown>) => readAccept({ ...good, ...patch }, now);
assert.ok('error' in bad({ external_id: 'x' }));
assert.ok('error' in bad({ seller: { name: 'V', email: 'v@example.com' } }));
assert.ok('error' in bad({ seller: { name: 'Val Voice' } }), 'needs an email or a phone');
assert.ok('error' in bad({ seller: { name: 'Val Voice', email: 'nope' } }));
assert.ok(!('error' in bad({ seller: { name: 'Val Voice', phone: '7045550199' } })), 'a phone alone is enough');
assert.ok('error' in bad({ property: { line1: '', state: 'NC' } }));
assert.ok('error' in bad({ price: 0 }));
assert.ok('error' in bad({ price: 'abc' }));
assert.ok('error' in bad({ close_date: '12/01/2026' }));
assert.ok('error' in bad({ close_date: '2026-11-10' }), 'today is too soon');
assert.ok('error' in bad({ close_date: '2027-06-01' }), 'too far out');
assert.ok(!('error' in bad({ close_date: '2026-11-17' })), 'a week out is fine');

assert.equal(money(149000), '$149,000');
assert.equal(longDate('2027-01-05'), 'January 5, 2027');

assert.ok(mayCreate({ name: 'zapier', settings: null }));
assert.ok(!mayCreate({ name: 'zapier', settings: { site_contracts: false } }));
assert.ok(!mayCreate({ name: 'deal_machine', settings: {} }));
assert.ok(mayCreate({ name: 'deal_machine', settings: { site_contracts: true } }));
assert.ok(!mayCreate({ name: 'dashboard', settings: {} }));

console.log('site-contract: ok');
