// seller_merge / seller_merge_undo / the dedupe backfill (migration 572), run as
// real SQL in PGlite. Run: npx tsx tools/seller-merge.test.ts
import assert from 'node:assert/strict';
import { one, sellerTestDb } from './sql-test-db';

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  passed++;
  console.log('PASS', name);
}

const db = await sellerTestDb();
const n = (sql: string, p: unknown[] = []) => one<number>(db, sql, p).then(Number);

// Seller 17 is the company (two deals, plan 13 running). 30 is "James" with a
// display-format phone, a deal, plan 13 and plan 20 running, an activity row,
// and a party row that collides with one 17 already has. 31 is "King Fish
// Realty", archived but never merged.
await db.exec(`
  insert into workspaces (id) values (11);
  insert into vendors (id, workspace_id, business_name, service_type) values (5, 11, 'Ocean Trust Property Group LLC', 'Wholesaler');
  insert into sellers (id, workspace_id, name, phone, kind) values (17, 11, 'James', '210-555-0300', 'person');
  insert into sellers (id, workspace_id, name, phone, email, vendor_id) values (30, 11, 'James Phillips', '(210) 555-0301', 'jp@bluefin.example', 5);
  insert into sellers (id, workspace_id, name, archived_at, tags) values (31, 11, 'King Fish Realty', now(), '{Wholesaler}');
  insert into deals (id, workspace_id, seller_id, lead_source) values (1, 11, 17, 'Ocean Trust'), (2, 11, 17, 'Kingfisher Realty'),
    (3, 11, 30, 'Complete Homes Holdings LLC'), (4, 11, 31, 'King Fish Realty');
  insert into deal_parties (workspace_id, deal_id, role, seller_id) values (11, 1, 'seller', 17), (11, 1, 'seller', 30), (11, 3, 'wholesaler', 30);
  insert into enrollments (id, workspace_id, plan_id, seller_id, status) values (100, 11, 13, 17, 'active'), (101, 11, 13, 30, 'active'),
    (102, 11, 20, 30, 'active'), (103, 11, 13, 31, 'done');
  insert into tasks (workspace_id, seller_id, enrollment_id, title) values (11, 30, 101, 'Drip text');
  insert into activity (workspace_id, entity_type, entity_id, kind, title) values (11, 'seller', 30, 'note', 'Called'), (11, 'seller', 31, 'note', 'Old');
  insert into communications (workspace_id, seller_id, channel, source, source_id) values (11, 30, 'sms', 't', 'c1');
  insert into offer_links (token, seller_id) values ('tok', 30);
  insert into call_queue_items (user_id, seller_id) values ('00000000-0000-0000-0000-000000000009', 17), ('00000000-0000-0000-0000-000000000009', 30);
`);
const sellerCount = await n('select count(*) from sellers');
const logId = await n(`select public.seller_merge(11, 17, array[30, 31], 'test', 'Ocean Trust Property Group LLC')`);

await test('deals, communications, activity and keyless tables repoint to the canonical seller', async () => {
  assert.equal(await n('select count(*) from deals where seller_id = 17'), 4);
  assert.equal(await n('select count(*) from communications where seller_id = 17'), 1);
  assert.equal(await n(`select count(*) from activity where entity_type = 'seller' and entity_id = 17`), 2);
  assert.equal(await n(`select count(*) from offer_links where seller_id = 17`), 1);
});

await test('a party or queue row that would collide stays put and is logged', async () => {
  assert.equal(await n(`select count(*) from deal_parties where deal_id = 1 and seller_id = 30`), 1);
  assert.equal(await n(`select count(*) from deal_parties where deal_id = 3 and seller_id = 17`), 1);
  assert.equal(await n(`select count(*) from call_queue_items where seller_id = 30`), 1);
  assert.equal(await n(`select jsonb_array_length(before_state->'skipped') from seller_merge_log where id = $1`, [logId]), 2);
});

await test('lead_source text is unchanged and becomes aliases', async () => {
  assert.deepEqual((await db.query<{ lead_source: string }>('select lead_source from deals order by id')).rows.map((r) => r.lead_source),
    ['Ocean Trust', 'Kingfisher Realty', 'Complete Homes Holdings LLC', 'King Fish Realty']);
  const keys = (await db.query<{ alias_key: string }>('select alias_key from seller_aliases where seller_id = 17 order by 1')).rows.map((r) => r.alias_key);
  assert.deepEqual(keys, ['complete homes holdings', 'king fish realty', 'kingfisher realty', 'ocean trust']);
});

await test('phones land in seller_phones as E.164; nothing blank written', async () => {
  assert.deepEqual((await db.query<{ phone: string }>('select phone from seller_phones where seller_id = 17')).rows.map((r) => r.phone), ['+12105550301']);
  assert.equal(await one(db, 'select phone from sellers where id = 17'), '210-555-0300');
});

await test('a plan the canonical seller already runs is paused on the old row, not moved; others move', async () => {
  assert.deepEqual((await db.query('select id, seller_id::int, status, stopped_reason from enrollments order by id')).rows, [
    { id: 100, seller_id: 17, status: 'active', stopped_reason: null },
    { id: 101, seller_id: 30, status: 'paused', stopped_reason: 'seller-merge' },
    { id: 102, seller_id: 17, status: 'active', stopped_reason: null },
    { id: 103, seller_id: 17, status: 'done', stopped_reason: null },
  ].map((r) => ({ ...r, id: r.id })) as unknown[]);
  assert.equal(await one(db, `select held from tasks where enrollment_id = 101`), true);
});

await test('absorbed sellers are archived with the pointer and tag, never deleted, quietly', async () => {
  assert.equal(await n('select count(*) from sellers'), sellerCount);
  const rows = (await db.query<{ id: number; merged_into_id: number; tags: string[]; live: boolean }>(
    'select id, merged_into_id, tags, archived_at is null as live from sellers where id in (30, 31) order by id')).rows;
  for (const r of rows) {
    assert.equal(Number(r.merged_into_id), 17);
    assert.ok(r.tags.includes('merged-into-17'));
    assert.equal(r.live, false);
  }
  assert.equal(await n('select count(*) from trigger_log'), 0, 'tag write did not fire plan_on_seller_change');
});

await test('the canonical seller is renamed, a company, with the vendor; the people are contacts', async () => {
  const c = (await db.query<{ name: string; kind: string; vendor_id: number }>('select name, kind, vendor_id from sellers where id = 17')).rows[0];
  assert.deepEqual({ ...c, vendor_id: Number(c.vendor_id) }, { name: 'Ocean Trust Property Group LLC', kind: 'company', vendor_id: 5 });
  assert.deepEqual((await db.query<{ name: string | null }>('select name from seller_contacts where seller_id = 17 order by id')).rows.map((r) => r.name), ['James Phillips']);
});

await test('the resolver now files James Phillips\'s email and old phone on the company', async () => {
  const byEmail = await one<{ seller_id: number }>(db, `select public.resolve_or_create_seller(11, '{"name":"J Phillips","email":"jp@bluefin.example"}')`);
  const byPhone = await one<{ seller_id: number }>(db, `select public.resolve_or_create_seller(11, '{"name":"James","phone":"2105550301"}')`);
  assert.equal(Number(byEmail.seller_id), 17);
  assert.equal(Number(byPhone.seller_id), 17);
});

await test('a merged seller cannot be merged elsewhere; the canonical walks to its survivor', async () => {
  await db.exec(`insert into sellers (id, workspace_id, name) values (40, 11, 'Someone Else')`);
  await assert.rejects(db.query('select public.seller_merge(11, 40, array[30], $1)', ['x']), /already merged/);
  await assert.rejects(db.query('select public.seller_merge(11, 999, array[40], $1)', ['x']), /not a live seller/);
});

await test('undo puts everything back', async () => {
  await db.query('select public.seller_merge_undo($1)', [logId]);
  assert.deepEqual((await db.query<{ seller_id: number }>('select seller_id from deals order by id')).rows.map((r) => Number(r.seller_id)), [17, 17, 30, 31]);
  assert.equal(await n(`select count(*) from activity where entity_id = 30`), 1);
  assert.equal(await n(`select count(*) from offer_links where seller_id = 30`), 1);
  assert.deepEqual((await db.query('select id, seller_id::int, status from enrollments order by id')).rows,
    [{ id: 100, seller_id: 17, status: 'active' }, { id: 101, seller_id: 30, status: 'active' }, { id: 102, seller_id: 30, status: 'active' }, { id: 103, seller_id: 31, status: 'done' }] as unknown[]);
  assert.equal(await one(db, `select held from tasks where enrollment_id = 101`), false);
  const s = (await db.query<{ id: number; archived: boolean; merged_into_id: number | null; tags: string[]; name: string }>(
    'select id, archived_at is not null as archived, merged_into_id, tags, name from sellers where id in (17, 30, 31) order by id')).rows;
  assert.deepEqual(s.map((r) => [Number(r.id), r.archived, r.merged_into_id, r.tags, r.name]), [
    [17, false, null, [], 'James'], [30, false, null, [], 'James Phillips'], [31, true, null, ['Wholesaler'], 'King Fish Realty']]);
  assert.equal(await n('select count(*) from seller_phones'), 0);
  assert.equal(await n('select count(*) from seller_contacts'), 0);
  assert.equal(await n('select count(*) from seller_aliases'), 0);
  assert.ok(await one(db, 'select undone_at from seller_merge_log where id = $1', [logId]));
  await assert.rejects(db.query('select public.seller_merge_undo($1)', [logId]), /already undone/);
});

await test('only owners and admins merge from the app', async () => {
  await db.exec(`insert into workspace_members values (11, '00000000-0000-0000-0000-000000000002', 'member')`);
  await db.exec(`set request.jwt.claim.sub = '00000000-0000-0000-0000-000000000002'`);
  await assert.rejects(db.query('select public.seller_merge(11, 17, array[40], $1)', ['x']), /owner or admin/);
  await db.exec(`reset request.jwt.claim.sub`);
});

// ---- the backfill ---------------------------------------------------------
await test('dry run counts, apply merges high-confidence clusters and queues the rest', async () => {
  await db.exec(`
    insert into workspaces (id) values (12);
    -- exact email, 2 rows -> auto
    insert into sellers (id, workspace_id, name, email) values (201, 12, 'Ann Ray', 'ann@x.com'), (202, 12, 'Ann R', 'ANN@x.com ');
    -- shared phone, one side a partner -> auto (joins the email cluster through 202)
    insert into sellers (id, workspace_id, name, phone, tags) values (203, 12, 'Ray Partners LLC', '210-555-0400', '{Partner}');
    insert into seller_phones (workspace_id, seller_id, phone, phone_key) values (12, 202, '+12105550400', '+12105550400');
    -- shared phone, two homeowners -> queue
    insert into sellers (id, workspace_id, name, phone) values (204, 12, 'Hal Moe', '210-555-0401');
    insert into sellers (id, workspace_id, name) values (205, 12, 'Kim Moe');
    insert into seller_phones (workspace_id, seller_id, phone, phone_key) values (12, 205, '+12105550401', '+12105550401');
    -- company name key -> auto
    insert into sellers (id, workspace_id, name) values (206, 12, 'Summit Homes LLC'), (207, 12, 'Summit Homes, Inc.');
    -- common personal name -> never touched
    insert into sellers (id, workspace_id, name) values (208, 12, 'John Smith'), (209, 12, 'John Smith');
    insert into deals (id, workspace_id, seller_id) values (50, 12, 207), (51, 12, 207);
  `);
  const dry = await one<Record<string, unknown>>(db, 'select public.seller_dedupe_dryrun(12)');
  assert.equal(dry.auto_clusters, 2);
  assert.equal(dry.auto_absorbed, 3);
  assert.equal(dry.queue_groups, 1);
  assert.deepEqual(dry.exact_name_not_merged, { clusters: 1, sellers: 2 });
  assert.equal(await n('select count(*) from seller_merge_log where workspace_id = 12'), 0, 'dry run writes nothing');
  const res = await one<Record<string, number>>(db, 'select public.seller_dedupe_apply(12, true)');
  assert.deepEqual(res, { merged_clusters: 2, absorbed: 3, failed: 0, queued: 1 });
  assert.equal(await one(db, 'select public.resolve_live_seller(12, 206)'), 207, 'most deals is canonical');
  assert.equal(await one(db, 'select public.resolve_live_seller(12, 203)'), 201, 'oldest when deals tie');
  assert.equal(await n(`select count(*) from sellers where workspace_id = 12 and id in (208, 209) and archived_at is null`), 2);
  assert.equal(await n(`select count(*) from seller_dedupe_queue where workspace_id = 12 and reason = 'phone' and status = 'open'`), 1);
  const again = await one<Record<string, number>>(db, 'select public.seller_dedupe_apply(12, true)');
  assert.deepEqual(again, { merged_clusters: 0, absorbed: 0, failed: 0, queued: 0 }, 're-run is a no-op');
});

await test('the queue view shows names and counts, and a queue merge closes the row', async () => {
  const rows = (await db.query<{ id: number; members: { id: number; has_phone: boolean }[] }>('select * from public.seller_dedupe_queue_view(12)')).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].members.length, 2);
  assert.ok(!JSON.stringify(rows[0].members).includes('555'), 'no phone values in the view');
  await db.query('select public.seller_dedupe_queue_merge($1, 204)', [rows[0].id]);
  assert.equal(await one(db, 'select status from seller_dedupe_queue where id = $1', [rows[0].id]), 'merged');
  assert.equal(await one(db, 'select public.resolve_live_seller(12, 205)'), 204);
});

console.log(`${passed} passed`);
