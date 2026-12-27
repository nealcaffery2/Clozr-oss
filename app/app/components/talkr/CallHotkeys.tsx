'use client';

/**
 * The Dialer's keys: one keydown listener for the whole app, mounted in the
 * shell. It is live on the Dialer screen and on any screen while the footer
 * bar or the pop-up shows a call. What a key means is lib/power-dialer.ts
 * deskKeyFor (tested in tools/desk-keys.test.ts); this file only presses the
 * control that already does it: the button marked data-hotkey on whichever
 * surface is on screen, so a key and a click can never do different things.
 * It listens in the capture phase and prevents the default, which is how the
 * dial box (digits, Enter) and the script (J / K) know a key was taken.
 */

import { useEffect, useRef, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { DESK_KEYS, HANGUP_ARM_MS, deskKeyFor, type DeskKeyAction } from '@/lib/power-dialer';
import { useSoftphone } from './softphoneAdapter';
import { DeskDialog } from './DialerDesk';

const press = (sel: string): boolean => {
  const el = document.querySelector<HTMLElement>(`${sel}:not(:disabled)`);
  el?.click();
  return !!el;
};

/** Each action's control. `drop` and `notes` take two steps and are handled below. */
const CONTROL: Partial<Record<DeskKeyAction, string>> = {
  next: '[data-hotkey="next"]', pause: '[data-hotkey="pause"]', end: '[data-hotkey="end"]',
  mute: '[data-hotkey="m"]', hold: '[data-hotkey="h"]', keypad: '[data-hotkey="k"]', add: '[data-hotkey="a"]',
  transfer: '[data-hotkey="t"]', conference: '[data-hotkey="c"]', hangup: '[data-hotkey="e"]', call: '[data-hotkey="enter"]',
};

export function CallHotkeys({ V }: { V: ClozrView }) {
  const { callState } = useSoftphone();
  const live = callState === 'in_call' || callState === 'connecting' || callState === 'ringing' || V.callState === 'live';
  const [help, setHelp] = useState(false);
  const now = useRef({ live, dialer: V.isDialer, session: !!V.talkrPhone.session.session, toast: V.showToast, mobile: V.isMobile });
  useEffect(() => { now.current = { live, dialer: V.isDialer, session: !!V.talkrPhone.session.session, toast: V.showToast, mobile: V.isMobile }; });
  const armedAt = useRef<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const c = now.current;
      if (c.mobile || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      // A menu, a dialog or a listbox keeps its own keys (Enter picks, letters type ahead).
      if (t?.closest?.('[role="menu"],[role="dialog"],dialog,[role="listbox"]')) return;
      const hit = deskKeyFor(e, { session: c.session, live: c.live, dialer: c.dialer, armedAt: armedAt.current, now: performance.now() });
      if (!hit) return;
      // Enter on a focused button or link is that control's own press.
      if (hit.action === 'call' && t && /^(BUTTON|A|SUMMARY)$/.test(t.tagName)) return;
      let done = true;
      if (hit.action === 'help') setHelp(true);
      else if (hit.action === 'hangup-arm') { armedAt.current = performance.now(); c.toast(`Press E again within ${HANGUP_ARM_MS / 1000} seconds to hang up`); }
      else if (hit.action === 'stage') done = press(`[data-stage="${hit.stage}"]`);
      else if (hit.action === 'drop') {
        // The console keeps its voicemail picker folded: open it, then press the drop itself (the picked clip plays; with none picked its list opens).
        const fold = document.querySelector<HTMLElement>('[data-hotkey="v"][aria-pressed="false"]');
        fold?.click();
        done = press('[data-testid="vm-drop"]') || !!fold;
      } else if (hit.action === 'notes') {
        press('#dcn-work-notes');
        requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-hotkey="r"]')?.focus());
      } else if (hit.action === 'search') {
        const box = document.querySelector<HTMLElement>('.dcn-hsearch input') ?? document.querySelector<HTMLElement>('.dcn-phone .dial-display input');
        box?.focus();
        done = !!box;
      } else done = press(CONTROL[hit.action] ?? '');
      if (hit.action !== 'hangup-arm') armedAt.current = null;
      // Taken only when something was there to press, so an idle key still reaches the page.
      if (done) e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  if (!help) return null;
  return (
    <div className="talkr-dialer">
      <DeskDialog title="Keyboard shortcuts" onClose={() => setHelp(false)}>
        <table className="dcn-keys-sheet">
          <thead><tr><th scope="col">Key</th><th scope="col">Does</th><th scope="col">When</th></tr></thead>
          <tbody>
            {DESK_KEYS.map((k) => <tr key={k.key + k.when}><td><kbd className="dcn-k">{k.key}</kbd></td><td>{k.does}</td><td className="dcn-meta">{k.when}</td></tr>)}
          </tbody>
        </table>
        <p className="dcn-meta" style={{ margin: 0 }}>Keys wait while you are typing in a box, and with Ctrl, Cmd or Alt held.</p>
      </DeskDialog>
    </div>
  );
}
