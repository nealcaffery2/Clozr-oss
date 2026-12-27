import assert from 'node:assert/strict';
import { HANGUP_ARM_MS, deskKeyFor } from '../lib/power-dialer';

// The Dialer's key map (lib/power-dialer.ts deskKeyFor).
type Ctx = Parameters<typeof deskKeyFor>[1];
const idle: Ctx = { session: false, live: false, dialer: true, armedAt: null, now: 10_000 };
const live: Ctx = { ...idle, live: true };
const key = (k: string, ctx: Ctx, extra: Partial<Parameters<typeof deskKeyFor>[0]> = {}) =>
  deskKeyFor({ key: k, metaKey: false, ctrlKey: false, altKey: false, target: { tagName: 'DIV' }, ...extra }, ctx)?.action ?? null;

// The call controls, on a live call.
for (const [k, a] of [['m', 'mute'], ['H', 'hold'], ['k', 'keypad'], ['a', 'add'], ['t', 'transfer'], ['c', 'conference'], ['v', 'drop']] as const) assert.equal(key(k, live), a, k);
assert.deepEqual(deskKeyFor({ key: '3', metaKey: false, ctrlKey: false, altKey: false, target: null }, live), { action: 'stage', stage: 3 });
assert.equal(key('7', live), null);

// Nobody on the line: the call keys are nobody's, K stays the script's, digits stay the dial box's.
for (const k of ['m', 'h', 'k', 'a', 't', 'c', 'v', 'e', '1', 'd']) assert.equal(key(k, idle), null, k);
assert.equal(key('Enter', idle), 'call');
assert.equal(key('Enter', live), null, 'Enter never dials over a live call');
assert.equal(key('r', idle), 'notes');
assert.equal(key('/', idle), 'search');
assert.equal(key('?', idle), 'help');

// Hang up needs the second E inside the window; one press only arms.
assert.equal(key('e', live), 'hangup-arm');
assert.equal(key('e', { ...live, armedAt: 10_000 - HANGUP_ARM_MS }), 'hangup');
assert.equal(key('e', { ...live, armedAt: 10_000 - HANGUP_ARM_MS - 1 }), 'hangup-arm', 'too late: arms again');

// A session keeps N P E M D exactly: E is the session's End, never a hang up; D drops, V too.
const sess: Ctx = { ...live, session: true };
assert.equal(key('n', sess), 'next');
assert.equal(key('p', sess), 'pause');
assert.equal(key('e', sess), 'end');
assert.equal(key('e', { ...sess, armedAt: 9_999 }), 'end');
assert.equal(key('m', sess), 'mute');
assert.equal(key('d', sess), 'drop');
assert.equal(key('v', sess), 'drop');
assert.equal(key('m', { ...sess, live: false }), null, 'mute and drop need a call');
assert.equal(key('d', live), null, 'D is the session key; V drops everywhere');

// Never while typing, with a modifier, or on key repeat.
assert.equal(key('m', live, { target: { tagName: 'TEXTAREA' } }), null);
assert.equal(key('m', live, { target: { isContentEditable: true } }), null);
assert.equal(key('m', live, { ctrlKey: true }), null);
assert.equal(key('m', live, { metaKey: true }), null);
assert.equal(key('m', live, { altKey: true }), null);
assert.equal(key('e', { ...live, armedAt: 9_999 }, { repeat: true }), null, 'a held E is not the second press');

// Off the Dialer: only a live call (the footer bar, the pop-up) has keys, and not the Dialer-only ones.
const away: Ctx = { ...live, dialer: false };
assert.equal(key('m', away), 'mute');
assert.equal(key('r', away), null);
assert.equal(key('?', away), 'help');
assert.equal(key('?', { ...idle, dialer: false }), null);
assert.equal(key('m', { ...idle, dialer: false }), null);

console.log('desk-keys: ok');
