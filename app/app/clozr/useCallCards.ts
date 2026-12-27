'use client';

// Missed calls and voicemails as corner cards (SmsBanners), the way a new text
// pops: a call on my lines that rang out, or a voicemail left, while the app is
// open. Pressing one opens that call in the Inbox, on the Calls or Voicemail
// tab, its recording ready. A voicemail gets its own card when the recording
// lands, after the missed call's has gone. Read, deleted or called back calls
// raise none (lib/missed-calls, lib/inbox-state); the bell keeps the rest.

import { useEffect, useMemo, useState } from 'react';
import type { ClozrView } from './view';
import { isVoicemail, openMisses, useCalls } from '@/app/components/inbox/data';
import { isCleared, isUnread, useInboxState } from '@/lib/inbox-state';
import { callOwner, inInbox, lineOwners } from '@/lib/inbox-owner';
import { theirNumber } from '@/lib/missed-calls';
import { formatPhone } from '@/lib/talkr-web/time';
import { useTalkrEvents } from '@/lib/talkr-events';
import { useSession } from '@/lib/session';

/** A call that rang before this tab opened is the bell's; a minute of slack for one ringing as it opened. */
const SLACK_MS = 60_000;

export type CallCard = { id: string; kind: 'call' | 'voicemail'; who: string; preview: string; kicker: string; arrivedAt: number; open: () => void };

export function useCallCards(V: ClozrView): CallCard[] {
  const live = V.talkrAuthed;
  const calls = useCalls(live);
  const session = useSession();
  const inbox = useInboxState(V.liveIds?.workspaceId ?? null, session.user?.id ?? null);
  const [since] = useState(() => Date.now() - SLACK_MS);
  // When this tab first saw each card's call go missed (or its voicemail land): the card's clock starts there.
  const [seenAt, setSeenAt] = useState<Record<string, number>>({});
  const refresh = calls.refresh;
  // A call ending or a voicemail landing re-reads the shared history (one read, however many listen).
  useTalkrEvents(live, ['call.updated', 'voicemail.left'], refresh, 1500);

  const me = V.talkrPhone.data.me;
  const muted = !!V.callCardsMuted;
  const fresh = useMemo(() => {
    if (!live || muted) return [];
    const owners = lineOwners(me?.org_numbers);
    const misses = openMisses(calls.calls);
    return calls.calls.filter((h) => {
      if (!misses.has(h.id) || (Date.parse(h.at) || 0) < since) return false;
      if (!inInbox(callOwner(h, owners), 'me', me?.id ?? null)) return false;
      const st = inbox.state.get(`call:${h.id}`);
      return isUnread(true, h.at, st) && !isCleared(h.at, st);
    }).map((h) => ({ h, card: `${isVoicemail(h) ? 'vm' : 'call'}-${h.id}` }));
  }, [live, muted, me, calls.calls, since, inbox.state]);

  useEffect(() => {
    const add = fresh.filter((f) => !(f.card in seenAt));
    if (!add.length) return;
    const t = setTimeout(() => { const at = Date.now(); setSeenAt((s) => ({ ...s, ...Object.fromEntries(add.map((f) => [f.card, at])) })); }, 0);
    return () => clearTimeout(t);
  }, [fresh, seenAt]);

  const recordFor = V.recordForContact;
  const openCall = V.openInboxCall;
  return useMemo(() => fresh.filter((f) => f.card in seenAt).map(({ h, card }): CallCard => {
    const num = theirNumber(h);
    const vm = isVoicemail(h);
    const name = h.contact_name ?? recordFor(num)?.name ?? null;
    return {
      id: card, kind: vm ? 'voicemail' : 'call', kicker: vm ? 'Voicemail' : 'Missed call',
      who: name ?? formatPhone(num),
      preview: [name ? formatPhone(num) : null, h.address].filter(Boolean).join(' · '),
      arrivedAt: seenAt[card]!,
      open: () => openCall(h.id, vm, num),
    };
  }), [fresh, seenAt, recordFor, openCall]);
}
