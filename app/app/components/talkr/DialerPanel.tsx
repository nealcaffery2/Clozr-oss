'use client';

/**
 * CLOZR's slide-out quick dialer, its floating launcher, and the incoming-call
 * card — the same Talkr components the Dialer screen is built from, sized for
 * a side panel. People dial from a record without leaving it; "Open full
 * dialer" hands the call to the Dialer screen.
 */

import { useRef, useState } from 'react';
import { useCallMorph } from './CallBar';
import type { ClozrView } from '@/app/clozr/view';
import { ActiveCall } from './ActiveCall';
import { CallContext } from './CallContext';
import { CallerIdPicker, DefaultStar, callerIdLabel, showsDefault } from './CallerIdPicker';
import { PowerDialerStrip } from './PowerDialer';
import { IncomingCall } from './IncomingCall';
import { useSilentUntil } from '@/lib/silent-mode';
import { Icon } from './Icon';
import { Button, Eyebrow } from './ui';
import { IosSegmented } from './ios';
import {
  DialBlock,
  LiveCallCard,
  NotesCard,
  QueueList,
  RecentList,
  RecordingToggles,
  TalkrMark,
  VoicemailList,
  WrapUpCard,
} from './DialerParts';
import { useSoftphone } from './softphoneAdapter';
import { LiveCalls, MonitorCard } from './Supervision';
import { RvmPanel } from './RvmPanel';
// Styles: talkr-dialer.css, loaded once by ClozrShell (see the note there).
import { openReach } from '@/app/components/record/reach';

// Message from a call: the docked quick text to that number, the same box every Text button opens.
const textFromCall = (phone: string) => openReach('text', { name: '', phone });

/**
 * The dialer button: the Talkr mark (unrecoloured, per brand/README.md), with
 * a CLOZR-green ring and dot while a call is live. It no longer floats over
 * the screens: size 34 sits in the phone's top bar, 28 in the side menu's foot.
 */
export function DialerLauncher({ V, size = 34, className = 'dc6' }: { V: ClozrView; size?: 28 | 34; className?: string }) {
  const live = V.callState === 'live';
  const r = size === 28 ? 7 : 9;
  return (
    <button
      type="button"
      className={className}
      onClick={V.toggleDialer}
      title={live ? 'Talkr dialer · call in progress' : 'Talkr dialer'}
      aria-label={live ? 'Talkr dialer, call in progress' : 'Talkr dialer'}
      style={{
        position: 'relative', flex: 'none', width: size, height: size, padding: 0,
        borderRadius: r, border: size === 28 ? 0 : '1px solid var(--c-btn-line)', background: size === 28 ? 'transparent' : 'var(--c-btn-bg)',
        cursor: 'pointer', display: 'grid', placeItems: 'center',
      }}
    >
      {live && (
        <span
          className="talkr-launcher-ring"
          aria-hidden
          style={{ position: 'absolute', inset: -1, borderRadius: r, border: '2px solid var(--c-accent, #0A8560)', animation: 'ringpulse 1.6s ease-out infinite' }}
        />
      )}
      <TalkrMark size={size === 28 ? 16 : 18} />
      {live && (
        <span
          aria-hidden
          style={{ position: 'absolute', top: -3, right: -3, width: 10, height: 10, borderRadius: 999, background: 'var(--c-accent, #0A8560)', border: '2px solid var(--surface, #fff)' }}
        />
      )}
    </button>
  );
}

/**
 * A desk's floating Talkr button: opens and closes the dialer popup from any
 * screen. Green ring while a call is live. HelpDock (components/help) places
 * it, at the foot of the stack at the bottom right; the popup opens beside it.
 */
export function DialerFab({ V }: { V: ClozrView }) {
  const live = V.callState === 'live';
  const open = V.dialerOpen;
  return (
    <button type="button" className="dc6" onClick={V.toggleDialer} aria-expanded={open}
      title={open ? 'Close the dialer' : live ? 'Talkr dialer · call in progress' : 'Talkr dialer'}
      aria-label={open ? 'Close the dialer' : live ? 'Talkr dialer, call in progress' : 'Open the Talkr dialer'}
      style={{
        position: 'relative', flex: 'none',
        width: 52, height: 52, borderRadius: 999, padding: 0, display: 'grid', placeItems: 'center', cursor: 'pointer',
        border: `1px solid ${live ? 'var(--c-accent, #0A8560)' : 'var(--divider, #e4e4e7)'}`, background: 'var(--surface, #fff)',
        boxShadow: '0 10px 28px -8px rgba(18,22,40,.28), 0 1px 3px rgba(18,22,40,.08)',
      }}>
      {live ? <span aria-hidden className="talkr-launcher-ring" style={{ position: 'absolute', inset: -2, borderRadius: 999, border: '2px solid var(--c-accent, #0A8560)', animation: 'ringpulse 1.6s ease-out infinite' }} /> : null}
      {open ? <Icon name="x" size={18} /> : <TalkrMark size={24} />}
    </button>
  );
}

/** Talkr's incoming-call card, with the CLOZR record behind the number. */
export function DialerIncoming({ V }: { V: ClozrView }) {
  const from = V.talkrPhone.sp.incoming?.from ?? null;
  // Silent mode passes the call on (useTalkrPhone); no card for the moment that takes.
  const silent = useSilentUntil() > 0;
  if (silent) return null;
  return (
    <IncomingCall
      record={from ? V.dialerRecordFor(from) : null}
      callback={{ workspaceId: V.templatesWorkspaceId ?? null, userId: V.callbackUserId, talkrUserId: V.talkrPhone.data.me?.id ?? null, openSeller: V.openSellerById, openBuyer: V.openBuyerById }}
    />
  );
}

export function DialerPanel({ V }: { V: ClozrView }) {
  const { authed, active, callState, team, me, setMe, liveCalls, monitor } = useSoftphone();
  const [digits, setDigits] = useState('');
  const wide = V.callState === 'live' && !V.isMobile;
  // On a phone a call in any phase takes the whole screen, over the header and tab bar.
  const sheet = V.isMobile && callState !== 'idle';
  // A desk call that moves here from the footer bar or the Dialer glides in (CallBar.useCallMorph).
  const morph = useRef<HTMLElement>(null);
  const deskCall = !V.isMobile && callState !== 'idle' && callState !== 'wrapup';
  useCallMorph(morph, deskCall);

  const tabs = V.dialerTabs
    .filter((t) => t.label !== 'Live' || liveCalls !== null)
    .map((t) => ({ value: t.label, label: t.label }));
  const pickTab = (label: string) => V.dialerTabs.find((t) => t.label === label)?.go();
  const activeCallId = authed && active && active.record.id !== 'unknown' && active.record.id !== 'demo' ? active.record.id : undefined;
  const other = active ? (active.record.direction === 'outbound' ? active.record.to_number : active.record.from_number) : '';

  return (
    <aside
      ref={morph}
      data-screen-label="Talkr dialer"
      className="talkr-dialer"
      style={V.isMobile ? {
        position: 'fixed', top: sheet ? 0 : 56, right: 0, bottom: sheet ? 0 : 'calc(58px + env(safe-area-inset-bottom, 0px) + var(--clozr-callbar, 0px))',
        width: '100%', background: 'var(--bg)', borderLeft: '1px solid var(--line)',
        paddingTop: sheet ? 'env(safe-area-inset-top, 0px)' : undefined, paddingBottom: sheet ? 'env(safe-area-inset-bottom, 0px)' : undefined,
        boxShadow: 'var(--shadow-md)', zIndex: sheet ? 'var(--z-popover)' : 'calc(var(--z-drawer) - 1)',
        display: 'flex', flexDirection: 'column', animation: 'clozrIn .2s cubic-bezier(0.22,1,0.36,1)',
      } : {
        // A desk: a floating popup over the page, beside the stack of floating buttons (HelpDock), not a full-height column.
        position: 'fixed', right: 80, bottom: 'calc(16px + var(--clozr-callbar, 0px))',
        width: V.dialerWidth, maxWidth: 'calc(100vw - 160px)', height: wide ? 'min(820px, calc(100dvh - 48px - var(--clozr-callbar, 0px)))' : 'min(720px, calc(100dvh - 48px - var(--clozr-callbar, 0px)))',
        background: 'var(--bg)', border: '1px solid var(--line)', borderRadius: 16, overflow: 'hidden',
        boxShadow: '0 24px 60px -12px rgba(18,22,40,.28), 0 2px 6px rgba(18,22,40,.08)', zIndex: 'calc(var(--z-drawer) - 1)',
        display: 'flex', flexDirection: 'column', transformOrigin: 'bottom right', animation: 'clozrPop .18s cubic-bezier(0.22,1,0.36,1)',
      }}
    >
      <div className="glass-bar relative z-10 flex items-center gap-2.5 px-3.5 py-3" style={{ borderBottom: '0.5px solid rgba(60,60,67,.18)' }}>
        <TalkrMark size={18} />
        <span style={{ font: '700 14px/1 var(--sans)', letterSpacing: '-0.01em' }}>Talkr</span>
        <span className="min-w-0 flex-1 truncate" style={{ font: '500 11px/1 var(--sans)', color: 'var(--muted)' }}>
          {showsDefault(me) && <><DefaultStar size={11} />{' '}</>}{callerIdLabel(me) || V.callerIdLabel}
        </span>
        {deskCall ? (
        <Button tone="ghost" onClick={V.closeDialer} style={{ padding: '6px 9px', font: '600 11px/1 var(--sans)' }} title="Keep the call in the bar at the foot of the screen">
          Dock to footer
        </Button>
        ) : null}
        {V.can.dialer ? (
        <Button tone="ghost" onClick={V.goDialer} style={{ padding: '6px 9px', font: '600 11px/1 var(--sans)' }}>
          {deskCall ? 'Back to Dialer' : 'Open full dialer'}
          <Icon name="forward" size={11} />
        </Button>
        ) : null}
        <button
          type="button"
          onClick={V.closeDialer}
          aria-label="Close dialer"
          className="inline-flex items-center justify-center"
          style={{ width: V.isMobile ? 44 : 28, height: V.isMobile ? 44 : 28, borderRadius: 8, border: '1px solid var(--line)', background: 'var(--panel)', color: 'var(--muted)', cursor: 'pointer' }}
        >
          <Icon name="x" size={13} />
        </button>
      </div>

      <PowerDialerStrip V={V} />

      {V.talkrPhone.extension.holdingSoftphone && (
        // Two softphones under one identity is how an inbound call rings in a
        // window nobody is looking at, so this tab stands down while the
        // extension is up. Saying so beats a dialer that quietly does nothing.
        <div
          className="flex items-start gap-2.5 px-3.5 py-2.5"
          style={{ background: 'var(--panel-2)', borderBottom: '1px solid var(--line)' }}
        >
          <Icon name="check" size={13} style={{ color: 'var(--accent)', marginTop: 1, flex: 'none' }} />
          <span style={{ font: '500 11px/1.45 var(--sans)', color: 'var(--muted)' }}>
            Calls are running through the Talkr extension, so they keep going when you close this
            tab. Dialling a number here still works — it hands the call to the extension. The power
            dialer runs from the extension while it has the phone.
          </span>
        </div>
      )}

      {callState === 'idle' && (
        <>
          <div className="px-3.5 pt-3">
            <IosSegmented value={V.dialerTab} onChange={pickTab} options={tabs} full />
          </div>
          <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-auto p-3.5 *:shrink-0">
            {V.isDial && (
              <>
                <DialBlock V={V} digits={digits} setDigits={setDigits} error={null} />
                {me && me.org_numbers.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    <Eyebrow>Caller ID</Eyebrow>
                    <CallerIdPicker me={me} onChange={setMe} compact />
                  </div>
                )}
                <RecordingToggles V={V} />
              </>
            )}
            {V.isQueue && (
              <>
                <QueueList V={V} />
              </>
            )}
            {V.isRecent && (
              <RecentList
                V={V}
                big={false}
                onPick={(phone) => {
                  setDigits(phone.replace(/\D/g, '').slice(-10));
                  pickTab('Dial');
                }}
              />
            )}
            {V.isVoicemail && <VoicemailList V={V} />}
            {V.dialerTab === 'RVM' && <RvmPanel V={V} />}
            {V.dialerTab === 'Live' && <LiveCalls />}
          </div>
        </>
      )}

      {active && (
        <div className={`grid min-h-0 flex-1 ${wide ? 'grid-cols-[380px_minmax(0,1fr)]' : 'grid-cols-1 overflow-auto'}`}>
          <div className={`flex min-w-0 flex-col gap-3 p-3.5 *:shrink-0 ${wide ? 'overflow-auto' : ''}`} style={wide ? { borderRight: '1px solid var(--line)' } : undefined}>
            {monitor ? <MonitorCard /> : <ActiveCall team={team} onText={textFromCall} recording={V.rec} />}
            <NotesCard V={V} />
          </div>
          <div className={`min-w-0 p-3.5 ${wide ? 'overflow-auto' : ''}`}>
            <CallContext
              mode="incall"
              callId={activeCallId}
              params={authed ? (activeCallId ? { call_id: activeCallId } : other ? { phone: other } : null) : null}
              record={V.callRecord}
              direction={active.record.direction}
              onText={textFromCall}
              liveSlot={<LiveCallCard V={V} />}
            />
          </div>
        </div>
      )}

      {callState === 'wrapup' && (
        <div className="min-h-0 flex-1 overflow-auto p-3.5">
          <WrapUpCard V={V} />
        </div>
      )}
    </aside>
  );
}
