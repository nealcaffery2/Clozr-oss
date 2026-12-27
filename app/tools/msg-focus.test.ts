// Which text a reply notification lands on. Run: npx tsx tools/msg-focus.test.ts
import { pickSmsFocus } from '../lib/msg-focus';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

const m = (id: string, direction: string, body: string, created_at: string) => ({ id, direction, body, created_at });
const thread = [
  m('a', 'inbound', 'Yes', '2026-11-19T15:00:00Z'),
  m('b', 'outbound', 'Great, when can I see it?', '2026-11-19T15:01:00Z'),
  m('c', 'inbound', 'Yes', '2026-11-19T16:00:05Z'),
  m('d', 'inbound', 'Tomorrow at 3 works', '2026-11-19T16:02:00Z'),
];
const id = (x: { id: string } | null) => x?.id ?? null;

eq('the same words, nearest in time', id(pickSmsFocus(thread, { at: '2026-11-19T16:00:00Z', body: 'Yes' })), 'c');
eq('words win over a closer text', id(pickSmsFocus(thread, { at: '2026-11-19T16:01:50Z', body: 'Yes' })), 'c');
eq('no words: the nearest inbound within minutes', id(pickSmsFocus(thread, { at: '2026-11-19T16:02:30Z' })), 'd');
eq('never an outbound', id(pickSmsFocus(thread, { at: '2026-11-19T15:01:00Z', body: 'Great, when can I see it?' })), 'a');
eq('not loaded yet: nothing', id(pickSmsFocus(thread, { at: '2026-11-19T18:00:00Z', body: 'New one' })), null);
eq('a long text matches on its first 200', id(pickSmsFocus([m('e', 'inbound', 'x'.repeat(300), '2026-11-19T16:00:00Z')], { at: '2026-11-19T17:00:00Z', body: 'x'.repeat(200) })), 'e');

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all passed');
