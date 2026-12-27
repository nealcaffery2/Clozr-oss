// Lot size: what Quick Add and Property details accept, and how the record shows it.
// Run: npx tsx tools/lot-size.test.ts
import assert from 'node:assert/strict';
import { lotSqftOf, propertyFactPatch } from '../lib/crm-write';
import { lotLabel } from '../lib/crm';

assert.equal(lotSqftOf('8,712'), 8712);
assert.equal(lotSqftOf('8712 sqft'), 8712);
assert.equal(lotSqftOf('0.2 ac'), 8712);
assert.equal(lotSqftOf('1 acre'), 43560);
assert.equal(lotSqftOf('0.25'), 10890); // a bare number under 100 is acres
assert.equal(lotSqftOf(''), null);
assert.equal(lotSqftOf('big'), null);
assert.equal(lotLabel(8712), '8,712 sqft · 0.20 ac');
assert.equal(lotLabel(null), '—');
assert.equal(lotLabel(0), '—');

const ok = propertyFactPatch('property.lot', '0.5 ac');
assert.ok(ok.ok && ok.patch.lot_sqft === 21780 && ok.intakeKey === 'lot_sqft');
const bad = propertyFactPatch('property.lot', 'huge');
assert.ok(!bad.ok);
const cleared = propertyFactPatch('property.lot', '');
assert.ok(cleared.ok && cleared.patch.lot_sqft === null);
console.log('lot-size ok');
