'use client';

// The inbox's Calls and Voicemail tabs: Talkr's call history, one row a call,
// with call-back, the CLOZR record, and the recording played in place. Read
// and deleted are the rep's own (lib/inbox-state); the Inbox passes them in.

import React, { useEffect, useRef, useState } from 'react';
import { type HistoryItemDto } from '@/lib/talkr-web/api';
import { formatPhone } from '@/lib/talkr-web/time';
import { Icon } from '@/app/components/talkr/Icon';
import { InboxRow } from './InboxRow';
import { TalkrCallRecording } from '@/app/components/record/CallRecording';
import { type RecordFor, isVoicemail, type useCalls } from './data';
import { theirNumber } from '@/lib/missed-calls';

export { theirNumber };

const dur = (s: number | null) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : null);
export const callLine = (h: HistoryItemDto) => [
  isVoicemail(h) ? 'Voicemail' : h.direction === 'inbound' ? 'Incoming' : 'Outgoing',
  dur(h.duration_seconds) ?? h.status.replace(/_/g, ' '),
  h.disposition_label, h.note ? `“${h.note}”` : null, h.user_name,
].filter(Boolean).join(' · ');
export const shortTime = (iso: string) => {
  const d = new Date(iso);
  return new Date().toDateString() === d.toDateString()
    ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

export function CallsList({ calls, voicemailOnly, authed, recordFor, placeCall, openId, onOpen, onSeen, isUnread, isMissed, onRead, onDelete }: {
  calls: ReturnType<typeof useCalls>; voicemailOnly: boolean; authed: boolean;
  recordFor?: RecordFor; placeCall: (e164: string) => void;
  /** The call open (the Inbox holds it, so a card, the bell or the All tab can open one). */
  openId?: string | null; onOpen?: (id: string | null) => void;
  /** A call opened here: handled, so it leaves Missed and the bell. */
  onSeen?: (h: HistoryItemDto) => void;
  /** Not read by this rep yet (lib/inbox-state over lib/missed-calls). */
  isUnread?: (h: HistoryItemDto) => boolean;
  /** Rang out or went to voicemail, not called back: drawn red while unread. */
  isMissed?: (h: HistoryItemDto) => boolean;
  onRead?: (hs: HistoryItemDto[]) => void;
  /** Off this rep's inbox for good. Only read calls are offered. */
  onDelete?: (hs: HistoryItemDto[]) => void;
}) {
  const [ownOpen, setOwnOpen] = useState<string | null>(openId ?? null);
  const open = onOpen ? openId ?? null : ownOpen;
  const setOpen = onOpen ?? setOwnOpen;
  // Opened from a card or the bell: the row is brought into view, the recording ready under it.
  const openRow = useRef<HTMLDivElement>(null);
  const hasOpenRow = calls.calls.some((h) => h.id === open);
  useEffect(() => { if (open && hasOpenRow) openRow.current?.scrollIntoView({ block: 'center' }); }, [open, hasOpenRow]);

  if (!authed) {
    return <p className="p-6" style={{ font: '400 13px/1.5 var(--sans)', color: 'var(--muted)' }}>Talkr isn’t connected to this sign-in yet — check the dialer, or Settings → Integrations.</p>;
  }
  const rows = calls.calls;
  const unreadOf = (h: HistoryItemDto) => (isUnread ? isUnread(h) : false);
  const unread = rows.filter(unreadOf);
  const read = rows.filter((h) => !unreadOf(h));
  const what = voicemailOnly ? 'voicemail' : 'call';
  const chip = (on: boolean, color = 'var(--accent)') => ({ font: '600 12px/1 var(--sans)', color, cursor: on ? 'pointer' : 'default', opacity: on ? 1 : 0.45 }) as const;

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col" style={{ background: 'var(--panel)' }}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-3">
        {onRead ? (
          <button type="button" data-testid="calls-read-all" disabled={!unread.length} onClick={() => onRead(unread)} title={`Mark every ${what} shown here read`} style={chip(unread.length > 0)}>Read all</button>
        ) : null}
        {onDelete ? (
          <button type="button" data-testid="calls-delete-read" disabled={!read.length} onClick={() => onDelete(read)} title={`Delete every read ${what} shown here from your inbox`} style={chip(read.length > 0, 'var(--red)')}>Delete read</button>
        ) : null}
        <button type="button" onClick={calls.reload} style={chip(true)}>{calls.loading ? 'Loading…' : 'Refresh'}</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        {calls.error && <p className="p-4" style={{ font: '400 12px/1.5 var(--sans)', color: 'var(--red)' }}>{calls.error}</p>}
        {!calls.loading && rows.length === 0 && (
          <p className="p-4" style={{ font: '400 12px/1.5 var(--sans)', color: 'var(--muted)' }}>{voicemailOnly ? 'No voicemail.' : 'No calls yet.'}</p>
        )}
        {rows.map((h) => {
          const number = theirNumber(h);
          const rec = recordFor ? recordFor(number) : undefined;
          const fresh = unreadOf(h);
          const red = fresh && (isMissed ? isMissed(h) : false);
          return (
            <div key={h.id} ref={open === h.id ? openRow : undefined} data-call-id={h.id}>
              <InboxRow
                name={h.contact_name ?? rec?.name ?? formatPhone(number)}
                time={shortTime(h.at)}
                preview={callLine(h)}
                record={rec}
                phone={number}
                unread={fresh}
                icon={<Icon name={isVoicemail(h) ? 'voicemail' : 'phone'} size={12} style={{ color: red ? 'var(--red)' : '#8e8e93', marginRight: 5, verticalAlign: -1 }} />}
                active={open === h.id}
                onOpen={() => { if (open !== h.id) onSeen?.(h); setOpen(open === h.id ? null : h.id); }}
                trailing={
                  <button type="button" aria-label={`Call ${formatPhone(number)}`} onClick={() => placeCall(number)} className="mr-3 self-center inline-flex h-9 w-9 items-center justify-center rounded-full" style={{ background: 'var(--accent-soft)', color: 'var(--accent)', cursor: 'pointer' }}>
                    <Icon name="phone" size={16} />
                  </button>
                }
              />
              {open === h.id && <CallDetail h={h} record={rec ?? null} ready={isVoicemail(h)} onDelete={onDelete && !fresh ? () => onDelete([h]) : undefined} />}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CallDetail({ h, record, ready, onDelete }: { h: HistoryItemDto; record: ReturnType<RecordFor>; ready?: boolean; onDelete?: () => void }) {
  // The player loads the recording and transcript itself; the button keeps a
  // glance at the row from downloading audio nobody asked to hear. A voicemail
  // shows its player at once, paused: hearing it is what the rep opened it for.
  const [play, setPlay] = useState(false);
  const shown = play || (!!ready && h.has_recording);

  return (
    <div className="flex flex-wrap items-center gap-2 py-2.5 pr-4" style={{ paddingLeft: 72, background: 'var(--bg)', borderBottom: '1px solid var(--line)' }}>
      <span className="basis-full" style={{ font: '400 12.5px/1.4 var(--sans)', color: 'var(--muted)' }}>
        {formatPhone(theirNumber(h))} · {new Date(h.at).toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}{h.address ? ` · ${h.address}` : ''}
      </span>
      {h.has_recording && !shown && (
        <button type="button" onClick={() => setPlay(true)} className="inline-flex items-center gap-1.5" style={{ padding: '6px 11px', borderRadius: 16, background: 'var(--accent)', color: '#fff', font: '600 12px/1 var(--sans)', cursor: 'pointer' }}>
          <Icon name="play" size={12} /> Play
        </button>
      )}
      {shown && (
        <div className="basis-full" style={{ minWidth: 0 }}>
          <TalkrCallRecording talkrCallId={h.id} contactName={h.contact_name ?? record?.name ?? null} autoPlay={play} />
        </div>
      )}
      {record && (
        <button type="button" onClick={record.open} className="inline-flex items-center gap-1" style={{ font: '600 12px/1 var(--sans)', color: 'var(--accent)', cursor: 'pointer' }}>
          Go to record <Icon name="chevron-right" size={12} />
        </button>
      )}
      {onDelete && (
        <button type="button" onClick={onDelete} data-testid="call-delete" className="ml-auto inline-flex items-center gap-1" style={{ font: '600 12px/1 var(--sans)', color: 'var(--red)', cursor: 'pointer' }}>
          <Icon name="trash" size={12} /> Delete
        </button>
      )}
    </div>
  );
}
