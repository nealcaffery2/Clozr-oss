'use client';

/**
 * No post-call disposition (2026-11-24). When a call ends, how it went is
 * worked out from the call itself and logged with no one picking it:
 *
 * - it never connected, rang out, or ended on a greeting with nothing heard:
 *   No answer;
 * - otherwise Talkr's post-call summary says (voicemail, wrong number, do not
 *   call, not interested, follow up, appointment, offer);
 * - a conversation the summary could not read: Talked, follow up.
 *
 * A seller's call runs the same plan Enter used to (lib/call-outcomes: the
 * stage, the next task, the text) and saves it the same way. A buyer or an
 * unknown number takes the summary's CRM fields. Machines and dropped
 * voicemails never reach here: the softphone goes straight to idle on them
 * and Talkr dispositions those calls on its side.
 *
 * Renders nothing. Mounted once, in the shell, so it runs whichever screen
 * (or none) is showing the call.
 */

import { useEffect, useRef } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { autoOutcome, outcomeByKey, type OutcomeKey } from '@/lib/call-outcomes';
import { useSoftphone } from './softphoneAdapter';

/** How long a finished call waits for its summary before it is logged with what is known. */
const SUMMARY_WAIT_MS = 15_000;

/**
 * The outcome the rep picked on the Dialer's stage bar while the call was up
 * (DialerDesk OutcomeBar), by the outcome target's key so it never carries to
 * the next call. Logged in place of what the call itself says.
 */
let repPick: { call: string; key: OutcomeKey } | null = null;
export function setRepOutcome(call: string, key: OutcomeKey | null): void {
  repPick = key ? { call, key } : null;
}

export function AutoWrapUp({ V }: { V: ClozrView }) {
  const { notes, setNotes } = useSoftphone();
  const phone = V.talkrPhone;
  const sp = phone.sp;
  const wrapping = V.callState === 'wrap';
  const callKey = !wrapping ? null : phone.enabled ? (sp.call?.id ?? 'pending') : `demo:${V.callTarget?.phone ?? ''}`;
  const settled = !phone.enabled || phone.summaryStatus === 'no_answer' || phone.summaryStatus === 'ready' || phone.summaryStatus === 'unavailable' || !sp.startedAt;

  const live = useRef({ V, notes, setNotes });
  useEffect(() => { live.current = { V, notes, setNotes }; });
  const doneFor = useRef<string | null>(null);

  useEffect(() => {
    if (!callKey || doneFor.current === callKey) return;
    const run = () => {
      if (doneFor.current === callKey) return;
      doneFor.current = callKey;
      void logCall(live.current);
    };
    if (settled) { run(); return; }
    const t = window.setTimeout(run, SUMMARY_WAIT_MS);
    return () => window.clearTimeout(t);
  }, [callKey, settled]);

  return null;
}

async function logCall({ V, notes, setNotes }: { V: ClozrView; notes: string; setNotes: (s: string) => void }) {
  const phone = V.talkrPhone;
  const summ = phone.enabled ? phone.summary : null;
  const target = V.outcomeTarget;
  const picked = target && repPick?.call === target.key ? repPick.key : null;
  repPick = null;
  const key: OutcomeKey = picked ?? autoOutcome({
    neverLive: phone.enabled && !phone.sp.startedAt,
    noAnswer: V.wrapNoAnswer,
    ai: summ?.outcome ?? null,
  });
  if (target) {
    const now = new Date();
    // The agreed time when the summary has one; otherwise the outcome's own default.
    const agreed = summ?.follow_up_at && !Number.isNaN(Date.parse(summ.follow_up_at)) ? summ.follow_up_at : null;
    const opts = {
      chip: key === 'appt' && agreed ? 'pick' : key === 'followup' ? 'ai' : null,
      pickAt: key === 'appt' ? agreed : null,
      textOn: null,
      notes,
      now,
    };
    let plan = target.plan(key, opts);
    if (plan.blocked) plan = target.plan(key, { ...opts, chip: null, pickAt: null });
    try {
      const r = await target.save(plan, { notes, clearNotes: () => setNotes(''), ledger: null });
      // Never leave the rep stuck on a call that is over.
      if (!r.saved) V.dismissWrap();
    } catch {
      V.dismissWrap();
    }
    return;
  }
  // A buyer or an unknown number: Talkr files the disposition itself; the
  // session counts it, and what the summary drew from the call is written.
  const noAnswer = key === 'noanswer' || key === 'vm';
  phone.session.logDisposition(outcomeByKey(key).label, { noAnswer, talked: !noAnswer && V.canAccept });
  if (!noAnswer && V.canAccept) V.acceptWrap({});
  else V.dismissWrap();
  if (V.sessionAutoDials) V.advanceWhenIdle();
}
