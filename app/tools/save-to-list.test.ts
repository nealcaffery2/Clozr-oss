// npx tsx tools/save-to-list.test.ts
// The shared save-to-list landing routes by record type (V-B contract):
// only contact finds (sellers -> People) have a list set and tag writer today.
import assert from 'node:assert/strict';
import { listScreenOf, addToList } from '../lib/save-to-list.ts';
import type { RecordType } from '../lib/saved-views.ts';

const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };

assert.equal(listScreenOf('contact'), 'people', 'found sellers join People lists');
assert.ok(throws(() => listScreenOf('deal' as RecordType)), 'deal finds have no list screen yet');
assert.ok(throws(() => listScreenOf('property-search' as RecordType)), 'property-search finds have no list screen yet');
assert.ok(throws(() => addToList(['1'], 'x', 'deal' as RecordType)), 'addToList rejects a record type with no list landing');

console.log('save-to-list ok');
