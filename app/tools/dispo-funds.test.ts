// Telnyx balance for a dispo blast: segment counts, the cost, a pause when
// the send is refused, a resume that does not touch a sent row, and the rule
// that a 'sending' row is never put back on the queue.
// Run with:  npx tsx tools/dispo-funds.test.ts
import {
  DEFAULT_RATES, FUNDS_HOLD, FUNDS_REASON, UNKNOWN_SEND,
  blastCost, bufferFrom, classifySend, createBalanceCache, fillAverage, floorFrom,
  isInsufficientBalance, moneyEnv, ratesFrom, reapSending, resumePlan, rowAfter,
  shouldPauseForBalance, smsParts,
} from '../lib/dispo-funds';
import { campaignCostLines } from '../lib/dispo-plan';
import { smsSegments } from '../components/dispo-campaign/logic';

let failed = 0;
function eq(name: string, got: unknown, want: unknown) {
  const g = JSON.stringify(got);
  const w = JSON.stringify(want);
  if (g !== w) { console.log(`FAIL  ${name}\n      got  ${g}\n      want ${w}`); failed++; }
  else console.log(`PASS  ${name}`);
}

// ---- segments: GSM-7 160/153, UCS-2 70/67, extension chars count twice
eq('empty', smsParts(''), 0);
eq('gsm fits 160', smsParts('a'.repeat(160)), 1);
eq('gsm 161 is two parts at 153', smsParts('a'.repeat(161)), 2);
eq('gsm 306 is two', smsParts('a'.repeat(306)), 2);
eq('gsm 307 is three', smsParts('a'.repeat(307)), 3);
eq('ucs fits 70', smsParts('ą'.repeat(70)), 1);
eq('ucs 71 is two parts at 67', smsParts('ą'.repeat(71)), 2);
eq('extension char counts twice', smsParts('{'.repeat(80)), 1);
eq('81 extension chars spill', smsParts('{'.repeat(81)), 2);
eq('composer uses the same counter', smsSegments('a'.repeat(161)), 2);

// A merge field counts at a typical length, so the encoding and the parts
// see an address, not the token.
const city = 'a'.repeat(150) + ' {{city}}';
eq('token alone is shorter than the average', '{{city}}'.length < fillAverage('{{city}}').length, true);
eq('average city length pushes 150 chars into a second part', smsParts(city), 2);
eq('the raw token still fits in one part', smsParts(city.replace('{{city}}', 'x'.repeat('{{city}}'.length))), 1);
eq('a unicode template stays UCS-2 after the fill', smsParts('ą' + 'a'.repeat(60) + '{{address}}'), 2);
eq('unknown field uses eight characters', fillAverage('{{not_a_field}}'), 'm'.repeat(8));

// ---- cost: $0.004 a part + $0.004 carrier, MMS $0.015 a message, RVM its own rate
const ten = blastCost([{ channel: 'sms', body: 'a'.repeat(161), count: 10 }]);
eq('10 buyers, 2 parts, $0.008 a part', ten, {
  sms: 0.16, mms: 0, rvm: 0, total: 0.16, smsParts: 20, mmsMessages: 0, rvmDrops: 0,
});
const photo = blastCost([{ channel: 'sms', body: 'hi', media: true, count: 4 }], DEFAULT_RATES);
eq('mms is $0.015 plus the carrier fee on its parts', photo.mms, 0.08);
eq('mms is not also billed as sms', photo.sms, 0);
const mixed = blastCost([
  { channel: 'sms', body: 'a'.repeat(10), count: 2 },
  { channel: 'sms', body: 'photo', media: true },
  { channel: 'rvm', count: 3 },
  { channel: 'email', body: 'not telnyx' },
], { ...DEFAULT_RATES, rvmPerDrop: 0.02 });
eq('sms subtotal', mixed.sms, 0.02);
eq('mms subtotal', mixed.mms, 0.02);
eq('rvm subtotal', mixed.rvm, 0.06);
eq('grand total', mixed.total, 0.1);
eq('email is not on the bill', mixed.smsParts, 2);

const rates = ratesFrom({ TELNYX_CARRIER_FEE: '0.01', TELNYX_RVM_RATE: '0.03' });
eq('carrier fee and rvm rate are configurable', rates, { smsPerPart: 0.004, mmsPerMessage: 0.015, carrierPerPart: 0.01, rvmPerDrop: 0.03 });
eq('a workspace drop price wins', ratesFrom({ TELNYX_RVM_RATE: '0.03' }, 0.05).rvmPerDrop, 0.05);
eq('a bad env falls back', moneyEnv('nope', 5), 5);
eq('floor default', floorFrom({}), 5);
eq('buffer default', bufferFrom({ get: () => undefined }), 2);

// The plan's eligible rows, after exclusions, are what the composer prices.
const lines = campaignCostLines([
  { messages: [{ channel: 'sms', body: 'hi', media_urls: [] }, { channel: 'email', body: 'mail', media_urls: [] }] },
  { messages: [{ channel: 'sms', body: 'photo', media_urls: ['https://x'] }] },
], 2);
eq('plan lines drop email and add the voicemail drops', lines.map((l) => l.channel), ['sms', 'sms', 'rvm', 'rvm']);

// ---- pause when Telnyx says the balance cannot cover the send
eq('402 is insufficient', isInsufficientBalance(402, {}), true);
eq('telnyx detail is insufficient', isInsufficientBalance(422, { errors: [{ title: 'Insufficient Funds', detail: 'Account balance is too low' }] }), true);
eq('a cap is not a funds error', isInsufficientBalance(422, { error: 'number_protected' }), false);
eq('a dropped connection is unknown, not a pause', classifySend(0, {}, true), 'unknown');
eq('the refused row goes back to queued', rowAfter('pause', { status: 'sending', providerId: null }), { status: 'queued', last_error: FUNDS_HOLD });
eq('a sent row is not rewritten on a funds error', rowAfter('pause', { status: 'sent', providerId: 'msg-1' }), 'leave');
eq('a delivered row is not rewritten', rowAfter('pause', { status: 'delivered', providerId: 'msg-2' }), 'leave');
eq('a provider id blocks a rewrite even if the status lagged', rowAfter('pause', { status: 'sending', providerId: 'msg-3' }), 'leave');
eq('balance under the floor pauses', shouldPauseForBalance(4.99, 5), true);
eq('balance on the floor does not', shouldPauseForBalance(5, 5), false);
eq('a failed balance read does not pause', shouldPauseForBalance(null, 5), false);

const cache = createBalanceCache(60_000);
eq('cache miss', cache.read(1_000), undefined);
cache.write(1_000, 12.5);
eq('cache hit inside a minute', cache.read(30_000), 12.5);
eq('cache expires', cache.read(61_000), undefined);

// ---- resume: only a funds pause, and never a row we already sent or do not know
const queued = (id: number, extra: Partial<{ status: string; providerId: string | null; channel: string; body: string; media: boolean }> = {}) => ({
  id, campaignId: 7, channel: 'sms', status: 'queued', providerId: null, body: 'hi', media: false, ...extra,
});
const base = {
  available: 20, buffer: 2, floor: 5,
  campaigns: [
    { id: 7, status: 'paused', pauseReason: FUNDS_REASON },
    { id: 8, status: 'paused', pauseReason: null },
    { id: 9, status: 'cancelled', pauseReason: FUNDS_REASON },
    { id: 10, status: 'running', pauseReason: null },
  ],
  messages: [
    queued(1),
    queued(2, { status: 'sent', providerId: 'a' }),
    queued(3, { status: 'delivered', providerId: 'b' }),
    queued(4, { status: 'sending', providerId: null }),
    queued(5, { status: 'queued', providerId: 'already' }),
    { ...queued(6), campaignId: 8 },
  ],
};
const plan = resumePlan(base);
eq('only the funds pause resumes', plan.resume, [7]);
eq('sent, delivered, sending and a provider id are left alone', plan.leave.sort((a, b) => a - b), [2, 3, 4, 5]);
eq('resume is campaign ids, not message ids', plan.resume.includes(1), false);
eq('a manual pause is not resumed', plan.resume.includes(8), false);
eq('a cancel is not resumed', plan.resume.includes(9), false);

// The queued text is one part at $0.008. Balance must clear that plus the buffer, and the floor.
const tightInput = {
  ...base,
  available: 2.5,
  campaigns: [{ id: 7, status: 'paused', pauseReason: FUNDS_REASON }],
  messages: [queued(1, { body: 'a'.repeat(200) })],
};
eq('under the floor stays paused even if the remainder is small', resumePlan(tightInput).resume, []);
const covered = resumePlan({ ...tightInput, available: 6 });
eq('above the remainder, the buffer and the floor resumes', covered.resume, [7]);
eq('the sent rows are still not a retry list', covered.leave, []);

const unknownOnly = resumePlan({
  available: 0.5, buffer: 2, floor: 5,
  campaigns: [{ id: 7, status: 'paused', pauseReason: FUNDS_REASON }],
  messages: [queued(4, { status: 'sending' })],
});
eq('a sending row is not priced as something to send again', unknownOnly.resume, [7]);
eq('and it stays on the leave list', unknownOnly.leave, [4]);

// ---- 'sending' is failed, never queued
eq('reap a sending row', reapSending('sending'), { status: 'failed', last_error: UNKNOWN_SEND });
eq('reap does not touch a queued row', reapSending('queued'), null);
eq('an unknown outcome is failed, not queued', rowAfter('unknown', { status: 'sending', providerId: null }), { status: 'failed', last_error: UNKNOWN_SEND });
eq('unknown does not retry a row that already has a provider id', rowAfter('unknown', { status: 'sending', providerId: 'msg-9' }), 'leave');

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
