// audience-resolve: the people_page args a filter audience builds, and the
// ids each audience kind resolves to (ids deduped and cleaned, filter read
// through people_page, none empty, an unresolvable kind rejected).
// Run with:  npx tsx tools/audience-resolve.test.ts
import assert from 'node:assert/strict';
import { peoplePageArgs, resolveAudience, type Audience } from '../supabase/functions/_shared/audience-resolve';

// A fake client: records the one rpc call and returns a fixed ids payload.
function fakeAdmin(ids: number[]) {
  const calls: { name: string; args: unknown }[] = [];
  const admin = {
    rpc(name: string, args: unknown) {
      calls.push({ name, args });
      return Promise.resolve({ data: { total: ids.length, ids }, error: null });
    },
  };
  return { admin: admin as unknown as Parameters<typeof resolveAudience>[0], calls };
}

// ids_only is forced on, the page limit is irrelevant, the spec's sort/dir carry through.
const args = peoplePageArgs(11, { filters: { stages: ['Lead'] }, sort: 'name', dir: 'asc' });
assert.deepEqual(args.p_filters, { stages: ['Lead'], ids_only: true });
assert.equal(args.p_sort, 'name');
assert.equal(args.p_dir, 'asc');

// A spec with no sort falls back to created/desc, and still forces ids_only.
const bare = peoplePageArgs(11, { filters: {} });
assert.equal(bare.p_sort, 'created');
assert.equal(bare.p_dir, 'desc');
assert.equal(bare.p_filters.ids_only, true);

async function main() {
  // ids: deduped, positives only, zero/negatives/dupes dropped.
  assert.deepEqual(await resolveAudience(fakeAdmin([]).admin, 11, { kind: 'ids', ids: [3, 3, 0, -1, 7] }), [3, 7]);

  // none: nobody.
  assert.deepEqual(await resolveAudience(fakeAdmin([9]).admin, 11, { kind: 'none' }), []);

  // filter: the people_page ids, and the one rpc call was people_page with ids_only.
  const f = fakeAdmin([5, 6, 6, 8]);
  assert.deepEqual(await resolveAudience(f.admin, 11, { kind: 'filter', spec: { filters: { tags: ['Hot'] } } }), [5, 6, 8]);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].name, 'people_page');
  assert.equal((f.calls[0].args as { p_filters: { ids_only?: boolean } }).p_filters.ids_only, true);

  // smart_list / followup: a sequence cannot carry them; resolving rejects.
  for (const a of [{ kind: 'smart_list', list: 'Absentee' }, { kind: 'followup', campaign_id: 2 }] as Audience[]) {
    await assert.rejects(() => resolveAudience(fakeAdmin([]).admin, 11, a), /cannot be resolved/);
  }
}

await main();
console.log('audience-resolve: ok');
