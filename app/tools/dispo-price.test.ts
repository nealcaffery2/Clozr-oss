// Blast price floor. Run: npx tsx tools/dispo-price.test.ts
import assert from 'node:assert/strict';
import {
  DISPO_MIN_SPREAD, blastPrice, blastPriceBlock, copiesBlock, dispoSendBlock, dollarAtOrBelowContract, usesSpreadFallback,
} from '../lib/dispo-price';

assert.equal(DISPO_MIN_SPREAD, 20_000);

const CONTRACT = 225_000;

// Marketed price is the blast price, even before the floor check.
assert.equal(blastPrice(250_000, CONTRACT), 250_000);
assert.equal(blastPriceBlock(250_000, CONTRACT).ok, true);

// Empty marketed price is the contract plus $20,000. Never the contract alone.
assert.equal(blastPrice(null, CONTRACT), CONTRACT + 20_000);
assert.equal(blastPrice(0, CONTRACT), CONTRACT + 20_000);
assert.equal(blastPrice(undefined, CONTRACT), 245_000);
assert.equal(usesSpreadFallback(null, CONTRACT), true);
assert.equal(usesSpreadFallback(250_000, CONTRACT), false);
const empty = blastPriceBlock(null, CONTRACT);
assert.equal(empty.ok, true);
if (empty.ok) assert.equal(empty.price, 245_000);

// A fee that would have landed under the floor is not a fallback. The helper
// never adds a fee; the old contract-plus-fee path is gone.
assert.equal(blastPrice(null, CONTRACT), 245_000);

// No contract: blocked. There is no price to send.
assert.equal(blastPrice(null, null), null);
assert.equal(blastPrice(0, 0), null);
const missing = blastPriceBlock(null, null);
assert.equal(missing.ok, false);
if (!missing.ok) assert.match(missing.reason, /Contract price is missing/);
assert.match(dispoSendBlock({ marketedPrice: 250_000, contract: null, body: 'Asking $250,000' }) ?? '', /Contract price is missing/);

// Marketed price under the contract plus $20,000: blocked. The number itself
// is still the blast price, so the screen can show it.
assert.equal(blastPrice(230_000, CONTRACT), 230_000);
const short = blastPriceBlock(230_000, CONTRACT);
assert.equal(short.ok, false);
if (!short.ok) assert.match(short.reason, /\$230,000/);
assert.equal(blastPriceBlock(CONTRACT, CONTRACT).ok, false);
assert.equal(blastPriceBlock(244_999, CONTRACT).ok, false);
assert.equal(blastPriceBlock(245_000, CONTRACT).ok, true);

// A dollar figure at or below the contract blocks. EMD and rehab under half do not.
assert.equal(dollarAtOrBelowContract(CONTRACT, 'Earnest money $1,000. Rehab about $40,000.'), null);
assert.equal(dollarAtOrBelowContract(CONTRACT, 'Asking $225,000'), 225_000);
assert.equal(dollarAtOrBelowContract(CONTRACT, 'Asking $225k'), 225_000);
assert.equal(dollarAtOrBelowContract(CONTRACT, 'Asking $225K'), 225_000);
assert.equal(dollarAtOrBelowContract(CONTRACT, 'the number is 225,000 even without a sign'), 225_000);
assert.equal(dollarAtOrBelowContract(CONTRACT, '<p>Cash <strong>$225,000</strong> today</p>'), 225_000);
assert.equal(dollarAtOrBelowContract(CONTRACT, 'ARV $400,000 and the ask is $250,000'), null);
// Half the contract is not "under half", so it counts.
assert.equal(dollarAtOrBelowContract(CONTRACT, 'A $112,500 line'), 112_500);
assert.equal(dollarAtOrBelowContract(CONTRACT, 'Built in 1955, 1,420 sqft, 3 beds'), null);

const okCopy = dispoSendBlock({ marketedPrice: null, contract: CONTRACT, subject: 'New deal · $245,000', body: 'Asking $245,000. EMD $5,000.', bodyHtml: '<p>$245,000</p>' });
assert.equal(okCopy, null);

const leak = dispoSendBlock({ marketedPrice: 250_000, contract: CONTRACT, body: 'We are in at $225,000.' });
assert.match(leak ?? '', /\$225,000/);

const many = copiesBlock(250_000, CONTRACT, [
  { body: 'Intro with no number' },
  { subject: 'Deal', body: 'Price $250,000' },
  { bodyHtml: '<p>or $220,000 if you close this week</p>' },
]);
assert.match(many ?? '', /\$220,000/);
assert.equal(copiesBlock(null, null, []), copiesBlock(null, null, [{ body: 'hi' }]));

console.log('dispo-price: all assertions passed');
