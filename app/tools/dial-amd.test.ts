// Answering machines on a browser-placed session call: the machine verdict
// read off Talkr's stream, and what the session does with it.
// Run: npx tsx tools/dial-amd.test.ts
import assert from 'node:assert/strict';
import { MACHINE_HANGUP_EVENT, MIN_TALK_MS, VM_DROPPED_EVENT, afterVmDrop, isMachineAnsweredBy, lineEvent, lineFromLabel, lineStateFromReport, lineStateLabel, machineFromEvent, nextLineState, onMachine, sessionCallNeedsWrapUp } from '../lib/power-dialer';

// ---- a wrap-up is for a call the rep talked on (2026-11-24: a voicemail Talkr
// pulled off the line after one second opened a wrap-up and a call summary)
assert.equal(sessionCallNeedsWrapUp({ liveMs: 1_000 }), false, 'a second on the line is not a conversation');
assert.equal(sessionCallNeedsWrapUp({ liveMs: 0 }), false, 'never put on with anyone');
assert.equal(sessionCallNeedsWrapUp({ liveMs: MIN_TALK_MS - 1 }), false);
assert.equal(sessionCallNeedsWrapUp({ liveMs: MIN_TALK_MS }), true, 'a real call, verdict not known yet');
assert.equal(sessionCallNeedsWrapUp({ liveMs: 45_000, answeredBy: null }), true, 'a person');
assert.equal(sessionCallNeedsWrapUp({ liveMs: 45_000, answeredBy: 'human' }), true);
assert.equal(sessionCallNeedsWrapUp({ liveMs: 6_000, answeredBy: 'machine_start' }), false, 'a machine Talkr took off the line');
assert.equal(sessionCallNeedsWrapUp({ liveMs: 9_000, answeredBy: 'machine_rep' }), false, 'the rep called it a machine');
assert.equal(sessionCallNeedsWrapUp({ liveMs: 9_000, abandoned: true }), false, 'heard the recording, never the rep');

// ---- the panel from Talkr's own account of the batch, for when the stream dropped it
assert.equal(lineStateFromReport({ id: 'a', status: 'in_progress', answered_by: null, abandoned: false, winner: true }), 'talking');
assert.equal(lineStateFromReport({ id: 'a', status: 'in_progress', answered_by: null, abandoned: false, winner: false }), 'ringing', 'answered, not this rep\'s call');
assert.equal(lineStateFromReport({ id: 'a', status: 'in_progress', answered_by: 'machine_start', abandoned: false, winner: true }), 'machine');
assert.equal(lineStateFromReport({ id: 'a', status: 'completed', answered_by: 'machine_start', abandoned: false, winner: true }), 'machine');
assert.equal(lineStateFromReport({ id: 'a', status: 'completed', answered_by: null, abandoned: true, winner: false }), 'abandoned');
assert.equal(lineStateFromReport({ id: 'a', status: 'canceled', answered_by: null, abandoned: false, winner: false }), 'canceled');
assert.equal(lineStateFromReport({ id: 'a', status: 'ringing', answered_by: null, abandoned: false, winner: false }), 'ringing');

// ---- Talkr's verdicts
assert.equal(isMachineAnsweredBy('machine_end_beep'), true);
assert.equal(isMachineAnsweredBy('machine_start'), true);
assert.equal(isMachineAnsweredBy('fax'), true);
assert.equal(isMachineAnsweredBy('machine'), true, 'Telnyx plain verdict');
assert.equal(isMachineAnsweredBy('human'), false);
assert.equal(isMachineAnsweredBy('unknown'), false);
assert.equal(isMachineAnsweredBy(null), false);

// ---- reading the stream
const live = 'call-1';
assert.equal(machineFromEvent({ type: 'call.updated', data: { callId: live, status: 'answered', answeredBy: 'machine_end_beep' } }, live), 'machine_end_beep', 'answeredBy beside status on call.updated');
assert.equal(machineFromEvent({ type: 'call.amd', data: { callId: live, answeredBy: 'machine_start' } }, live), 'machine_start', 'a dedicated call.amd event');
assert.equal(machineFromEvent({ type: 'call.updated', data: { data: { call_id: live, amdResult: 'machine_end_silence' } } }, live), 'machine_end_silence', 'under data, snake_case, raw.amdResult spelling');
assert.equal(machineFromEvent({ type: 'call.updated', data: { callId: live, status: 'answered', answeredBy: 'human' } }, live), null, 'a person is not a machine');
assert.equal(machineFromEvent({ type: 'call.updated', data: { callId: live, status: 'answered' } }, live), null, 'no verdict, no machine');
assert.equal(machineFromEvent({ type: 'call.updated', data: { callId: 'call-2', answeredBy: 'machine_end_beep' } }, live), null, "a teammate's machine is not ours");
assert.equal(machineFromEvent({ type: 'call.updated', data: { callId: live, answeredBy: 'machine_end_beep' } }, null), null, 'no live call, nothing to act on');
assert.equal(machineFromEvent({ type: 'message.received', data: { callId: live, answeredBy: 'machine_end_beep' } }, live), null, 'only call events');
assert.equal(machineFromEvent({ type: 'call.updated', data: null }, live), null, 'an unreadable body');

// ---- the transitions: machine -> drop -> advance; machine, no clip -> hang up -> advance
assert.equal(onMachine({ running: true, clipId: 7 }), 'drop', 'a clip picked in the setup sheet drops');
assert.equal(onMachine({ running: true, clipId: null }), 'hangup', 'no clip: hang up and move on');
assert.equal(onMachine({ running: false, clipId: 7 }), 'none', 'outside a session the rep decides');
assert.equal(onMachine({ running: false, clipId: null }), 'none');
// The drop ends in clozr-vm-dropped and the hang-up in clozr-machine-hangup
// (lib/softphone.ts); both move a power or predictive session on.
assert.notEqual(VM_DROPPED_EVENT, MACHINE_HANGUP_EVENT);
assert.equal(afterVmDrop('power', true).advance, true, 'power dials on after a machine the session handled');
assert.equal(afterVmDrop('power').advance, false, 'a Drop VM tap in power still waits for Next');
assert.equal(afterVmDrop('predictive').advance, true);
assert.equal(afterVmDrop(null).advance, false, 'no session, no next call');



// ---- the lines panel: each parallel line read off the stream
assert.deepEqual(lineEvent({ type: 'call.updated', data: { callId: 'c1', status: 'ringing' } }), { callId: 'c1', state: 'ringing' });
assert.deepEqual(lineEvent({ type: 'call.updated', data: { data: { call_id: 'c1', status: 'in_progress' } } }), { callId: 'c1', state: 'talking' }, 'under data, snake_case');
assert.deepEqual(lineEvent({ type: 'session.updated', data: { sessionId: 's1', event: 'amd', callId: 'c2' } }), { callId: 'c2', state: 'machine' });
assert.deepEqual(lineEvent({ type: 'session.updated', data: { sessionId: 's1', event: 'abandoned', callId: 'c3' } }), { callId: 'c3', state: 'abandoned' });
assert.deepEqual(lineEvent({ type: 'session.updated', data: { sessionId: 's1', event: 'bridged', callId: 'c4' } }), { callId: 'c4', state: 'talking' }, 'the bridged line is the one the rep is on');
assert.equal(lineEvent({ type: 'session.updated', data: { sessionId: 's1', event: 'dialed', callIds: ['c1'] } }), null, 'a batch event names no single line');
assert.equal(lineEvent({ type: 'call.updated', data: { callId: 'c1', status: 'something_new' } }), null, 'an unknown status leaves the line alone');
assert.equal(lineEvent({ type: 'message.received', data: { callId: 'c1' } }), null);
assert.equal(nextLineState('machine', 'done'), 'machine', 'the hang-up after a machine keeps the machine verdict');
assert.equal(nextLineState('abandoned', 'done'), 'abandoned');
assert.equal(nextLineState('ringing', 'talking'), 'talking');
assert.equal(lineStateLabel('abandoned', true), 'Answered while you were busy, heard your recording');
assert.equal(lineStateLabel('machine', false), 'Machine, hung up');
console.log('dial-amd: ok');

// ---- power and predictive are both multi-line on Talkr; what the rep sees
{
  const { dialModeOf, dialModeLabel, isListCampaign, listCampaignName } = await import('../lib/power-dialer');
  assert.equal(dialModeOf('power', 'parallel'), 'power', 'what the rep picked wins over Talkr parallel');
  assert.equal(dialModeOf(null, 'parallel'), 'power', 'an adopted parallel session waits for Next');
  assert.equal(dialModeOf(null, 'progressive'), 'predictive');
  assert.equal(dialModeLabel('power', 3), 'Power · 3 lines');
  assert.equal(dialModeLabel('predictive', 1), 'Predictive · 1 line');
  assert.equal(isListCampaign(listCampaignName('Call queue')), true);
  assert.equal(isListCampaign('Cold leads Q4'), false);
}

// ---- which line a call went out on
{
  const org = [{ phone_e164: '+18645558051', label: 'Alex · Upstate SC' }, { phone_e164: '+12105558073', label: null }];
  const fmt = (s: string) => `(${s.slice(2, 5)}) ${s.slice(5, 8)}-${s.slice(8)}`;
  assert.equal(lineFromLabel('+18645558051', org, fmt), 'Alex · Upstate SC · (864) 555-8051', 'labelled line');
  assert.equal(lineFromLabel('+12105558073', org, fmt), '(210) 555-8073', 'a line with no label is just the number');
  assert.equal(lineFromLabel('+13145550100', org, fmt), '(314) 555-0100', 'a number the org does not list is shown as it came');
  assert.equal(lineFromLabel(null, org, fmt), null);
}

// ---- a buyer queued from a deal: the pitch script reads that house (2026-11-24:
// the dialer rang buyers queued from a deal and showed nothing about the house)
{
  const { mergeFieldsFor } = await import('../lib/script-doc');
  const buyer = {
    kind: 'buyer' as const, name: 'Phu Vo', stage: 'Active', phone: '+17135550100', address: 'Houston',
    facts: [['On deal', '9 Other St (Closed)'], ['Latest offer', '$90,000']] as Array<[string, string]>, openTasks: [], open: () => undefined,
  };
  assert.equal(mergeFieldsFor(buyer, {}).deal_property, '9 Other St', 'no pitch: the deal they are on');
  const pitch = { dealId: 'd7', address: '418 Mesa Ridge, San Antonio, TX 78201', price: '$185,000', arv: '$260,000', rehab: '$40,000', bedsBaths: '3bd/2ba', sqft: '1,640', year: '1978', type: 'Single family', condition: 'Needs work', stage: 'Ready To Market', photo: '', link: '', open: () => undefined };
  const v = mergeFieldsFor({ ...buyer, pitch }, {});
  assert.equal(v.deal_property, '418 Mesa Ridge, San Antonio, TX 78201');
  assert.equal(v.asking, '$185,000', 'our price, not their last offer on another house');
  assert.equal(v.arv, '$260,000');
  assert.equal(v.beds_baths, '3bd/2ba');
  assert.equal(v.condition, 'Needs work');
}

// ---- two reps, one buyer: who is left off a call queue, and the sentence that says so
{
  const { overlapOf } = await import('../lib/buyer-overlap');
  const name = (id: string) => ({ n: 'Alex', t: 'Morgan' } as Record<string, string>)[id] ?? 'A teammate';
  // Alex called 28 of the 128 picked and talked with 8 of them.
  const rows = Array.from({ length: 28 }, (_, i) => ({ buyerId: i + 1, calledBy: 'n', talkedBy: i < 8 ? 'n' : null, whiteFlag: false }));
  const o = overlapOf(rows, 128, name);
  assert.equal(o.held.size, 8);
  assert.deepEqual([...o.held].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(o.line, 'Alex has called 28 of these 128 and talked with 8. Those 8 stay with Alex.');
  // Called, never reached: nobody is held, the rep is still told.
  const rung = overlapOf([{ buyerId: 1, calledBy: 'n', talkedBy: null, whiteFlag: false }], 10, name);
  assert.equal(rung.held.size, 0);
  assert.equal(rung.line, 'Alex has called 1 of these 10.');
  // The white flag list is never held, whoever talked to them.
  const partner = overlapOf([{ buyerId: 7, calledBy: 'n', talkedBy: 'n', whiteFlag: true }], 5, name);
  assert.equal(partner.held.size, 0);
  assert.match(partner.line, /1 buyer on the white flag list kept\.$/);
  // Nobody else has called any of them: nothing to say.
  assert.equal(overlapOf([], 40, name).line, '');
  // Two reps each talked to some.
  const two = overlapOf([
    { buyerId: 1, calledBy: 'n', talkedBy: 'n', whiteFlag: false },
    { buyerId: 2, calledBy: 't', talkedBy: 't', whiteFlag: false },
    { buyerId: 3, calledBy: 't', talkedBy: null, whiteFlag: false },
  ], 9, name);
  assert.equal(two.held.size, 2);
  assert.match(two.line, /2 buyers left off: they stay with whoever talked to them\.$/);
}
