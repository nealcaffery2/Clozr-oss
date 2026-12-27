// Browser-leg failures the softphone recovers from.
// Run: npx tsx tools/browser-leg.test.ts
import { BrowserLegError, CALL_AGAIN, HAND_DIAL_INVITE_MS, LATE_INVITE_MS, RELOAD_AND_TRY, SIGNED_IN_ELSEWHERE, SOCKET_QUIET_MS, browserLegSipKind, isBrowserLegError, isServerLegInvite, legEndedOnServer, socketHeardRecently } from '../lib/browser-leg';

let failed = 0;
const eq = (label: string, got: unknown, exp: unknown) => {
  const pass = JSON.stringify(got) === JSON.stringify(exp);
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${pass ? '' : `  got ${JSON.stringify(got)} expected ${JSON.stringify(exp)}`}`);
  if (!pass) failed++;
};

eq('486 is another softphone busy', browserLegSipKind(486), 'busy');
eq('487 is a ring that nobody answered', browserLegSipKind(487), 'timeout');
eq('a normal hangup is not a browser-leg failure', browserLegSipKind(200), null);
eq('a missing code is not a browser-leg failure', browserLegSipKind(undefined), null);

const timeout = new BrowserLegError('timeout');
const busy = new BrowserLegError('busy');
eq('timeout asks the rep to reload', timeout.message, RELOAD_AND_TRY);
eq('busy says the line is signed in somewhere else', busy.message, SIGNED_IN_ELSEWHERE);
eq('the code marks a browser-leg error', isBrowserLegError(timeout) && timeout.kind, 'timeout');
eq('busy keeps its kind', busy.kind, 'busy');
const lost = new BrowserLegError('lost');
eq('a lost invite asks the rep to call again', lost.message, CALL_AGAIN);
eq('a lost invite is a browser-leg error', isBrowserLegError(lost) && lost.kind, 'lost');
eq('an invite the browser answers itself gets 10 s', HAND_DIAL_INVITE_MS, 10000);
eq('a plain error is not a browser-leg error', isBrowserLegError(new Error(RELOAD_AND_TRY)), false);

const now = 1_000_000;
eq('a socket never heard from is not registered', socketHeardRecently(0, now), false);
eq('a socket heard a second ago is trusted', socketHeardRecently(now - 1_000, now), true);
eq('just inside the quiet window is trusted', socketHeardRecently(now - (SOCKET_QUIET_MS - 1), now), true);
eq('quiet past the window (a sleep) re-registers', socketHeardRecently(now - SOCKET_QUIET_MS, now), false);

for (const st of ['completed', 'failed', 'canceled', 'no_answer', 'busy']) eq(`Talkr ${st} ends the connecting leg`, legEndedOnServer(st), true);
for (const st of ['queued', 'initiated', 'ringing', 'in_progress', null]) eq(`Talkr ${st} keeps waiting for the leg`, legEndedOnServer(st), false);

// Which invite is the leg Talkr rings this browser with.
const own = new Set(['2105550101', '2105550102']);
eq('server leg: from the caller ID of the call', isServerLegInvite('+1 (346) 555-0214', '13465550214', new Set()), true);
eq('server leg: from another org number', isServerLegInvite('+12105550102', '+13465550214', own), true);
eq('server leg: no number at all (a SIP user)', isServerLegInvite(null, '+13465550214', own), true);
eq('server leg: a customer is not it', isServerLegInvite('+15125550199', '+13465550214', own), false);
eq('server leg: a customer is not it when the caller ID is unknown', isServerLegInvite('+15125550199', null, own), false);
eq('the invite of a cancelled dial is dropped for 10 s', LATE_INVITE_MS, 10000);

if (failed) {
  console.error(`${failed} failed`);
  process.exit(1);
}
console.log('all passed');
