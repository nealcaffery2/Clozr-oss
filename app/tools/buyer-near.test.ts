// Buyers › Near (lib/buyer-near). Run: npx tsx tools/buyer-near.test.ts
import assert from 'node:assert/strict';
import { PIPELINE_NEAR, milesBetween, nearCenter, nearCenters, nearestMiles } from '../lib/buyer-near';
import type { CentroidIndex } from '../lib/geo-centroids';
import { resolveMarket } from '../lib/market-geo';

const idx: CentroidIndex = {
  places: new Map([
    ['TX|houston', { lat: 29.76, lng: -95.37 }],
    ['TX|san antonio', { lat: 29.42, lng: -98.49 }],
    ['TX|~grimes', { lat: 30.54, lng: -95.98 }],
    ['TX|', { lat: 31.0, lng: -99.0 }],
  ]),
  zips: new Map([['77363', { lat: 30.30, lng: -95.85 }]]),
};
const gaz = { city: new Map<string, string>() };
const pl = (t: string) => resolveMarket(t, gaz);

// Houston to San Antonio is about 190 miles.
const hs = milesBetween({ lat: 29.76, lng: -95.37 }, { lat: 29.42, lng: -98.49 });
assert.ok(hs > 180 && hs < 200, `houston-sa ${hs}`);

const deals = [
  { id: 'd1', label: '15802 Sample Oak Dr · Plantersville, TX · 77363', lat: 30.31, lng: -95.86, zip: '77363' },
  { id: 'd2', label: '1 Main St · 77363', lat: null, lng: null, zip: '77363' },
];
assert.deepEqual(nearCenter(deals[0].label, deals, idx), { lat: 30.31, lng: -95.86, label: deals[0].label });
assert.equal(nearCenter(deals[1].label, deals, idx)?.lat, 30.30, 'deal without a point uses its ZIP');
assert.equal(nearCenter('77363', deals, idx)?.lng, -95.85, 'typed ZIP');
assert.equal(nearCenter('Houston, TX', deals, idx)?.lat, 29.76, 'typed city');
assert.equal(nearCenter('TX', deals, idx), null, 'a whole state is not a centre');
assert.equal(nearCenter('  ', deals, idx), null);

const center = { lat: 30.31, lng: -95.86 };
const houston = nearestMiles([pl('Houston, TX')], center, idx)!;
assert.ok(houston > 35 && houston < 50, `plantersville-houston ${houston}`);
assert.ok(nearestMiles([pl('San Antonio, TX'), pl('Houston, TX')], center, idx)! < 50, 'nearest market wins');
assert.equal(nearestMiles([pl('TX')], center, idx), null, 'statewide-only does not count');

// Our pipeline: every deal under contract through escrow, nothing else.
const book = [
  { id: 'p1', label: 'A', lat: 30.31, lng: -95.86, zip: null, stage: 'Under Contract Seller' },
  { id: 'p2', label: 'B', lat: 29.42, lng: -98.49, zip: null, stage: 'Ready To Market' },
  { id: 'p3', label: 'C', lat: 32.78, lng: -96.80, zip: null, stage: 'New Lead' },
];
const cs = nearCenters(PIPELINE_NEAR, book, idx);
assert.deepEqual(cs.map((c) => c.label), ['A', 'B']);
assert.ok(nearestMiles([pl('San Antonio, TX')], cs, idx)! < 1, 'near the San Antonio pipeline deal');
assert.equal(nearCenters('', book, idx).length, 0);

console.log('buyer-near ok');
