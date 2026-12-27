// Run: npx tsx tools/bell-sound.test.ts
import { bellNotifEvent, bellSoundDedupeKey, shouldPlayBellSound } from '../lib/bell-sound';

const eq = (label: string, got: unknown, want: unknown) => {
  if (got !== want) throw new Error(`${label}: got ${String(got)} want ${String(want)}`);
};

eq('sms', bellNotifEvent({ cat: 'SMS', text: 'x', link: { screen: 'person', id: 's1', tab: 'Texts' } }), 'sms');
eq('missed', bellNotifEvent({ cat: 'Call', text: 'Missed call', link: { screen: 'person', id: 's1', tab: 'Calls' } }), 'missed');
eq('vm', bellNotifEvent({ cat: 'Call', text: 'voicemail', link: { screen: 'person', id: 's1' } }), 'voicemail');
eq('dedupe phone', bellSoundDedupeKey({ id: 'bell-sms-a', cat: 'SMS', phone: '+12105550100' }, 'sms'), 'sms:2105550100');


eq('ordinary inbound SMS chimes', shouldPlayBellSound({ cat: 'SMS', tone: null }), true);
eq('database SMS chimes', shouldPlayBellSound({ cat: 'inbound_sms', tone: null }), true);
eq('opt-out remains quiet', shouldPlayBellSound({ cat: 'SMS', tone: 'bad' }), false);
eq('automatic reply remains quiet', shouldPlayBellSound({ cat: 'SMS', tone: 'auto' }), false);
eq('ordinary email retains its existing rule', shouldPlayBellSound({ cat: 'Email reply', tone: null }), false);

console.log('bell-sound ok');
