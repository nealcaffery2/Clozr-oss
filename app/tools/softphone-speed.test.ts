// Softphone call-setup speed. Run: npx tsx tools/softphone-speed.test.ts
import { TOKEN_DIAL_MARGIN_MS, dialSkipsTokenWait, dialTimingLine } from '../lib/softphone';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

// A dial starts without waiting for a fresh credential only on a registered phone with one that has life left.
const now = 10_000_000;
const hour = { registered: true, ready: true, holding: true, tokenAt: now - 60_000, ttlSeconds: 3600, now };
eq('token: registered, a minute old, an hour to live', dialSkipsTokenWait(hour), true);
eq('token: not registered waits', dialSkipsTokenWait({ ...hour, registered: false }), false);
eq('token: phone not ready waits', dialSkipsTokenWait({ ...hour, ready: false }), false);
eq('token: another tab may hold the phone, waits', dialSkipsTokenWait({ ...hour, holding: false }), false);
eq('token: never fetched waits', dialSkipsTokenWait({ ...hour, tokenAt: null }), false);
eq('token: just inside the margin', dialSkipsTokenWait({ ...hour, tokenAt: now - (3_600_000 - TOKEN_DIAL_MARGIN_MS - 1) }), true);
eq('token: at the margin waits', dialSkipsTokenWait({ ...hour, tokenAt: now - (3_600_000 - TOKEN_DIAL_MARGIN_MS) }), false);
eq('token: expired waits', dialSkipsTokenWait({ ...hour, tokenAt: now - 4_000_000 }), false);
eq('token: a clock that went backwards waits', dialSkipsTokenWait({ ...hour, tokenAt: now + 5_000 }), false);
eq('token: a life shorter than the margin always waits', dialSkipsTokenWait({ ...hour, tokenAt: now, ttlSeconds: 100 }), false);
eq('token: no ttl waits', dialSkipsTokenWait({ ...hour, tokenAt: now, ttlSeconds: 0 }), false);
eq('margin is 2 minutes', TOKEN_DIAL_MARGIN_MS, 120000);

// One line per call: where the time between the dial and the ring went.
eq('timing: a fast hand-dial, steps in dial order whatever order they were marked',
  dialTimingLine({ mode: 'hand', fast: true, outcome: 'answered', marks: { answered: 9200.4, media: 1310.2, invite: 905.5, browserLeg: 610, createCall: 290.49, token: 330, mic: 41.7 } }),
  'dial timing hand fast=yes outcome=answered mic=42 token=330 createCall=290 browserLeg=610 invite=906 media=1310 answered=9200 (ms from dial start)');
eq('timing: a slow path shows the wait for the phone',
  dialTimingLine({ mode: 'hand', fast: false, outcome: 'ended', marks: { mic: 60, token: 400, phone: 2100, createCall: 2400 } }),
  'dial timing hand fast=no outcome=ended mic=60 token=400 phone=2100 createCall=2400 (ms from dial start)');
eq('timing: a step at 0 ms is kept', dialTimingLine({ mode: 'session', fast: true, outcome: 'up', marks: { mic: 0 } }), 'dial timing session fast=yes outcome=up mic=0 (ms from dial start)');
eq('timing: nothing got done', dialTimingLine({ mode: 'batch', fast: false, outcome: 'failed', marks: {} }), 'dial timing batch fast=no outcome=failed (ms from dial start)');

if (failed) { console.error(`${failed} failed`); process.exit(1); }
