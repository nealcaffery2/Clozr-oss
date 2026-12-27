// "Also shopped by" lines. Run: npx tsx tools/shopped-by.test.ts
import assert from 'node:assert/strict';
import { shopLine, type ShopRow } from '../lib/shopped-by';

const base: ShopRow = {
  deal_id: 7105, seller_id: null, submitted_at: '2026-11-18T20:10:21Z', asking_price: 170000, offer_amount: null,
  stage: 'Prospect', lead_stage: null, archived_at: null, archived_reason: null, lead_source: 'Maplegrove Estates LLC',
  vendor_id: 130785, company: 'Maplegrove Estates LLC', contact: 'Owen Maplegrove',
};

assert.deepEqual(shopLine(base), { who: 'Maplegrove Estates LLC', detail: 'asks $170,000 · Nov 18, 2026', status: 'Prospect' });
assert.equal(shopLine({ ...base, lead_stage: 'Underwriting Complete', offer_amount: 110000 }).status, 'Underwriting Complete · we offered $110,000');
assert.equal(shopLine({ ...base, archived_at: '2026-11-19T00:00:00Z', archived_reason: 'Same house as deal 7034 (Harborview Homes)' }).status, 'Archived: Same house as deal 7034 (Harborview Homes)');
assert.equal(shopLine({ ...base, company: null, contact: null, lead_source: null, asking_price: null }).who, 'Deal 7105');
assert.equal(shopLine({ ...base, asking_price: null }).detail, 'Nov 18, 2026');
console.log('shopped-by: ok');
