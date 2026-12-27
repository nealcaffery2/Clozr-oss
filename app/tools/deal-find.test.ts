// One deal's search text (lib/deal-find.ts) and the matcher every deal
// search runs (lib/command.ts matcherFor / rankRecords), on real Acme Homes
// deals as of 2026-11-09.
// Run with:  npx tsx tools/deal-find.test.ts
import assert from 'node:assert/strict';
import { dealFind } from '../lib/deal-find';
import { matcherFor, rankRecords, searchHay } from '../lib/command';
import { parseSearch, searchKey, searchRank } from '../lib/list-search';
import { partyFindByDeal } from '../lib/vendor-sellers';

const person = (name: string, addr: string, city: string, st: string, zip: string, phone = '') =>
  ({ name, phone, email: '', source: 'Podio', property: { addr, city, st, zip } });

const parties = partyFindByDeal([
  { deal_id: 5299, vendor_id: null, role: 'title', name: 'Carla Reed', company: 'Anchor Title & Escrow LLC', email: null, phone: '(404) 555-0101' },
  { deal_id: 5299, vendor_id: null, role: 'buyer', name: null, company: 'Next Residential LLC', email: null, phone: null },
  { deal_id: 5146, vendor_id: null, role: 'title', name: 'LLC Bluefin Investment Group', company: 'Rocket Mortgage', email: null, phone: null },
  { deal_id: 5517, vendor_id: null, role: 'buyers_agent', name: 'Reid Sutter', company: 'Coldwell Banker Caine', email: null, phone: null },
]);
assert.ok(parties.get(5299)!.includes('4045550101'), 'party phone digits');

const riley = { name: 'Riley Clark', company: 'New Western', phone: '803-555-0199', email: 'riley@example.com' };
const deals = [
  { id: '6199', p: person('Ridgeline Properties LLC', '11915 MESA VERDE ST', 'San Antonio', 'TX', '78233'), d: { addr: '11915 MESA VERDE ST', city: 'San Antonio', st: 'TX', zip: '78233', stage: 'Under Contract Seller', tracker: { no: 220, acqAgent: 'Jordan Lee' } } },
  { id: '5366', p: person('Monica', '3240 Sage Hill Road', 'Columbia', 'SC', '29204'), d: { addr: '3240 Sage Hill Road', city: 'Columbia', st: 'SC', zip: '29204', buyerId: 'b1', tracker: { no: 212, acqAgent: 'Alex Lee' } } },
  { id: '5299', p: person('the larkin co', '2291 Orchard Hill Ln SW', 'Atlanta', 'GA', '30311'), d: { addr: '2291 Orchard Hill Ln SW', city: 'Atlanta', st: 'GA', zip: '30311', partyFind: parties.get(5299), facts: { titleContact: 'Carla Reed', titleVendorId: 'v9' } } },
  { id: '5146', p: person('Theo Barlow', '489 Liberty Drive', 'Jonesboro', 'GA', '30238', '(770) 555-0142'), d: { addr: '489 Liberty Drive', city: 'Jonesboro', st: 'GA', zip: '30238', partyFind: parties.get(5146) } },
  { id: '5517', p: person('Ronald Moore', '486 Scott Rd', 'Honea Path', 'SC', '29654'), d: { addr: '486 Scott Rd', city: 'Honea Path', st: 'SC', zip: '29654', partyFind: parties.get(5517) }, tx: { lender: 'Kiavi', titleCo: 'Nora Flint' } },
  { id: '5170', p: person('Complete Homes Holdings LLC', '1317 E 3RD ST', 'Jacksonville', 'FL', '32206'), d: { addr: '1317 E 3RD ST', city: 'Jacksonville', st: 'FL', zip: '32206' } },
  { id: '5058', p: person('James p', '8523 N Willow St', 'Tampa', 'FL', '33604'), d: { addr: '8523 N Willow St', city: 'Tampa', st: 'FL', zip: '33604' } },
];
const rows = deals.map((x) => {
  const find = dealFind(x.p, x.d, { buyer: (id) => (id === 'b1' ? riley : undefined), tx: x.tx ?? null, vendorName: (id) => (id === 'v9' ? 'Anchor Title' : null) });
  return { id: x.id, addr: x.d.addr, find, hay: searchHay('', find).trim() };
});
const ids = (q: string) => rankRecords(rows, q, (r) => ({ name: r.addr, find: r.find, hay: r.hay })).map((r) => r.id);

// Street words either way, any order, case, a pasted full address.
assert.deepEqual(ids('11915 mesa verde street'), ['6199']);
assert.deepEqual(ids('3240 sage hill rd'), ['5366']);
assert.deepEqual(ids('sage hill 3240'), ['5366']);
assert.deepEqual(ids('489 liberty dr jonesboro ga 30238'), ['5146']);
assert.deepEqual(ids('2291 orchard hill lane southwest'), ['5299']);
assert.deepEqual(ids('1317 east 3rd street'), ['5170']);
assert.deepEqual(ids('1317 e third st'), ['5170']);
assert.deepEqual(ids('8523 north willow'), ['5058']);
assert.deepEqual(ids('486 Sample Road, Honea Path, SC 29654'), ['5517']);
// ZIP, tracker number, agents.
assert.deepEqual(ids('78233'), ['6199']);
assert.deepEqual(ids('property 212'), ['5366']);
assert.deepEqual(ids('alex'), ['5366']);
// Buyer, title, lender, buyer's agent, seller phone.
assert.deepEqual(ids('riley clark'), ['5366']);
assert.deepEqual(ids('new western'), ['5366']);
assert.deepEqual(ids('next residential'), ['5299']);
assert.deepEqual(ids('anchor'), ['5299']);
assert.deepEqual(ids('carla reed'), ['5299']);
assert.deepEqual(ids('rocket mortgage'), ['5146']);
assert.deepEqual(ids('kiavi'), ['5517']);
assert.deepEqual(ids('sutter'), ['5517']);
assert.deepEqual(ids('770-555-0142'), ['5146']);
assert.deepEqual(ids('404 555 0101'), ['5299']);
// An alias is a whole word only: "n" must not hit every N in a hay, "st" no "stone".
assert.deepEqual(ids('north scott'), []);
// "street" finds ST, not a word that merely contains "st".
assert.deepEqual(ids('ridgeline street'), ['6199'], 'ST is a whole word on that deal');

// Not strict: typos, a wrong ZIP or house number, an extra word still find it.
assert.deepEqual(ids('sage hil'), ['5366']);
assert.deepEqual(ids('willw'), ['5058']);
assert.deepEqual(ids('anchr'), ['5299']);
assert.deepEqual(ids('rockit mortgage'), ['5146']);
assert.deepEqual(ids('carla reeed'), ['5299']);
assert.deepEqual(ids('riley clarke'), ['5366']);
assert.deepEqual(ids('libery drive'), ['5146']);
assert.deepEqual(ids('3240 sage hill road columbia sc 29205'), ['5366'], 'wrong ZIP');
assert.equal(ids('406 scott rd')[0], '5517', 'wrong house number, the street still finds it');
assert.deepEqual(ids('xqzv'), []);
assert.deepEqual(ids('jordan lee mesa verde'), ['6199'], 'exact hits are not buried under near misses');
// A number is never "a typo away": 405 does not find 406.
assert.deepEqual(ids('11916'), []);

// Speed: 14k records, a query nothing matches (the near-miss pass runs on all of them).
const big = Array.from({ length: 14_000 }, (_, i) => {
  const find = `${100 + i} ${['Oak', 'Maple', 'Cedar', 'Pine'][i % 4]} Street San Antonio TX 782${i % 100} Seller ${i} (210) 555-${String(i).padStart(4, '0')} seller${i}@mail.com Jordan Lee`;
  return { name: `${100 + i} Oak St`, find, hay: searchHay('', find) };
});
rankRecords(big, 'zzqqxx wwvv', (r) => r);
const t0 = performance.now();
for (const q of ['zzqqxx wwvv', 'mapple stret', 'sellr 4321']) rankRecords(big, q, (r) => r);
const ms = (performance.now() - t0) / 3;
console.log(`14k records, near-miss pass ≈ ${ms.toFixed(1)}ms a query`);
assert.ok(ms < 150, 'fast enough to run per keystroke');

// matcherFor: blank matches all; the board's hit test.
assert.equal(matcherFor('sage hil rd')(rows[1].find), true, 'a typo passes the board filter');
assert.equal(matcherFor('')('anything'), true);
assert.equal(matcherFor('sage hill rd')(rows[1].find), true);
assert.equal(matcherFor('sage hill rd')(rows[0].find), false);

// The People/Buyers list search reads the same aliases.
const k = searchKey(['Monica'], ['3240 Sage Hill Road', 'Columbia SC 29204']);
assert.ok(searchRank(k, parseSearch('3240 sage hill rd')!) >= 0);
assert.ok(searchRank(k, parseSearch('sage hill street')!) < 0);

console.log('deal-find: ok');
