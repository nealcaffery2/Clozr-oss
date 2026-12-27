// npx tsx tools/buyer-page.test.ts
// buyerServerFilters: which lists and filters the server pages the main Buyers
// list for, and what it is asked.
import assert from 'node:assert/strict';
import { buyerServerFilters } from '../lib/buyer-page.ts';
import { PICK_SEP } from '../lib/multi-filter.ts';
import { SECRET_BLACKLIST_TAG } from '../lib/secret-list.ts';

const base = {
  list: 'buyers', profile: 'default' as const, geniusOnly: false, q: '',
  gf: {} as Record<string, string | undefined>, sortKey: 'added', sortDir: 'desc' as const,
  teamIds: { Nat: 'u1', Sam: 'u2' }, hiddenIds: [] as string[],
};

// The main list pages; everything else stays in memory.
assert.deepEqual(buyerServerFilters(base)?.filters.not_tags, [SECRET_BLACKLIST_TAG]);
assert.deepEqual([buyerServerFilters(base)?.sort, buyerServerFilters(base)?.dir], ['created', 'desc']);
assert.equal(buyerServerFilters({ ...base, list: 'buyer-prospect' }), null, 'a holding pen stays in memory');
assert.equal(buyerServerFilters({ ...base, list: 'realtors' }), null, 'realtors have their own page');
assert.equal(buyerServerFilters({ ...base, profile: 'compr' }), null, 'Compr stays in memory');
assert.equal(buyerServerFilters({ ...base, geniusOnly: true }), null, 'Genius toggle stays in memory');
assert.equal(buyerServerFilters({ ...base, q: 'smith' }), null, 'search-all stays in memory');

// Sorts the server can do, and one it cannot.
assert.equal(buyerServerFilters({ ...base, sortKey: 'buyer' })!.sort, 'name');
assert.equal(buyerServerFilters({ ...base, sortKey: 'status' })!.sort, 'status');
assert.equal(buyerServerFilters({ ...base, sortKey: 'lastActivity' })!.sort, 'activity');
assert.deepEqual([buyerServerFilters({ ...base, sortKey: 'buyer', sortDir: 'asc' })!.sort, buyerServerFilters({ ...base, sortKey: 'buyer', sortDir: 'asc' })!.dir], ['name', 'asc']);
assert.equal(buyerServerFilters({ ...base, sortKey: 'score' }), null, 'buyer score sorts in memory');
assert.equal(buyerServerFilters({ ...base, sortKey: 'dealMatch' }), null);

// Client-only filters fall back; owner and contact-presence filters page.
assert.equal(buyerServerFilters({ ...base, gf: { buyerType: 'Fund' } }), null);
assert.equal(buyerServerFilters({ ...base, gf: { buyerState: 'TX' } }), null);
const owned = buyerServerFilters({ ...base, gf: { buyerOwner: 'Sam' + PICK_SEP + 'Unassigned' } })!.filters;
assert.deepEqual(owned.owners, ['u2']);
assert.equal(owned.unassigned, true);
assert.equal(buyerServerFilters({ ...base, gf: { buyerOwner: 'Ghost' } }), null, 'an unresolved owner name falls back');
assert.equal(buyerServerFilters({ ...base, gf: { buyerPhone: 'Has phone' } })!.filters.phone, 'has');
assert.equal(buyerServerFilters({ ...base, gf: { buyerPhone: 'No phone' } })!.filters.phone, 'none');
assert.equal(buyerServerFilters({ ...base, gf: { buyerEmail: 'Has email' } })!.filters.email, 'has');

// Session-hidden buyers leave the page; seller ids in the same list are ignored.
assert.deepEqual(buyerServerFilters({ ...base, hiddenIds: ['b5', 's9', 'b12'] })!.filters.not_ids, [5, 12]);

console.log('buyer-page ok');
