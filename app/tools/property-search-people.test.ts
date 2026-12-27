// Run: npx tsx tools/property-search-people.test.ts
// Property Search results into People: the import's own duplicate review
// (lib/import-dedupe classify) decides, and planPeople only ever creates what
// CLOZR has never seen.
import { classify, type Existing, type Keys } from '../lib/import-dedupe';
import { DEMO_RESULTS, addressesFromTable, planPeople, resultsCsv, toImportRecord, type PsResult } from '../lib/property-search';

const eq = (label: string, got: unknown, want: unknown) => {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${label}: got ${JSON.stringify(got)} want ${JSON.stringify(want)}`);
};

const result = (id: string, street: string, owner: string | null): PsResult => ({ ...DEMO_RESULTS[0], id, street, address: `${street}, San Antonio, TX 78210`, owner_name: owner });
const picked = [
  result('101', '1 New St', 'Maria Garza'),            // never seen
  result('102', '2 Pushed St', 'Jose Ruiz'),           // pushed before: same RealEstateAPI id on file
  result('103', '3 Known Ave', 'Karen Daniels'),       // the house is already a seller's, same person
  result('104', '4 Other Ave', 'Rigsby Holdings LLC'), // the house is already a seller's, another name on it
  result('105', '5 Blank Rd', null),                   // no owner on record
  result('106', '6 Twice Ln', 'Ann Lee'),
  result('106', '6 Twice Ln', 'Ann Lee'),              // the same house picked twice
  result('107', '7 Blank Known Rd', null),             // no owner on record, but the house is already in People
];
const records = picked.map(toImportRecord);

eq('a result carries its RealEstateAPI id as the record id', records[0].source_id, 'reapi:101');
eq('the owner is the name, never the address', [records[0].name, records[4].name], ['Maria Garza', '']);
eq('no owner is a problem, not a placeholder name', records[4].problem, 'No owner on record');
eq('co-owner goes to owner2', toImportRecord(result('1', '1 A St', 'Maria Garza & Jose Garza')).owner2, 'Jose Garza');
eq('mailing address is split for the record', records[0].mailing, { line1: '88 Sample Rd', city: 'Dallas', st: 'TX', zip: '75201' });

// The database answers with each row's address_key; here the street stands in for it.
const keys: Keys[] = records.map((r) => ({ name: r.name, phone: r.phone, email: r.email, address: r.addr, sourceId: r.source_id }));
const existing: Existing[] = [
  { id: 502, name: 'Jose Ruiz', phone: null, email: null, address: null, sourceId: 'reapi:102', show: [] },
  { id: 503, name: 'Karen E. Daniels', phone: '(210) 555-0100', email: null, address: '3 Known Ave', sourceId: null, show: [] },
  { id: 504, name: 'Tom Baker', phone: null, email: null, address: '4 Other Ave', sourceId: null, propertyId: 9, show: [] },
  { id: 507, name: 'Sam Hill', phone: null, email: null, address: '7 Blank Known Rd', sourceId: null, show: [] },
];
const matches = classify(keys, existing);
eq('the review sees each kind', matches.map((m) => m.kind), ['new', 'existing', 'existing', 'conflict', 'new', 'new', 'file', 'existing']);

const plan = planPeople(records, matches);
eq('only the unseen are created', plan.actions, ['create', 'skip', 'skip', 'skip', null, 'create', 'skip', 'skip']);
eq('two creates', plan.create, 2);
eq('what CLOZR already has is reused, never rewritten', plan.known, [{ index: 1, sellerId: 502 }, { index: 2, sellerId: 503 }, { index: 3, sellerId: 504 }, { index: 7, sellerId: 507 }]);
eq('a repeat rides on the first pick', plan.repeats, [{ index: 6, of: 5 }]);
eq('one result had no owner and no record', plan.noOwner, 1);
eq('nothing is ever filled, overwritten or merged', plan.actions.some((a) => a === 'fill' || a === 'overwrite' || a === 'merge' || a === 'coseller'), false);

// A second push of the same selection creates nothing.
const after: Existing[] = [...existing, { id: 601, name: 'Maria Garza', phone: null, email: null, address: '1 New St', sourceId: 'reapi:101', show: [] }, { id: 606, name: 'Ann Lee', phone: null, email: null, address: '6 Twice Ln', sourceId: 'reapi:106', show: [] }];
eq('pushing again creates nothing', planPeople(records, classify(keys, after)).create, 0);

// An uploaded sheet: where the addresses are, whatever the columns are called.
const sheet = (headers: string[], ...rows: string[][]) => addressesFromTable({ headers, rows });
eq('street, city, state and zip columns are joined', sheet(['Property Address', 'City', 'State', 'Zip'], ['123 Rigsby Ave', 'San Antonio', 'TX', '78210-1234']), ['123 Rigsby Ave, San Antonio, TX 78210']);
eq('a full address column is used as it is', sheet(['Full Address', 'City'], ['123 Rigsby Ave, San Antonio, TX 78210', 'ignored']), ['123 Rigsby Ave, San Antonio, TX 78210']);
eq('the mailing address is never read as the property', sheet(['Owner', 'Mailing Address', 'Mailing City', 'Site Address', 'Site City', 'State'], ['Ann Lee', '9 Elm St', 'Dallas', '4 Oak St', 'Austin', 'TX']), ['4 Oak St, Austin, TX']);
eq('a one-column sheet is a list of addresses', sheet(['anything'], ['77 Mock Ln, San Antonio, TX 78210']), ['77 Mock Ln, San Antonio, TX 78210']);
eq('rows with no street number and repeats are dropped', sheet(['Address', 'Zip'], ['', '78210'], ['PO Box', '78210'], ['5 A St', '78210'], ['5 a st', '78210']), ['5 A St, 78210']);
eq('a sheet with no address column gives nothing', sheet(['Name', 'Phone'], ['Ann', '2105550100']), []);
eq('a pushed row keeps what the record said', [toImportRecord(DEMO_RESULTS[1]).facts.vacant, toImportRecord(DEMO_RESULTS[1]).facts.absentee, toImportRecord(DEMO_RESULTS[2]).facts.owner_occupied], [true, true, true]);
eq('demo rows are scored from their signals', DEMO_RESULTS.map((r) => r.score), [14, 34, 0, 57, 0, 58]);

const csv = resultsCsv([DEMO_RESULTS[1]]).split('\n');
eq('csv has a header and a row', csv.length, 2);
eq('csv quotes a cell with a comma', csv[1].includes('"500 Demo Pkwy Ste 4, Austin, TX 78701"'), true);

console.log('property-search-people ok');
