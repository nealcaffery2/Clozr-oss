// A tab is stale only when the site names a different build than its own.
// Run: npx tsx tools/build-version.test.ts
import { isStale } from '../lib/build-version';

function eq(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    console.error('FAIL', name, '\n got ', got, '\n want', want);
    process.exitCode = 1;
  } else console.log('ok', name);
}

eq('same build is fresh', isStale('abc', { build: 'abc' }), false);
eq('a newer build is stale', isStale('abc', { build: 'def' }), true);
eq('no stamp on this tab (local) is never stale', isStale('', { build: 'def' }), false);
eq('an unreadable answer is never stale', isStale('abc', null), false);
eq('a reply with no build is never stale', isStale('abc', { other: 1 }), false);
eq('an empty build is never stale', isStale('abc', { build: '' }), false);
