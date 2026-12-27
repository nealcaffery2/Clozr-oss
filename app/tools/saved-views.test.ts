// npx tsx tools/saved-views.test.ts
// record_type scoping (V-B): a view is defined by what it filters, so People
// and Buyers share one view set while Deals and Property search stay separate.
import assert from 'node:assert/strict';
import { recordTypeOf, screensOf } from '../lib/saved-views.ts';

// People (sellers) and Buyers are both the 'contact' surface.
assert.equal(recordTypeOf('people'), 'contact');
assert.equal(recordTypeOf('buyers'), 'contact');
assert.equal(recordTypeOf('people'), recordTypeOf('buyers'), 'People and Buyers share a record type');
assert.equal(recordTypeOf('deals'), 'deal');
assert.equal(recordTypeOf('property-search'), 'property-search');

// The read scopes by the screens that make up the record type (so sharing
// works off the existing `screen` column, before 579 backfills config).
assert.deepEqual([...screensOf('contact')].sort(), ['buyers', 'people']);
assert.deepEqual(screensOf('deal'), ['deals']);
assert.deepEqual(screensOf('property-search'), ['property-search']);

// A People view and a Buyers view resolve to the same screen-set, so each
// screen's query returns both.
assert.deepEqual(screensOf(recordTypeOf('people')), screensOf(recordTypeOf('buyers')));
// Deals is not pooled with contacts.
assert.ok(!screensOf(recordTypeOf('deals')).includes('people'));

console.log('saved-views ok');
