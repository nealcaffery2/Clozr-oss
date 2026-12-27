// Census geocode helpers for wholesaler deeds (supabase/functions/_shared/census-geocode.ts).
// Run: npx tsx tools/census-geocode.test.ts

import assert from 'node:assert/strict';
import { parseCensus, streetLine } from '../supabase/functions/_shared/census-geocode';

const row = (property_address: string | null, city: string | null) => ({ id: 1, property_address, city, state: 'TX', zip: '78212' });
assert.equal(streetLine(row('800', 'W Sample Pl San Antonio')), '800 W Sample Pl San Antonio');
assert.equal(streetLine(row('5403 BONNELL AVE', 'Fort Worth')), '5403 BONNELL AVE Fort Worth');
assert.equal(streetLine(row('LT 16 BLK 121 PB 14', null)), null);
assert.equal(streetLine(row(null, null)), null);
assert.equal(streetLine(row('12 "Oak", St', null)), '12 Oak St');

const csv = [
  '"1","800 W Sample Pl San Antonio, , TX, 78212","Match","Non_Exact","800 W SAMPLE PL, SAN ANTONIO, TX, 78212","-98.500000000001,29.400000000001","101523634","L"',
  '"5","5717 Example Pkwy San Antonio, , TX, ","No_Match"',
  '',
].join('\n');
const got = parseCensus(csv);
assert.equal(got.size, 1);
assert.deepEqual(got.get(1), { lat: 29.400000000001, lng: -98.500000000001, city: 'San Antonio', zip: '78212' });

console.log('census-geocode ok');
