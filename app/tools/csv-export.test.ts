import assert from 'node:assert/strict';
import { csvOf, exportCols } from '../lib/csv-export';

type Row = Record<string, unknown>;
const FIELDS = [
  { key: 'name', label: 'Name' }, { key: 'property', label: 'Property' }, { key: 'city', label: 'City' },
  { key: 'tags', label: 'Tags' }, { key: 'offer', label: 'Offer' },
];
const expand = { property: [['Address', (r: Row) => r.addr], ['City', (r: Row) => r.city]] as [string, (r: Row) => unknown][] };
const rows: Row[] = [
  { name: 'Ann "AJ" Lee', addr: '12 Oak St, Unit 4', city: 'San Antonio', tags: ['probate', 'vacant'], offer: '—' },
  { name: 'Bo', addr: '9 Elm', city: 'Austin', tags: [], offer: '$90,000' },
];
const valueOf = (r: Row, k: string) => r[k];

// Every field: all five, Property split, City kept once.
const all = csvOf(exportCols(FIELDS, valueOf, expand), rows).split('\n');
assert.equal(all[0], 'Name,Address,City,Tags,Offer');
assert.equal(all[1], '"Ann ""AJ"" Lee","12 Oak St, Unit 4",San Antonio,probate; vacant,', 'quotes, commas, lists, and a dash is blank');
assert.equal(all[2], 'Bo,9 Elm,Austin,,"$90,000"');

// Columns on screen: only those, in the order shown.
const picked = csvOf(exportCols([FIELDS[4], FIELDS[0]], valueOf, expand), rows).split('\n');
assert.deepEqual(picked, ['Offer,Name', ',"Ann ""AJ"" Lee"', '"$90,000",Bo']);

console.log('csv-export ok');
