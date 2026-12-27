// The seller resolver (migration 571, resolve_or_create_seller) and the ingest
// paths that call it, run as real SQL in PGlite.
// Run: npx tsx tools/seller-resolve.test.ts
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { one, resolve, sellerTestDb } from './sql-test-db';

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log('PASS', name);
}

const WS = 11;
const db = await sellerTestDb();
await db.exec(`insert into workspaces (id) values (11), (12);`);
const count = (sql: string, params: unknown[] = []) => one<number>(db, sql, params).then(Number);
const liveSellers = () => count('select count(*) from sellers where workspace_id = 11 and archived_at is null');

await test('a homeowner with a new phone is a new person seller', async () => {
  const r = await resolve(db, WS, { name: 'Mary Johnson', phone: '210-555-0101', mode: 'homeowner', source: 'Propstream Daily 10-05' });
  assert.equal(r.created, true);
  assert.equal(await one(db, 'select kind from sellers where id = $1', [r.seller_id]), 'person');
});

await test('the same phone in another format is the same seller', async () => {
  const r = await resolve(db, WS, { name: 'Mary J', phone: '(210) 555-0101', mode: 'homeowner' });
  assert.equal(r.created, false);
  assert.equal(r.matched_by, 'phone');
});

await test('exact email (gmail too) beats the phone and identifies the person', async () => {
  const a = await resolve(db, WS, { name: 'Pat Lee', email: 'PatLee@Gmail.com ', phone: '210-555-0102', mode: 'lead' });
  const b = await resolve(db, WS, { name: 'Patricia Lee', email: 'patlee@gmail.com', phone: '210-555-0101', mode: 'lead' });
  assert.equal(b.seller_id, a.seller_id);
  assert.equal(b.matched_by, 'email');
});

await test('a gmail domain is never a company match', async () => {
  await db.exec(`insert into vendors (id, workspace_id, business_name, email, service_type) values (900, 11, 'Gmail Using Wholesale LLC', 'boss@gmail.com', 'Wholesaler')`);
  const r = await resolve(db, WS, { name: 'Stranger Danger', email: 'someone.else@gmail.com', mode: 'wholesaler', company: 'Unrelated Homes LLC' });
  assert.equal(r.created, true);
  assert.notEqual(r.vendor_id, 900);
});

await test('another phone on a seller (seller_phones) finds that seller', async () => {
  const id = await one<number>(db, `insert into sellers (workspace_id, name, phone) values (11, 'Two Phones', '210-555-0110') returning id`);
  await db.query(`insert into seller_phones (workspace_id, seller_id, phone, phone_key) values (11, $1, '+12105550111', '+12105550111')`, [id]);
  const r = await resolve(db, WS, { name: 'Two P', phone: '210 555 0111', mode: 'lead' });
  assert.equal(r.seller_id, Number(id));
});

await test('a phone on an archived, never-merged seller brings it back (204)', async () => {
  const id = await one<number>(db, `insert into sellers (workspace_id, name, phone, archived_at) values (11, 'Came Back', '210-555-0120', now()) returning id`);
  const r = await resolve(db, WS, { name: 'Came Back', phone: '2105550120', mode: 'lead' });
  assert.equal(r.seller_id, Number(id));
  assert.equal(await one(db, 'select archived_at from sellers where id = $1', [id]), null);
});

await test('a phone on a merged seller follows merged_into_id, never attaching to the archived row', async () => {
  const live = await one<number>(db, `insert into sellers (workspace_id, name) values (11, 'Survivor') returning id`);
  const old = await one<number>(db, `insert into sellers (workspace_id, name, phone, archived_at, merged_into_id) values (11, 'Absorbed', '210-555-0130', now(), $1) returning id`, [live]);
  const r = await resolve(db, WS, { name: 'Absorbed', phone: '210-555-0130', mode: 'lead' });
  assert.equal(r.seller_id, Number(live));
  assert.equal(await one(db, 'select archived_at is not null from sellers where id = $1', [old]), true);
});

await test('a broken merge chain on the phone still lands the lead (phone goes on the list)', async () => {
  await db.exec(`insert into sellers (workspace_id, name, phone, archived_at, tags) values (11, 'Broken', '210-555-0140', now(), '{merged-into-999999}')`);
  const r = await resolve(db, WS, { name: 'New Owner', phone: '210-555-0140', mode: 'lead' });
  assert.equal(r.created, true);
  assert.equal(await count('select count(*) from seller_phones where seller_id = $1 and phone = $2', [r.seller_id, '+12105550140']), 1);
});

await test('same house and same name, no phone, is the same homeowner', async () => {
  const prop = await one<number>(db, `insert into properties (workspace_id, line1, zip) values (11, '1 Elm St', '78201') returning id`);
  const a = await resolve(db, WS, { name: 'Ruth Fields', property_id: prop, mode: 'lead' });
  const b = await resolve(db, WS, { name: 'ruth fields', property_id: prop, mode: 'lead' });
  assert.equal(b.seller_id, a.seller_id);
  assert.equal(b.matched_by, 'property_name');
});

await test('lookup_only never creates', async () => {
  const before = await liveSellers();
  const r = await resolve(db, WS, { name: 'Nobody', phone: '210-555-0999', lookup_only: true });
  assert.equal(r.seller_id, null);
  assert.equal(await liveSellers(), before);
});

await test('force_new makes a new person even when the phone matches nobody else', async () => {
  const a = await resolve(db, WS, { name: 'Twin One', email: 'twin@school.edu', mode: 'lead' });
  const b = await resolve(db, WS, { name: 'Twin Two', email: 'twin@school.edu', mode: 'lead', force_new: true });
  assert.notEqual(b.seller_id, a.seller_id);
  assert.equal(b.created, true);
});

await test('more than five live sellers on one address is a shared inbox, not a person', async () => {
  for (let i = 0; i < 6; i++) await db.query(`insert into sellers (workspace_id, name, email, source) values (11, $1, 'portal@sharedinbox.com', 'portal')`, ['Portal ' + i]);
  const r = await resolve(db, WS, { name: 'Portal Seven', email: 'portal@sharedinbox.com', mode: 'lead' });
  assert.equal(r.created, true);
});

await test('"Ocean Trust" meets "Ocean Trust Property Group LLC" through an alias', async () => {
  const co = await resolve(db, WS, { name: 'Lena Ross', company: 'Seaside Trust Property Group LLC', email: 'lena@seaside.example', mode: 'wholesaler' });
  await db.query(`insert into seller_aliases (workspace_id, alias_key, seller_id) values (11, 'seaside trust', $1)`, [co.seller_id]);
  const r = await resolve(db, WS, { name: 'Marco Diaz', company: 'Seaside Trust', phone: '210-555-0150', mode: 'lead' });
  assert.equal(r.seller_id, co.seller_id);
  assert.equal(r.matched_by, 'company_name');
  assert.ok(r.contact_id);
});

await test('a near company name with a second signal (company email domain) is queued, never merged', async () => {
  const a = await resolve(db, WS, { name: 'Brightline Homes Group', email: 'ops@brightline.example', mode: 'lead' });
  const lone = await resolve(db, WS, { name: 'Brightlin Homes Group', mode: 'lead' });
  assert.equal(lone.created, true);
  assert.equal(lone.queued, null, 'a near name alone is not even a question');
  const r = await resolve(db, WS, { name: 'Brightlyne Homes Group', email: 'new@brightline.example', mode: 'lead' });
  assert.equal(r.created, true);
  assert.notEqual(r.seller_id, a.seller_id);
  assert.ok(r.queued);
  assert.deepEqual((await db.query<{ seller_ids: number[] }>('select seller_ids from seller_dedupe_queue where id = $1', [r.queued])).rows[0].seller_ids.map(Number),
    [a.seller_id, r.seller_id].map(Number).sort((x, y) => x - y));
});

await test('a person who belongs to a company files on the company', async () => {
  const co = await one<number>(db, `insert into sellers (workspace_id, name, kind) values (11, 'Parent Co LLC', 'company') returning id`);
  await db.query(`insert into sellers (workspace_id, name, phone, kind, company_seller_id) values (11, 'Kid Person', '210-555-0160', 'person', $1)`, [co]);
  const r = await resolve(db, WS, { name: 'Kid Person', phone: '210-555-0160', mode: 'lead' });
  assert.equal(r.seller_id, Number(co));
  assert.ok(r.contact_id);
});

await test('an app user outside the workspace is refused', async () => {
  await db.exec(`set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000001'`);
  await assert.rejects(resolve(db, WS, { name: 'X', mode: 'lead' }), /not a member/);
  await db.exec(`insert into workspace_members values (11, '00000000-0000-0000-0000-000000000001', 'admin')`);
  const r = await resolve(db, WS, { name: 'Allowed Person', mode: 'lead' });
  assert.equal(r.created, true);
  await db.exec(`reset request.jwt.claim.sub`);
});

// ---- OceanTrust: what made twelve sellers on 25 Nov ends as one company ----
await test('OceanTrust fixture: twelve submissions land on one company seller, one vendor, four people', async () => {
  await db.exec(`
    insert into workspaces (id) values (20);
    insert into vendors (id, workspace_id, business_name, email, service_type) values (5, 20, 'Ocean Trust Property Group LLC', 'ops@bluefin.example', 'Wholesaler');
    insert into wholesaler_entities (workspace_id, name, name_key, vendor_id, source) values (20, 'Ocean Trust Property Group LLC', 'ocean trust property group', 5, 'vendor');
    insert into wholesaler_entities (workspace_id, name, name_key, parent_id) values
      (20, 'Ocean Trust', 'ocean trust', (select id from wholesaler_entities where name_key = 'ocean trust property group')),
      (20, 'Complete Homes Holdings LLC', 'complete homes holdings', (select id from wholesaler_entities where name_key = 'ocean trust property group')),
      (20, 'Thornbery Enterprises Inc', 'thornbery enterprises', (select id from wholesaler_entities where name_key = 'ocean trust property group'));
  `);
  const subs: { name: string; entity?: string; email?: string; phone?: string }[] = [
    { name: 'James', entity: 'Ocean Trust Property Group LLC', email: 'james@bluefin.example', phone: '210-555-0201' },
    { name: 'James Phillips', entity: 'Ocean Trust', email: 'jmercer.ot@gmail.com', phone: '210-555-0201' },
    { name: 'James Phillip', entity: 'Ocean Trust Property Group, LLC', email: 'james@bluefin.example' },
    { name: 'Ocean Trust', phone: '210-555-0202' },
    { name: 'Complete Homes Holdings LLC', email: 'deals@completehomes.example' },
    { name: 'Zackery Thornbery', entity: 'Thornbery Enterprises Inc', email: 'zach.thornbery@gmail.com', phone: '210-555-0203' },
    { name: 'Zackery A', entity: 'Thornbery Enterprises Inc', email: 'zach.thornbery@gmail.com', phone: '210-555-0204' },
    { name: 'Zachary Thornberry', entity: 'Thornbery Enterprises', phone: '210-555-0203' },
    { name: 'Ivan Marsh', entity: 'Ocean Trust Property Group LLC', phone: '210-555-0205' },
    { name: 'Nadia Fairbanks', entity: 'Ocean Trust', email: 'nadia@bluefin.example' },
    { name: 'Thornbery Enterprises', phone: '210-555-0203' },
    { name: 'James', entity: 'Ocean Trust', phone: '210-555-0206' },
  ];
  let n = 0;
  for (const s of subs) {
    n++;
    const env = {
      source: 'jotform', source_id: 'ot-' + n, mode: 'wholesaler', type: 'deal.submitted',
      person: { name: s.name, email: s.email, phone: s.phone },
      intake: s.entity ? { entity: s.entity } : {},
      property: { line1: `${100 + n} Harbor Way`, city: 'San Antonio', state: 'TX', zip: '78201' },
      deal: { asking_price: String(150000 + n * 1000), lead_source: s.entity ?? s.name },
    };
    await db.query('select public.ingest_apply_flat(20, $1::jsonb)', [JSON.stringify(env)]);
  }
  assert.equal(await count('select count(*) from sellers where workspace_id = 20'), 1, 'one seller row');
  assert.equal(await count('select count(*) from vendors where workspace_id = 20'), 1, 'one vendor');
  const sellerId = await one<number>(db, 'select id from sellers where workspace_id = 20');
  assert.equal(await one(db, 'select name from sellers where id = $1', [sellerId]), 'Ocean Trust Property Group LLC');
  assert.equal(await one(db, 'select kind from sellers where id = $1', [sellerId]), 'company');
  assert.equal(await one(db, 'select vendor_id from sellers where id = $1', [sellerId]), 5);
  assert.equal(await count('select count(*) from deals where workspace_id = 20 and seller_id = $1', [sellerId]), 12, 'all twelve deals on the company');
  assert.equal(await count(`select count(*) from deal_parties where workspace_id = 20 and role = 'wholesaler' and vendor_id = 5`), 12);
  const people = (await db.query<{ name: string }>('select name from seller_contacts where seller_id = $1 order by id', [sellerId])).rows.map((r) => r.name);
  assert.deepEqual(people, ['James', 'Zackery Thornbery', 'Ivan Marsh', 'Nadia Fairbanks']);
  assert.deepEqual((await db.query<{ lead_source: string }>(`select distinct lead_source from deals where workspace_id = 20 and lead_source like 'Complete%'`)).rows.map((r) => r.lead_source), ['Complete Homes Holdings LLC'], 'lead_source text kept');
});

await test('attach events look the person up without creating one', async () => {
  const before = await count('select count(*) from sellers');
  const r = await one<{ matched: boolean }>(db, `select public.ingest_apply_flat(11, $1::jsonb)`, [JSON.stringify({
    source: 'zapier', source_id: 'attach-1', mode: 'attach', person: { email: 'patlee@gmail.com' }, activity: { kind: 'note', title: 'Hi' } })]);
  assert.equal(r.matched, true);
  assert.equal(await count('select count(*) from sellers'), before);
});

await test('the app and edge wrappers are one file that calls the one SQL matcher; no seller insert skips it', async () => {
  const wrapper = readFileSync(new URL('../lib/seller-resolve.ts', import.meta.url), 'utf8');
  const edge = readFileSync(new URL('../supabase/functions/_shared/seller-resolve.ts', import.meta.url), 'utf8');
  assert.equal(edge, wrapper, 'supabase/functions/_shared/seller-resolve.ts has drifted from lib/seller-resolve.ts');
  assert.match(wrapper, /\.rpc\('resolve_or_create_seller'/);
  // No seller insert left outside the resolver in app code and live edge functions.
  for (const f of ['../lib/crm-write.ts', '../lib/submission-import.ts', '../supabase/functions/voice-agent/index.ts',
    '../supabase/functions/podio-import/index.ts', '../supabase/functions/ingest/index.ts']) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /from\('sellers'\)\.insert/, f);
  }
});

await test('two families with the same trust name stay two sellers (575)', async () => {
  const a = await resolve(db, WS, { name: 'Smith Family Trust', phone: '210-555-0171', mode: 'lead' });
  const b = await resolve(db, WS, { name: 'Smith Family Trust', phone: '210-555-0172', mode: 'lead' });
  assert.equal(a.created, true);
  assert.equal(b.created, true);
  assert.notEqual(a.seller_id, b.seller_id);
  // The same trust again, by its phone, is still the same seller.
  const again = await resolve(db, WS, { name: 'Smith Family Trust', phone: '210-555-0171', mode: 'lead' });
  assert.equal(again.seller_id, a.seller_id);
  // A company is still one seller by its name.
  const c1 = await resolve(db, WS, { name: 'Zz Lantern Homes LLC', phone: '210-555-0173', mode: 'lead' });
  const c2 = await resolve(db, WS, { name: 'Zz Lantern Homes LLC', phone: '210-555-0174', mode: 'lead' });
  assert.equal(c2.seller_id, c1.seller_id);
});

console.log(`${passed} passed`);
