// npx tsx tools/signr-live.test.ts
import assert from 'node:assert/strict';
import { STUCK_MS, livePatch, liveRead, parseMarks } from '../supabase/functions/_shared/signr-live.ts';

const t0 = '2026-11-26T20:00:00.000Z';
const t1 = '2026-11-26T20:00:05.000Z';

// First beat on page 2: page logged, no field yet.
let r = livePatch({}, { page: 2 }, t0);
assert.deepEqual(r.patch, { live_page: 2, live_field: null, live_field_since: null, live_at: t0 });
assert.deepEqual(r.moves.map((m) => m.event), ['page']);

// Touches a field: field logged, clock starts.
r = livePatch(r.patch, { page: 2, field: 'Seller initials' }, t1);
assert.equal(r.patch.live_field, 'Seller initials');
assert.equal(r.patch.live_field_since, t1);
assert.deepEqual(r.moves.map((m) => m.event), ['field']);

// Same field again: nothing logged, clock keeps its start.
const same = livePatch(r.patch, { page: 2, field: 'Seller initials' }, '2026-11-26T20:02:00.000Z');
assert.equal(same.moves.length, 0);
assert.equal(same.patch.live_field_since, t1);

// New page without a field: field clears.
const next = livePatch(same.patch, { page: 3 }, '2026-11-26T20:03:00.000Z');
assert.equal(next.patch.live_field, null);
assert.equal(next.patch.live_field_since, null);

// Junk input keeps what was there.
assert.equal(livePatch({ live_page: 4 }, { page: 'x', field: '  ' }, t0).patch.live_page, 4);

// Reading: live within 15s, stuck after 90s on one field.
const now = Date.parse('2026-11-26T20:01:40.000Z');
assert.equal(liveRead({ live_at: '2026-11-26T20:01:30.000Z', live_field: 'A', live_field_since: t0 }, now).stuck, true);
assert.equal(liveRead({ live_at: '2026-11-26T20:01:30.000Z', live_field: 'A', live_field_since: '2026-11-26T20:01:00.000Z' }, now).stuck, false);
assert.equal(liveRead({ live_at: t0, live_field: 'A', live_field_since: t0 }, now).live, false);
assert.ok(STUCK_MS > 0);

// Marks.
assert.equal(parseMarks([]).ok, false);
assert.equal(parseMarks([{ page: 1, x: 0.2, y: 0.3, mark: 'strike', body: 'Price was 120k' }]).ok, true);
assert.equal(parseMarks([{ page: 1, x: 1.2, y: 0.3, mark: 'strike', body: 'x' }]).ok, false);
assert.equal(parseMarks([{ page: 1, x: 0.2, y: 0.3, mark: 'laser', body: 'x' }]).ok, false);
assert.equal(parseMarks([{ page: 1, x: 0.2, y: 0.3, mark: 'note', body: '   ' }]).ok, false);
console.log('signr-live ok');
