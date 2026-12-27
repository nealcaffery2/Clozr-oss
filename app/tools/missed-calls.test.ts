// The one missed-call rule. Run: npx tsx tools/missed-calls.test.ts
import { calledBack, isMissed, isVoicemail, openMisses, type CallLike } from '../lib/missed-calls';
import { isDeleted } from '../lib/inbox-state';
import { bellFromComms } from '../lib/bell-events';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

const call = (o: Partial<CallLike>): CallLike => ({
  id: 'c', kind: 'call', direction: 'inbound', status: 'completed', at: '2026-11-23T15:00:00Z', duration_seconds: null,
  from_number: '+12105550100', to_number: '+12105550199', has_recording: false, user_name: null, ...o,
});

eq('rang out, completed with no talk time', isMissed(call({})), true);
eq('no_answer', isMissed(call({ status: 'no_answer' })), true);
eq('answered', isMissed(call({ duration_seconds: 42, user_name: 'Sam' })), false);
eq('still ringing is not missed yet', isMissed(call({ status: 'ringing' })), false);
eq('in progress is not missed', isMissed(call({ status: 'in_progress' })), false);
eq('outbound never missed', isMissed(call({ direction: 'outbound', status: 'no_answer' })), false);
eq('voicemail with recording length still missed', isMissed(call({ has_recording: true, duration_seconds: 31 })), true);
eq('voicemail', isVoicemail(call({ has_recording: true })), true);
eq('a recorded answered call is not voicemail', isVoicemail(call({ has_recording: true, user_name: 'Sam', duration_seconds: 60 })), false);
eq('a text is not a call', isMissed(call({ kind: 'sms' })), false);

const list = [
  call({ id: 'm1', at: '2026-11-23T15:00:00Z' }),
  // Called them back after m1.
  call({ id: 'o1', direction: 'outbound', status: 'no_answer', at: '2026-11-23T15:05:00Z', from_number: '+12105550199', to_number: '(210) 555-0100' }),
  // A different caller, never called back.
  call({ id: 'm2', from_number: '+12105550111', at: '2026-11-23T15:10:00Z' }),
  // Same first caller rang again after the call back: open again.
  call({ id: 'm3', at: '2026-11-23T15:20:00Z', has_recording: true }),
];
eq('called back', [...calledBack(list)], ['m1']);
eq('open misses', [...openMisses(list)], ['m2', 'm3']);
eq('an answered call from them handles an older miss', [...calledBack([call({ id: 'a', at: '2026-11-23T15:00:00Z' }), call({ id: 'b', at: '2026-11-23T16:00:00Z', duration_seconds: 90, user_name: 'Sam' })])], ['a']);

eq('deleted', isDeleted({ seen_at: null, pinned_at: null, cleared_at: null, data: { deleted: true } }), true);
eq('not deleted', isDeleted({ seen_at: null, pinned_at: null, cleared_at: '2026-11-23T15:00:00Z' }), false);
eq('no state', isDeleted(undefined), false);

// The bell row carries the Talkr call, so it opens that call in the Inbox.
const bell = bellFromComms([
  { id: 'k1', channel: 'voicemail', dir: 'in', party: 'Kara', time: '9:31 AM', preview: '', ts: 5, personId: 's1', callId: 'tk-1' },
  { id: 'k2', channel: 'call', dir: 'in', party: 'Lee', time: '9:30 AM', preview: '', ts: 6, status: 'no_answer', phone: '+12105550111' },
]);
eq('voicemail bell row opens the call', bell.map((b) => b.call ?? null), [{ id: 'tk-1', voicemail: true }, null]);

if (failed) { console.log(`\n${failed} failed`); process.exit(1); }
console.log('\nall passed');
