// A landline buyer's trace: new numbers kept, the first non-DNC mobile becomes the main number.
// Run:  deno run supabase/functions/_shared/buyer-cell.test.ts
import { applyCellTrace, e164, phoneKind, type LandlineBuyer } from './buyer-cell.ts';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; }
  else console.log(`PASS  ${name}`);
}

eq('e164', ['8035550043', '1 (803) 555-0043', '+18035550043', '787-0043'].map(e164), ['+18035550043', '+18035550043', '+18035550043', null]);
eq('phoneKind', ['Wireless', 'W', 'Landline', 'L', 'VOIP', null].map(phoneKind), ['mobile', 'mobile', 'landline', 'landline', 'voip', 'unknown']);

// deno-lint-ignore no-explicit-any
function fakeAdmin(have: string[]): { admin: any; writes: { table: string; op: string; row: unknown }[] } {
  const writes: { table: string; op: string; row: unknown }[] = [];
  const admin = {
    from(table: string) {
      const q = {
        select: () => q, eq: () => q,
        then: (ok: (v: unknown) => unknown) => ok({ data: have.map((k) => ({ phone_key: k })) }),
        upsert: (row: unknown) => { writes.push({ table, op: 'upsert', row }); return Promise.resolve({}); },
        update: (row: unknown) => { writes.push({ table, op: 'update', row }); return { eq: () => Promise.resolve({}) }; },
      };
      return q;
    },
  };
  return { admin, writes };
}

const buyer: LandlineBuyer = { id: 7, name: 'Pat Doe', company: null, phone_key: '+18035550100', email: null, mailing_address: null, property_address: null, textable: [], positions: 1 };
const hits = [{ name: 'Pat Doe', mailing: null, emails: ['pat@example.com'], phones: [
  { number: '803-555-0100', type: 'Landline', dnc: false, score: null }, // the landline itself: skipped
  { number: '803-555-0101', type: 'Wireless', dnc: true, score: null },  // DNC mobile: kept, not promoted
  { number: '803-555-0102', type: 'Landline', dnc: false, score: null },
  { number: '803-555-0103', type: 'Wireless', dnc: false, score: null }, // becomes the main number
] }];

{
  const { admin, writes } = fakeAdmin(['+18035550100']);
  const cell = await applyCellTrace(admin, 11, buyer, hits);
  eq('a non-DNC mobile is promoted', cell, true);
  const ins = writes.find((w) => w.table === 'buyer_phones')?.row as { phone: string; kind: string; is_dnc: boolean; position: number }[];
  eq('new numbers kept with kind and DNC, after existing positions', ins.map((p) => [p.phone, p.kind, p.is_dnc, p.position]),
    [['+18035550101', 'mobile', true, 2], ['+18035550102', 'landline', false, 3], ['+18035550103', 'mobile', false, 4]]);
  const main = writes.filter((w) => w.table === 'buyers').map((w) => w.row as Record<string, unknown>);
  eq('main number is the clean mobile', main.find((r) => 'phone' in r)?.phone, '+18035550103');
  eq('blank email filled', main.find((r) => 'email' in r)?.email, 'pat@example.com');
}

{
  const { admin, writes } = fakeAdmin(['+18035550100']);
  const cell = await applyCellTrace(admin, 11, buyer, [{ name: null, mailing: null, emails: [], phones: [{ number: '8035550108', type: 'Wireless', dnc: true, score: null }] }]);
  const main = writes.filter((w) => w.table === 'buyers').map((w) => w.row as Record<string, unknown>);
  eq('only a DNC-flagged mobile: it becomes main, as the Buyers screen trace does', [cell, main.find((r) => 'phone' in r)?.phone], [true, '+18035550108']);
}

{
  const { admin, writes } = fakeAdmin(['+18035550100']);
  const cell = await applyCellTrace(admin, 11, buyer, [{ name: null, mailing: null, emails: [], phones: [{ number: '8035550109', type: 'Landline', dnc: false, score: null }] }]);
  eq('only landlines found: main number unchanged', [cell, writes.some((w) => w.table === 'buyers')], [false, false]);
}

if (failed) { console.log(`\n${failed} failed`); Deno.exit(1); }
console.log('\nall passed');
