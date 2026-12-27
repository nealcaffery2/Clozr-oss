// lib/shared-read.ts. Run: npx tsx tools/shared-read.test.ts
import assert from 'node:assert/strict';
import { SHARE_WINDOW_MS, sharedRead } from '../lib/shared-read';

(async () => {
  let reads = 0;
  const waiting: ((v: number) => void)[] = [];
  const slow = () => { reads += 1; return new Promise<number>((r) => { waiting.push(r); }); };

  // Two asks at the same moment: one read, both get its answer.
  const a = sharedRead('k', slow, 1000);
  const b = sharedRead('k', slow, 1000 + SHARE_WINDOW_MS - 1);
  assert.equal(reads, 1);
  // A later ask while the first is still on its way reads again: it may be about a newer change.
  const c = sharedRead('k', slow, 1000 + SHARE_WINDOW_MS);
  assert.equal(reads, 2);
  // Another key never shares.
  void sharedRead('other', slow, 1000);
  assert.equal(reads, 3);
  assert.equal(a, b);
  waiting.forEach((done, i) => done(i));
  assert.equal(await a, 0);
  assert.equal(await c, 1);

  // Once a read has landed, the next ask reads again even inside the window.
  let n = 0;
  const quick = () => Promise.resolve(++n);
  assert.equal(await sharedRead('q', quick, 5000), 1);
  assert.equal(await sharedRead('q', quick, 5001), 2);

  // A failed read is not kept either.
  await assert.rejects(sharedRead('f', () => Promise.reject(new Error('down')), 9000));
  assert.equal(await sharedRead('f', () => Promise.resolve('up'), 9001), 'up');

  console.log('shared-read ok');
})();
