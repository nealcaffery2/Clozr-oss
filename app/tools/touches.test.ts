// npx tsx tools/touches.test.ts — touch counts from the reads (lib/touches.ts, migrations 474 and 477).
import assert from 'node:assert/strict';
import { touchCell, touchesIn, touchesOf, touchRange, touchShort, touchSummary } from '../lib/touches';

let passed = 0;
let failed = 0;
function test(name: string, fn: () => void) {
  try { fn(); passed++; console.log('PASS ', name); } catch (e) { failed++; console.log('FAIL ', name, '\n  ', (e as Error).message); }
}

test('the array the reads send, in column order', () => {
  assert.deepEqual(touchesOf({ touches: [4, 1, 6, 2, 1, 3] }), { calls: 4, answered: 1, texts: 6, emails: 2, rvms: 1, inbound: 3, total: 13 });
});
test('the columns when a row comes straight from the table', () => {
  assert.equal(touchesOf({ touch_calls: 2, touch_texts: 1 })?.total, 3);
});
test('nothing at all is null, not zeros', () => {
  assert.equal(touchesOf({}), null);
  assert.equal(touchesOf({ touches: [0, 0, 0, 0, 0, 0] }), null);
  assert.equal(touchesOf(null), null);
});
test('replies alone still count, sends total stays 0', () => {
  assert.deepEqual(touchesOf({ touches: [0, 0, 0, 0, 0, 2] }), { calls: 0, answered: 0, texts: 0, emails: 0, rvms: 0, inbound: 2, total: 0 });
});
test('junk and negatives read as 0; picked up never exceeds calls', () => {
  assert.deepEqual(touchesOf({ touches: ['x', 5, -1, null, 2.7, 0] }), { calls: 0, answered: 0, texts: 0, emails: 0, rvms: 2, inbound: 0, total: 2 });
});
test('summary reads in words', () => {
  assert.equal(touchSummary(touchesOf({ touches: [4, 1, 6, 1, 1, 3] })), '4 calls, 1 picked up · 6 texts · 1 email · 1 voicemail drop · 3 replies');
  assert.equal(touchSummary(touchesOf({ touches: [1, 0, 0, 0, 0, 1] })), '1 call · 1 reply');
  assert.equal(touchSummary(null), 'No touches yet');
});
test('cell is the total or a dash', () => {
  assert.equal(touchCell(touchesOf({ touches: [1, 0, 2, 0, 0, 0] })), '3');
  assert.equal(touchCell(null), '—');
});
test('short form for the record rail', () => {
  assert.equal(touchShort(touchesOf({ touches: [6, 3, 9, 2, 1, 5] })), '18 sent · 5 replies');
  assert.equal(touchShort(touchesOf({ touches: [1, 0, 0, 0, 0, 1] })), '1 sent · 1 reply');
  assert.equal(touchShort(null), 'None yet');
});
test('Touches filter ranges', () => {
  assert.deepEqual(touchRange('None'), { min: 0, max: 0 });
  assert.deepEqual(touchRange('16 or more'), { min: 16, max: null });
  assert.equal(touchRange('Any'), null);
  assert.equal(touchesIn(null, 'None'), true);
  assert.equal(touchesIn(touchesOf({ touches: [3, 0, 3, 0, 0, 0] }), '6 to 15'), true);
  assert.equal(touchesIn(touchesOf({ touches: [3, 0, 3, 0, 0, 0] }), '1 to 5'), false);
  // Replies alone are not touches we sent.
  assert.equal(touchesIn(touchesOf({ touches: [0, 0, 0, 0, 0, 4] }), 'None'), true);
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
