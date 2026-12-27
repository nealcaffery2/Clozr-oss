// Silent mode (lib/silent-mode) and the alert speaker (lib/phone-audio).
// Run: npx tsx tools/silent-mode.test.ts
import { SILENT_FOREVER, isSilent, setSilentUntil, silentEnd, silentUntil, silentUntilText } from '../lib/silent-mode';
import { DEFAULT_AUDIO_PREFS, alertDeviceFor, cloudAudioPrefs, mergeAudioPrefs } from '../lib/phone-audio';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

// How long each choice lasts.
const at = (h: number, m = 0) => new Date(2026, 11, 15, h, m);
const afternoon = at(14, 10);
eq('30 minutes', silentEnd('30m', afternoon) - afternoon.getTime(), 30 * 60_000);
eq('1 hour', silentEnd('1h', afternoon) - afternoon.getTime(), 60 * 60_000);
eq('2 hours', silentEnd('2h', afternoon) - afternoon.getTime(), 120 * 60_000);
eq('until 8 AM, in the afternoon, is tomorrow 8 AM', silentEnd('morning', afternoon), new Date(2026, 11, 16, 8).getTime());
eq('until 8 AM, at 6 AM, is today 8 AM', silentEnd('morning', at(6)), at(8).getTime());
eq('until 8 AM, at 8 AM sharp, is tomorrow', silentEnd('morning', at(8)), new Date(2026, 11, 16, 8).getTime());
eq('until turned back on never ends', silentEnd('manual', afternoon), SILENT_FOREVER);

// What the bell panel says.
eq('later today', /^until \d{1,2}:\d{2}/.test(silentUntilText(silentEnd('1h', afternoon), afternoon)), true);
eq('tomorrow', /^until tomorrow /.test(silentUntilText(silentEnd('morning', afternoon), afternoon)), true);
eq('no end', silentUntilText(SILENT_FOREVER, afternoon), 'until you turn it back on');

// On, runs out by itself, and off.
eq('off to start', isSilent(), false);
const end = Date.now() + 60_000;
setSilentUntil(end);
eq('on', isSilent(), true);
eq('says when it ends', silentUntil(), end);
eq('runs out on its own', isSilent(end + 1), false);
eq('reads as off once run out', silentUntil(end + 1), 0);
setSilentUntil(null);
eq('turned off', isSilent(), false);
setSilentUntil(Date.now() - 1);
eq('a time already past is off', isSilent(), false);

// Where alerts play.
const desk = { ...DEFAULT_AUDIO_PREFS, outputDeviceId: 'headset', ringDeviceId: 'speakers' };
eq('never picked: alerts follow the call speaker, as before', alertDeviceFor(desk), 'headset');
eq('picked: the computer speakers', alertDeviceFor({ ...desk, notifyDeviceId: 'speakers' }), 'speakers');
eq('picked system default: null, not the headset', alertDeviceFor({ ...desk, notifyDeviceId: null }), null);
eq('the alert speaker stays off the account row', 'notifyDeviceId' in cloudAudioPrefs({ ...desk, notifyDeviceId: 'speakers' }), false);
eq('sign-in keeps this desk\'s alert speaker', mergeAudioPrefs({ ...desk, notifyDeviceId: 'speakers' }, { ringVolume: 0.5 }).notifyDeviceId, 'speakers');
eq('sign-in leaves an unpicked one unpicked', 'notifyDeviceId' in mergeAudioPrefs(desk, { ringVolume: 0.5 }), false);

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('all passed');
