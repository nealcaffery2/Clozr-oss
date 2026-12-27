// Softphone reliability. Run: npx tsx tools/softphone-reliability.test.ts
import { REREGISTER_CHECK_MS, REREGISTER_TRIES, SELLER_MUTE_CAP_MS, callNudge, cancelledDial, needsReregister, sellerAnsweredEvent, refusalText, reregisterRetryMs, tokenRetryMs } from '../lib/softphone';
import { TALKR_TIMEOUT_MS, TalkrError, talkr } from '../lib/talkr';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

async function main() {
  // The stream's nudge to re-read a call the moment it changes.
  eq('nudge: this call', callNudge({ type: 'call.updated', data: { callId: 'c1', status: 'answered' } }, 'c1'), true);
  eq('nudge: id under data, snake_case', callNudge({ type: 'call.updated', data: { data: { call_id: 'c1' } } }, 'c1'), true);
  eq('nudge: another call', callNudge({ type: 'call.updated', data: { callId: 'c2' } }, 'c1'), false);
  eq('nudge: another event type', callNudge({ type: 'session.updated', data: { callId: 'c1' } }, 'c1'), false);
  eq('nudge: no call being watched', callNudge({ type: 'call.updated', data: { callId: 'c1' } }, null), false);
  eq('nudge: unreadable body', callNudge({ type: 'call.updated', data: null }, 'c1'), false);
  eq('mute cap is 8 s', SELLER_MUTE_CAP_MS, 8000);

  // The stream naming the seller's leg as answered opens the ear with no read.
  const answered = (data: Record<string, unknown> | null) => ({ type: 'call.answered', data });
  eq('answered: the customer leg of this call', sellerAnsweredEvent(answered({ type: 'call.answered', orgId: 'o', userId: 'u', callId: 'c1', leg: 'customer' }), 'c1'), true);
  eq('answered: under the bus envelope', sellerAnsweredEvent(answered({ data: { call_id: 'c1', leg: 'customer' } }), 'c1'), true);
  eq('answered: the agent leg is the rep', sellerAnsweredEvent(answered({ callId: 'c1', leg: 'agent' }), 'c1'), false);
  eq('answered: another call', sellerAnsweredEvent(answered({ callId: 'c2', leg: 'customer' }), 'c1'), false);
  eq('answered: no leg named', sellerAnsweredEvent(answered({ callId: 'c1' }), 'c1'), false);
  eq('answered: call.updated is only a nudge', sellerAnsweredEvent({ type: 'call.updated', data: { callId: 'c1', leg: 'customer' } }, 'c1'), false);
  eq('answered: no call being watched', sellerAnsweredEvent(answered({ callId: 'c1', leg: 'customer' }), null), false);
  eq('answered: unreadable body', sellerAnsweredEvent(answered(null), 'c1'), false);
  eq('answered: not a nudge to re-read', callNudge(answered({ callId: 'c1', leg: 'agent' }), 'c1'), false);

  // A request Talkr never answers fails instead of hanging.
  const realFetch = globalThis.fetch;
  let signal: AbortSignal | null | undefined;
  const caught = async (fn: () => Promise<unknown>) => fn().then(() => null, (e: unknown) => e);
  globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
    signal = init?.signal;
    throw new DOMException('signal timed out', 'TimeoutError');
  }) as typeof fetch;
  const slow = await caught(() => talkr.call('c1'));
  eq('timeout: request carries a signal', signal instanceof AbortSignal, true);
  eq('timeout: a TalkrError the dial path reads', slow instanceof TalkrError && [slow.status, slow.code], [0, 'timeout']);
  eq('timeout: words for the rep', refusalText(slow), 'Talkr took too long to answer. Try again.');
  globalThis.fetch = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
  const down = await caught(() => talkr.call('c1'));
  eq('offline is still unreachable', down instanceof TalkrError && down.code, 'unreachable');
  // The body stalls after the headers.
  globalThis.fetch = (async () => ({ ok: true, status: 200, json: async () => { throw new DOMException('signal timed out', 'TimeoutError'); } })) as unknown as typeof fetch;
  const stalled = await caught(() => talkr.call('c1'));
  eq('timeout: stalled body', stalled instanceof TalkrError && stalled.code, 'timeout');
  globalThis.fetch = realFetch;
  eq('timeout is 8 s', TALKR_TIMEOUT_MS, 8000);

  // The 30 s registration check.
  eq('reregister: holder with a dead registration', needsReregister({ holding: true, registered: false, busy: false }), true);
  eq('reregister: still registered', needsReregister({ holding: true, registered: true, busy: false }), false);
  eq('reregister: never under a call', needsReregister({ holding: true, registered: false, busy: true }), false);
  eq('reregister: another tab has the phone', needsReregister({ holding: false, registered: false, busy: false }), false);
  eq('reregister: every 30 s', REREGISTER_CHECK_MS, 30000);
  // One failed try is not the end: 2 s, 5 s, then the error state.
  eq('reregister: three tries', REREGISTER_TRIES, 3);
  eq('reregister: waits between tries, then stops', [1, 2, 3, 4].map(reregisterRetryMs), [2000, 5000, null, null]);
  eq('reregister: never a zero wait', reregisterRetryMs(0), 2000);
  eq('reregister: the waits fit inside one check interval', (reregisterRetryMs(1) ?? 0) + (reregisterRetryMs(2) ?? 0) < REREGISTER_CHECK_MS, true);

  // A failed credential refresh is asked again, backing off.
  eq('token retry backoff', [1, 2, 3, 4, 5, 6, 20].map(tokenRetryMs), [15000, 30000, 60000, 120000, 240000, 300000, 300000]);
  eq('token retry: never zero', tokenRetryMs(0), 15000);

  // End pressed while the call was being created.
  eq('cancelled hand-dial: hung up on Talkr, wrap-up keeps the call', cancelledDial(false), { hangup: true, keepCall: true, phase: 'wrapup' });
  eq('cancelled batch line: idle, no call', cancelledDial(true), { hangup: false, keepCall: false, phase: 'idle' });
  eq('never a wrap-up with no call', [true, false].some((b) => { const e = cancelledDial(b); return e.phase === 'wrapup' && !e.keepCall; }), false);

  if (failed) { console.error(`${failed} failed`); process.exit(1); }
}
void main();
