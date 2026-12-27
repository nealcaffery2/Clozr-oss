// vendor_merge / vendor_merge_undo / vendor_dedupe_* (migration 545), run as real
// SQL in PGlite against a slice of the vendors schema. Run: npx tsx tools/vendor-merge.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const file = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const m372 = file('../supabase/migrations/372_wholesaler_master_list.sql');
const fn = (name: string) => {
  const at = m372.indexOf(`create or replace function public.${name}`);
  return m372.slice(at, m372.indexOf('$$;', at) + 3);
};

const db = new PGlite();
await db.exec(`
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create role anon; create role authenticated; create role service_role;
  create table workspace_members (workspace_id bigint, user_id uuid, role text);
  create function my_workspace_ids() returns setof bigint language sql stable as $$ select workspace_id from workspace_members where user_id = auth.uid() $$;
  ${fn('wholesaler_name_key')}
  ${fn('wholesaler_mail_domain')}
  create table vendors (id bigint primary key, workspace_id bigint, business_name text, contact_name text, email text, phone text,
    service_type text, markets text[] default '{}', status text default 'active', notes text, created_at timestamptz default now(),
    source text, city text, state text, office_address text, is_main_poc boolean default false, tags text[] default '{}',
    title text, website text, submission_url text);
  create unique index vendors_main_poc_uniq on vendors (workspace_id, service_type, lower(btrim(business_name)), coalesce(state, '')) where is_main_poc;
  create table deals (id bigint primary key, title_vendor_id bigint references vendors(id));
  create table deal_parties (id bigint primary key, deal_id bigint, role text, vendor_id bigint references vendors(id));
  create table communications (id bigint primary key, vendor_id bigint references vendors(id));
  create table contact_suggestions (vendor_id bigint references vendors(id), note text);  -- keyless
  create table contract_signers (id bigint primary key, vendor_id bigint references vendors(id) unique);  -- collision case
`);
await db.exec(file('../supabase/migrations/545_vendor_merge.sql'));

// Sample Offers: one person on three rows (one blank contact). Example Legal: two different closers,
// one of them on two rows. Split Co: two company email domains. Mixed Co: two vendor types.
await db.exec(`
  insert into vendors (id, workspace_id, business_name, contact_name, email, phone, service_type, created_at, tags, is_main_poc, source) values
    (1, 11, 'Sample Offers LLC', 'Ann Lee', null, null, 'Other', '2026-01-02', '{a}', false, 'podio'),
    (2, 11, 'Sample Offers', 'ann lee', 'ann@example.com', '2105550101', 'Wholesaler', '2026-01-03', '{b}', true, 'podio'),
    (3, 11, 'SAMPLE OFFERS, LLC', null, null, null, null, '2026-01-01', '{}', false, 'gmail'),
    (10, 11, 'Example Legal Services', 'Kim Ray', 'kim@example.org', null, 'Title Company', '2026-01-01', '{}', false, 'gmail'),
    (11, 11, 'Example Legal Services', 'Kim Ray', 'kim@example.org', null, 'Title Company', '2026-01-02', '{}', false, 'podio'),
    (12, 11, 'Example Legal Services', 'Bo Fox', 'bo@example.org', null, 'Title Company', '2026-01-03', '{}', false, 'gmail'),
    (13, 11, 'Example Legal Services', null, 'kim@example.org', null, 'Title Company', '2026-01-04', '{}', false, 'gmail'),
    (20, 11, 'Split Co', 'Sam', 'sam@split.com', null, 'Wholesaler', '2026-01-01', '{}', false, null),
    (21, 11, 'Split Co', 'Sam', 'sam@other.com', null, 'Wholesaler', '2026-01-02', '{}', false, null),
    (30, 11, 'Mixed Co', null, null, null, 'Lender', '2026-01-01', '{}', false, null),
    (31, 11, 'Mixed Co', null, null, null, 'Title Company', '2026-01-02', '{}', false, null),
    (40, 11, 'Unknown', null, null, null, 'Wholesaler', '2026-01-01', '{}', false, null),
    (41, 11, 'Unknown', null, null, null, 'Wholesaler', '2026-01-02', '{}', false, null),
    (50, 11, 'Agent Realty', 'Al', null, null, 'Realtor', '2026-01-01', '{}', false, null),
    (51, 11, 'Agent Realty', 'Al', null, null, 'Realtor', '2026-01-02', '{}', false, null),
    (60, 11, 'Free Agent Group', 'Fa', null, null, 'Wholesaler', '2026-01-01', '{}', false, 'dispogenius-free-agents'),
    (61, 11, 'Free Agent Group', 'Fa', null, null, 'Wholesaler', '2026-01-02', '{}', false, null),
    (70, 12, 'Sample Offers', 'Ann Lee', null, null, 'Wholesaler', '2026-01-01', '{}', false, null);
  insert into deals values (1, 1), (2, 3), (3, 10);
  insert into deal_parties values (1, 1, 'wholesaler', 1), (2, 2, 'wholesaler', 1), (3, 3, 'wholesaler', 3), (4, 3, 'title', 11);
  insert into communications values (1, 3), (2, 2);
  insert into contact_suggestions values (1, 'x'), (3, 'y');
  insert into contract_signers values (1, 1), (2, 2);
`);

// Rows come back from pglite as untyped JSON; the assertions below check their shape.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = any;

let passed = 0;
async function test(name: string, f: () => Promise<void>) { await f(); passed++; console.log('PASS', name); }
const q = async <T = Row>(sql: string, p: unknown[] = []) => (await db.query<T>(sql, p)).rows;
const one = async <T = Row>(sql: string, p: unknown[] = []) => Object.values((await q<Row>(sql, p))[0] ?? {})[0] as T;

await test('groups: same company folds;  realtors, free agents, placeholders, other workspaces do not', async () => {
  const g = await q<{ name: string; vendor_ids: number[]; canonical_id: number; review: string | null }>(
    'select name, vendor_ids, canonical_id, review from vendor_dedupe_groups(11) order by name');
  assert.deepEqual(g.map((r) => [r.name, r.vendor_ids.map(Number).sort(), Number(r.canonical_id), r.review]), [
    ['Example Legal Services', [10, 11, 12, 13], 11, null], // every Example Legal row; 11 has the deal party
    ['Mixed Co', [30, 31], 30, 'two vendor types'],
    ['SAMPLE OFFERS, LLC', [1, 2, 3], 2, null],          // Wholesaler wins over more deal parties
    ['Split Co', [20, 21], 20, 'two company email domains'],
  ]);
});

await test('dry run reports names and counts only, no contact values', async () => {
  const d = await one<Row>('select vendor_dedupe_dryrun(11)');
  assert.equal(d.groups, 2);
  assert.equal(d.vendors_absorbed, 5);
  assert.equal(d.review, 2);
  const text = JSON.stringify(d);
  for (const secret of ['ann@', 'kim@', 'sam@', '2105550101', 'Ann Lee', 'Kim Ray']) assert.ok(!text.includes(secret), secret);
});

const parties = await one<number>('select count(*) from deal_parties where vendor_id in (1, 2, 3)').then(Number);
const apply = await one<Row>('select vendor_dedupe_apply(11)');

await test('apply merges the clean groups and returns log ids', async () => {
  assert.equal(apply.merged, 2);
  assert.equal(apply.failed.length, 0);
  assert.equal(apply.log_ids.length, 2);
});

await test('every foreign key moves to the canonical vendor; the collision stays and is logged', async () => {
  assert.equal(Number(await one('select count(*) from deal_parties where vendor_id = 2')), parties);
  assert.equal(Number(await one('select title_vendor_id from deals where id = 2')), 2);
  assert.equal(Number(await one('select count(*) from communications where vendor_id = 2')), 2);
  assert.equal(Number(await one(`select count(*) from contact_suggestions where vendor_id = 2`)), 2); // keyless table
  assert.equal(Number(await one('select vendor_id from contract_signers where id = 1')), 1);          // unique collision
  const skipped = await one<Row[]>('select skipped from vendor_merge_log where canonical_id = 2');
  assert.deepEqual(skipped.map((s) => [s.table, s.from]), [['contract_signers', 1]]);
});

await test('blanks fill, good values stay, absorbed rows archive with a pointer and are never deleted', async () => {
  const v = (await q<Row>('select * from vendors where id = 2'))[0];
  assert.equal(v.contact_name, 'ann lee');
  assert.equal(v.email, 'ann@example.com');
  assert.equal(v.service_type, 'Wholesaler');
  assert.equal(v.is_main_poc, true);
  assert.deepEqual([...v.tags].sort(), ['a', 'b']);
  const gone = await q<Row>('select id, status, merged_into_id from vendors where id in (1, 3, 10) order by id');
  assert.deepEqual(gone.map((r) => [Number(r.id), r.status, Number(r.merged_into_id)]), [[1, 'archived', 2], [3, 'archived', 2], [10, 'archived', 11]]);
  assert.equal(Number(await one('select count(*) from vendors')), 18);
  assert.equal(await one('select status from vendors where id = 12'), 'archived');
});

await test('log keeps no contact values', async () => {
  const text = JSON.stringify(await q('select moved, skipped, before_state from vendor_merge_log'));
  for (const secret of ['ann@', 'kim@', '2105550101', 'Ann Lee', 'ann lee', 'Kim Ray']) assert.ok(!text.includes(secret), secret);
});

await test('a second apply finds nothing new', async () => {
  const again = await one<Row>('select vendor_dedupe_apply(11)');
  assert.equal(again.merged, 0);
});

await test('undo restores rows, links and the canonical vendor', async () => {
  const log = Number(await one('select id from vendor_merge_log where canonical_id = 2'));
  await db.query('select vendor_merge_undo($1)', [log]);
  assert.deepEqual((await q<Row>('select id, vendor_id from deal_parties where id <= 3 order by id')).map((r) => Number(r.vendor_id)), [1, 1, 3]);
  assert.equal(Number(await one('select title_vendor_id from deals where id = 2')), 3);
  assert.equal(Number(await one('select vendor_id from communications where id = 1')), 3);
  assert.equal(Number(await one(`select count(*) from contact_suggestions where vendor_id = 2`)), 0);
  const v = (await q<Row>('select * from vendors where id = 2'))[0];
  assert.equal(v.contact_name, 'ann lee');
  assert.deepEqual([...v.tags], ['b']);
  assert.equal(v.is_main_poc, true);
  assert.deepEqual((await q<Row>('select status, merged_into_id from vendors where id in (1, 3)')).map((r) => [r.status, r.merged_into_id]),
    [['active', null], ['active', null]]);
  await assert.rejects(db.query('select vendor_merge_undo($1)', [log]), /already undone/);
});

await test('only owners and admins can merge from the app', async () => {
  await db.exec(`insert into workspace_members values (11, '00000000-0000-0000-0000-000000000001', 'member'),
                                                      (11, '00000000-0000-0000-0000-000000000002', 'admin')`);
  await db.exec(`set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001'`);
  await assert.rejects(db.query('select vendor_merge(11, 20, array[21])'), /owner or admin/);
  await db.exec(`set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002'`);
  assert.ok(Number(await one('select vendor_merge(11, 20, array[21])')) > 0);
  await assert.rejects(db.query('select vendor_merge(11, 70, array[1])'), /not a live vendor in workspace 11/);
  await db.exec(`reset request.jwt.claim.sub`);
});

console.log(`${passed} passed`);
