import assert from 'node:assert/strict';
import { smartCallerPin, type CallerTouch } from '../lib/caller-spin';

// The smart caller ID default (lib/caller-spin.ts smartCallerPin).
const lines = [
  { id: 'main', phone_e164: '+12105550100' },
  { id: 'mine', phone_e164: '+12105550142' },
  { id: 'cold', phone_e164: '+12105550171' },
];
const maria = '+12105550117';
const out = (from: string, at: string, secs: number | null = null): CallerTouch => ({ direction: 'outbound', from_number: from, to_number: maria, at, duration_seconds: secs });

// Never contacted: the rep's setting stands. Local presence rotates (no pin), a dedicated line pins.
assert.deepEqual(smartCallerPin({ dest: maria, lines, touches: [], mode: 'local_presence', defaultLineId: 'mine' }), { pin: null, prior: false, lastLineId: null });
assert.equal(smartCallerPin({ dest: maria, lines, touches: [], mode: 'dedicated', defaultLineId: 'mine' }).pin, 'mine');

// Contacted before: the line that last reached them, whatever the setting, and never a rotation.
const answered = smartCallerPin({ dest: '(210) 555-0117', lines, touches: [out('+12105550142', '2026-11-26T15:00:00Z'), out('+12105550171', '2026-11-25T15:00:00Z', 124)], mode: 'local_presence', defaultLineId: 'mine' });
assert.deepEqual(answered, { pin: 'cold', prior: true, lastLineId: 'cold' }, 'an answered call beats a later unanswered one');
assert.equal(smartCallerPin({ dest: maria, lines, touches: [out('+12105550100', '2026-11-20T15:00:00Z'), out('+12105550142', '2026-11-26T15:00:00Z')], mode: 'local_presence' }).pin, 'mine', 'the latest call out when none was answered');

// They reached us: the line they called is the one they know.
assert.equal(smartCallerPin({ dest: maria, lines, touches: [{ direction: 'inbound', from_number: maria, to_number: '+12105550100', at: '2026-11-26T15:00:00Z' }], mode: 'local_presence', defaultLineId: 'mine' }).pin, 'main');

// Contact on record but no line known (a teammate's call, a line since released): the default line, not local presence.
assert.equal(smartCallerPin({ dest: maria, lines, touches: [], knownContact: true, mode: 'local_presence', defaultLineId: 'mine' }).pin, 'mine');
assert.equal(smartCallerPin({ dest: maria, lines, touches: [out('+19995550000', '2026-11-26T15:00:00Z')], mode: 'local_presence', defaultLineId: null }).pin, 'main', 'no default: the first line, still never local presence');

// Someone else's history does not count.
assert.equal(smartCallerPin({ dest: '+12105550999', lines, touches: [out('+12105550171', '2026-11-25T15:00:00Z', 60)], mode: 'local_presence', defaultLineId: 'mine' }).prior, false);

// The rep's pick for this call wins, local presence included.
assert.equal(smartCallerPin({ dest: maria, lines, touches: [out('+12105550171', '2026-11-25T15:00:00Z', 60)], defaultLineId: 'mine', override: 'main' }).pin, 'main');
assert.equal(smartCallerPin({ dest: maria, lines, touches: [out('+12105550171', '2026-11-25T15:00:00Z', 60)], defaultLineId: 'mine', override: 'local_presence' }).pin, null);

console.log('caller-smart: ok');
