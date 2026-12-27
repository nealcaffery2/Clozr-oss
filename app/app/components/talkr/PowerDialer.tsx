'use client';

/**
 * The power dialer: a desk built around a list, the way CallTools, Mojo and
 * ReadyMode lay one out. Session bar on top (what the session is doing, its
 * numbers, Next / Pause / End). Since the 2026-11-27 console it shares the
 * Dialer's desk (DialerDesk.tsx): the dark phone on the left (its second tab
 * is the batch's lines, the session's numbers and who is up next), the setup
 * in the centre before a start, then the live lines strip over the person on
 * the line, and the record and thread on the right.
 *
 * Every list runs on Talkr's server (app/clozr/usePowerDialer.ts): the
 * browser carries one live line and never decides who to ring. This file is
 * the surface only. Keys: N next, P pause, E end, M mute, D drop voicemail;
 * digits belong to the outcome picker.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { useDialerView, setDialerView, type DialerView } from '@/lib/dialer-view';
import { DIAL_MODES, HOTKEYS, MAX_LINES_PER_REP, clampLines, clock, lineIsLive, lineStateLabel, type DialLine, type DialMode } from '@/lib/power-dialer';
import { DIAL_PREFS_CHANGED, readPrefs, savePrefs, talkTime } from '@/lib/dial-session';
import { dialerReadiness, type ReadinessItem } from '@/lib/dialer-readiness';
import { formatPhone, toE164 } from '@/lib/talkr-web/time';
import type { CampaignQueueLeadDto } from '@/lib/talkr-web/api';
import { useSoftphone } from './softphoneAdapter';
import { TopBar } from './TopBar';
import { ActiveCall } from './ActiveCall';
import { MonitorCard } from './Supervision';
import { Facts, PitchCard } from './RecordRail';
import { Icon } from './Icon';
import { Button, Card } from './ui';
import { IosSegmented } from './ios';
import type { ClozrRecord } from './CallContext';
import { openReach } from '@/app/components/record/reach';
import { useReadinessFacts, useReadinessFix } from './DialerReadiness';
import { openVoicemailRecorder } from './VoicemailDrop';
import { useCallScripts } from './DialerScreen';
import { TalkrNotSignedIn, WrapUpCard } from './DialerParts';
import { DeskDialog, FloorStrip, PhoneConsole, RecordCentre, RecordRight, type PhoneTab } from './DialerDesk';
import { RvmPanel } from './RvmPanel';
import { TalkrMark } from '@/app/components/brand/TalkrMark';
import '@/app/clozr/power-dialer.css';

/* ── The switch at the top of the Dialer: the phone, or this ─────────────── */

export function DialerViewToggle() {
  const view = useDialerView();
  return (
    <IosSegmented<DialerView>
      value={view}
      onChange={setDialerView}
      ariaLabel="Dialer view"
      options={[
        { value: 'phone', label: 'Phone' },
        { value: 'power', label: 'Power dialer' },
        { value: 'predictive', label: 'Predictive dialer' },
      ]}
    />
  );
}

/** The mode the page is showing. Predictive is its own face of the Dialer, not a setting inside the power dialer. */
function useDialMode(): DialMode {
  return useDialerView() === 'predictive' ? 'predictive' : 'power';
}

/* ── Session state, in one word ───────────────────────────────────────────── */

type Tone = 'off' | 'ring' | 'live' | 'stop';

/** A line still costing attention (dialing, ringing, on the line). */
const liveLine = (l: DialLine) => lineIsLive(l.state);

function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/* ── The page ─────────────────────────────────────────────────────────────── */

export function PowerDialerScreen({ V }: { V: ClozrView }) {
  const pd = V.talkrPhone.session;
  const pageMode = useDialMode();
  const { callState, authed, active, team, monitor } = useSoftphone();
  const running = !!pd.session;
  const paused = pd.session?.state === 'paused';
  const callUp = callState !== 'idle' || V.callState !== 'idle';
  const wrapping = callState === 'wrapup' || V.callState === 'wrap';
  // A batch still ringing is not a call. The rep's own line is open, waiting
  // for whoever answers first, and the softphone counts that as a call from
  // the moment Next is pressed: the bar said "On the line with" the first
  // name on the batch and the rail held that one record while three people
  // rang and nobody had answered (2026-11-24).
  const spPhase = V.talkrPhone.sp.phase;
  const batchOut = running && V.phoneEnabled && !wrapping && !pd.winner && (spPhase === 'connecting' || spPhase === 'ringing');
  const onCall = callUp && !wrapping && !batchOut;
  const ringing = running && (batchOut || !callUp) && pd.lines.some(liveLine);
  const now = useNow(running);

  // The phone has its own screen: this page is the desk's.
  const isMobile = V.isMobile;
  const openPhone = useRef(V.openPhone);
  useEffect(() => { openPhone.current = V.openPhone; });
  useEffect(() => { if (isMobile) openPhone.current(); }, [isMobile]);

  // End is two presses: the first arms it for four seconds.
  const [endArmed, setEndArmed] = useState(false);
  useEffect(() => {
    if (!endArmed) return;
    const t = setTimeout(() => setEndArmed(false), 4000);
    return () => clearTimeout(t);
  }, [endArmed]);
  const confirmEnd = useCallback(() => {
    if (!endArmed) { setEndArmed(true); return; }
    setEndArmed(false);
    void pd.end();
  }, [endArmed, pd]);

  const canNext = running && !paused && !callUp && !pd.busy && !V.talkrPhone.extension.holdingSoftphone;
  const next = useCallback(() => { if (canNext) void pd.next(); }, [canNext, pd]);
  const pauseOrResume = useCallback(() => { if (running) void (paused ? pd.resume() : pd.pause()); }, [running, paused, pd]);

  // Keys (N P E M D): components/talkr/CallHotkeys.tsx presses the bar's own buttons, so a key is that button's click.

  // The number on screen: the live call's other party, or who the batch is ringing.
  const callPhone = batchOut ? null : active
    ? (active.record.direction === 'outbound' ? active.record.to_number : active.record.from_number)
    : callUp ? (toE164(V.callTarget?.phone ?? '') || null) : null;
  const winner = pd.winner;
  // One line out: that person is the screen. Several: each gets a card (BatchPop) until one answers.
  const solo = batchOut && pd.lines.length === 1 ? pd.lines[0]! : null;
  const phone = batchOut
    ? (solo ? toE164(solo.phone) : null)
    : callPhone || (winner ? toE164(winner.phone) : null) || (pd.upNext[0]?.phone ? toE164(pd.upNext[0].phone) : null);
  const record: ClozrRecord | null = batchOut ? (phone ? V.dialerRecordFor(phone) : null) : callUp ? V.callRecord : phone ? V.dialerRecordFor(phone) : null;
  const activeCallId = authed && active && active.record.id && active.record.id !== 'unknown' && active.record.id !== 'demo' ? active.record.id : undefined;
  const scripts = useCallScripts(V, { authed, activeCallId, phone, record });

  const openText = (p?: unknown) => {
    const box = document.querySelector<HTMLTextAreaElement>('.dial-texts .composer-pill textarea, #dial-text-draft');
    if (box && typeof p === 'string' && phone && toE164(p) === phone) return box.focus();
    return typeof p === 'string' && p ? openReach('text', { name: '', phone: p }) : V.goInbox();
  };

  // What the bar says.
  const who = winner?.name ?? V.callTarget?.name ?? null;
  const tone: Tone = !running ? 'off' : paused ? 'stop' : onCall ? 'live' : ringing || pd.busy || pd.countdown !== null ? 'ring' : 'off';
  const title = !running
    ? 'No session running'
    : paused ? 'Paused'
      : onCall && who ? `On the line with ${who}`
        : wrapping ? 'Wrapping up'
          : pd.countdown !== null ? `Next batch in ${pd.countdown}`
            : ringing ? `Ringing ${pd.lines.filter(liveLine).length} ${pd.lines.filter(liveLine).length === 1 ? 'line' : 'lines'}`
              : pd.busy ? 'Dialing'
                : pd.idle ? 'Nobody to dial'
                  : 'Ready for the next batch';
  const listName = pd.campaign?.name.replace(/^CLOZR list · /, '') ?? '';
  const subtitle = running
    ? [listName, `${pd.dialMode === 'predictive' ? 'Predictive' : 'Power'} · ${pd.lineCount} ${pd.lineCount === 1 ? 'line' : 'lines'}`, pd.amd ? 'Machines hear your voicemail' : 'Machines ring through'].filter(Boolean).join(' · ')
    : pageMode === 'predictive' ? 'Pick a list, lines and a voicemail. It dials on by itself after each call.' : 'Pick a list, lines and a voicemail. You press Next between calls.';

  const s = pd.stats;
  const rate = (n: number | null) => (n === null ? '–' : `${n}%`);
  /** Talkr is holding this session under the lines the rep asked for. */
  const linesHeld = pd.lineLimit !== null && pd.lineLimit < MAX_LINES_PER_REP && pd.lineLimit < (pd.campaign?.settings.parallelLines ?? 1);

  const drop = !!readPrefs(V.floorWorkspaceId, V.floorMe).vmClipId;
  // The phone's tabs: a session opens on its lines; a call brings its controls forward (PhoneConsole).
  const [tab, setTab] = useState<PhoneTab>(running ? 'queue' : 'keypad');
  const [tabFor, setTabFor] = useState(running);
  if (tabFor !== running) { setTabFor(running); setTab(running ? 'queue' : 'keypad'); }
  const [digits, setDigits] = useState('');
  const [rvm, setRvm] = useState(false);
  // Several lines out and nobody has answered: a card for each person ringing, where the record goes once one does.
  const manyRinging = batchOut && !solo;

  return (
    <>
      <TopBar title="Dialer" subtitle={subtitle} titleSlot={<DialerViewToggle />} />
      <TalkrNotSignedIn V={V} />

      {/* ── Session bar ───────────────────────────────────────────────── */}
      {(running || pd.error || pd.idle) && (
      <div className="pd-bar" data-tone={tone}>
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="pd-state" role="status" aria-live="polite">
            <span className="pd-dot" data-tone={tone} aria-hidden />
            <h2 className="pd-title">{title}</h2>
          </div>
          {running ? (
            <div className="pd-inline">
              <span><b>{s.dialed}</b> dialed</span>
              <span><b>{s.connected}</b> connected{s.contactRate !== null && <> · {rate(s.contactRate)}</>}</span>
              <span><b>{s.abandoned}</b> abandoned{s.abandonRate !== null && <> · {rate(s.abandonRate)}</>}</span>
              {s.remaining !== null && <span><b>{s.remaining}</b> left</span>}
            </div>
          ) : null}
          {(pd.error || pd.idle) && (
            <p className="pd-sub" role={pd.error ? 'alert' : undefined} style={{ color: pd.error ? 'var(--red)' : 'var(--text)', whiteSpace: 'normal' }}>{pd.error ?? pd.idle}</p>
          )}
          {/* Its own line: an error or "nobody to dial" must not hide why the lines dropped. */}
          {running && (pd.capNote || linesHeld) && (
            <p className="pd-sub" style={{ color: 'var(--amber)', whiteSpace: 'normal' }}>{pd.capNote ?? `Held to ${pd.lineLimit} ${pd.lineLimit === 1 ? 'line' : 'lines'}: abandoned calls are near the 3% cap. It opens up again as answered calls bring the rate down.`}</p>
          )}
        </div>
        {running && (
          <div className="pd-controls">
            <LineStepper value={pd.lineCount} max={pd.lineLimit} onChange={(n) => void pd.setLineCount(n)} disabled={pd.busy} />
            {pd.countdown !== null ? (
              <Button tone="ghost" onClick={pd.cancelCountdown}>Stop the countdown</Button>
            ) : (
              <Button hotkey="pause" tone="ghost" onClick={pauseOrResume} disabled={pd.busy}>
                <Icon name={paused ? 'play' : 'pause'} size={13} />
                {paused ? 'Resume' : 'Pause'}<span className="pd-kbd">P</span>
              </Button>
            )}
            <Button hotkey="end" tone={endArmed ? 'red' : 'ghost'} onClick={confirmEnd} disabled={pd.busy} title={endArmed ? 'Press again to end the session' : 'End the session'}>
              {endArmed ? 'End session?' : <>End<span className="pd-kbd">E</span></>}
            </Button>
            <Button hotkey="next" tone="green" onClick={next} disabled={!canNext} title={batchOut ? 'This batch is still ringing' : callUp ? 'Finish the call on the line first' : paused ? 'Resume first' : 'Ring the next batch'} style={{ minWidth: 112 }}>
              <Icon name="phone" size={13} />
              Next<span className="pd-kbd" style={{ borderColor: 'rgba(255,255,255,.6)', opacity: 0.9 }}>N</span>
            </Button>
          </div>
        )}
      </div>
      )}

      {V.isMobile ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 p-6 text-center">
          <Card className="flex w-full max-w-sm flex-col items-center gap-3" style={{ padding: '22px 18px' }}>
            <Icon name="phone" size={22} style={{ color: 'var(--accent)' }} />
            <span style={{ font: '600 15px/1.3 var(--sans)' }}>The phone runs the list</span>
            <span style={{ font: '400 13px/1.45 var(--sans)', color: 'var(--muted)' }}>Start a session from the Queue tab; its controls sit above the keypad.</span>
            <button type="button" onClick={() => V.openPhone()} className="w-full" style={{ height: 50, borderRadius: 14, border: 0, background: 'var(--accent)', color: '#fff', font: '600 17px/1 var(--sans)', cursor: 'pointer' }}>
              Open phone
            </button>
          </Card>
        </div>
      ) : (
        <div className="dial-desk flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="dcn-body">
            <PhoneConsole
              V={V} phone={phone} tab={tab} setTab={setTab} digits={digits} setDigits={setDigits} onText={openText} onRvm={() => setRvm(true)}
              call={callUp && !batchOut ? (wrapping ? <WrapUpCard V={V} /> : monitor ? <MonitorCard /> : active ? <ActiveCall variant="console" team={team} onText={openText} recording={V.rec} onDock={() => V.goHome()} onPopOut={() => { V.goHome(); V.openDialer(); }} /> : null) : null}
              lines={running ? (
                <div className="dcn-pad" style={{ gap: 10 }}>
                  <LinesCard lines={pd.lines} slots={pd.lineCount} now={now} drop={drop} empty={pd.idle ? 'The list is done.' : paused ? 'Paused. Resume to keep dialing.' : pd.countdown !== null ? 'The next batch dials itself.' : 'Nothing ringing. Press Next.'} />
                  <StatsCard V={V} />
                  <UpNextCard leads={pd.upNext} />
                </div>
              ) : undefined}
            />
            {!running ? (
              // Before a start: the setup, as wide as the desk.
              <section className="dcn-centre" aria-label="Session setup">
                {pd.summary && <SummaryCard V={V} />}
                <SetupCard V={V} />
              </section>
            ) : (
              <>
                <RecordCentre
                  V={V} phone={manyRinging ? null : phone} record={manyRinging ? null : record} onCall={onCall} callUp={callUp && !batchOut} scripts={scripts}
                  top={<><LiveLines lines={pd.lines} now={now} drop={drop} />{(!callUp || batchOut) && <WaitingCard pd={pd} ringing={ringing} />}</>}
                />
                {manyRinging
                  ? <aside className="dcn-right" aria-label="Who is ringing"><div className="dcn-rec-card" style={{ maxHeight: 'none', flex: 1 }}><BatchPop V={V} lines={pd.lines} drop={drop} /></div></aside>
                  : <div className={onCall ? 'pd-onair' : undefined} style={{ display: 'contents' }}><RecordRight V={V} phone={phone} record={record} callUp={callUp && !batchOut} onText={openText} /></div>}
              </>
            )}
          </div>
          <FloorStrip V={V} />
          {rvm && <DeskDialog title="Ringless voicemail" onClose={() => setRvm(false)}><RvmPanel V={V} /></DeskDialog>}
        </div>
      )}
    </>
  );
}

/* ── Between batches ──────────────────────────────────────────────────────── */

function WaitingCard({ pd, ringing }: { pd: ClozrView['talkrPhone']['session']; ringing: boolean }) {
  // One shape for every state, so the script under it never moves. Next lives in the bar (and on N).
  const [heading, hint] = ringing || pd.busy
    ? [ringing ? 'Ringing' : 'Dialing', 'The first person to pick up is put through to you; the rest hear your voicemail or an identification message.']
    : pd.countdown !== null
      ? [`Next batch in ${pd.countdown}`, 'Predictive presses Next for you. Stop the countdown in the bar to take a breath.']
      : pd.session?.state === 'paused'
        ? ['Paused', 'Nothing dials until you resume. Your place in the list is kept.']
        : pd.idle
          ? ['Nobody to dial', pd.idle]
          : ['Ready', `Next rings ${pd.lineCount} ${pd.lineCount === 1 ? 'person' : 'people'} at once. Read the script while they ring; the lines panel shows who answers.`];
  return (
    <Card className="pd-wait flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h2 className="dial-h" style={{ fontVariantNumeric: 'tabular-nums' }}>{heading}</h2>
        <p className="dial-hint">{hint}</p>
      </div>
      <div className="pd-keys" aria-label="Keyboard shortcuts">
        {HOTKEYS.map((h) => <span key={h.key}><span className="pd-kbd" style={{ marginLeft: 0, marginRight: 4 }}>{h.key}</span>{h.does}</span>)}
      </div>
    </Card>
  );
}

/* ── Who is ringing ───────────────────────────────────────────────────────── */

const POP_FACTS: Record<ClozrRecord['kind'], string[]> = {
  seller: ['Why now', 'Asking', 'Last offer', 'ARV', 'MAO', 'Motivation', 'Timeline', 'Condition', 'Last touch'],
  buyer: ['Company', 'Buy box', 'Property type', 'Strategy', 'Last purchase', 'Latest offer', 'Last touch'],
};

/**
 * Several lines out at once: a card for each person while they ring, so the
 * rep knows who might pick up and, for a buyer queued from a deal, which house
 * they are about to pitch. The first to answer takes the whole rail.
 */
function BatchPop({ V, lines, drop }: { V: ClozrView; lines: DialLine[]; drop: boolean }) {
  const sorted = [...lines].sort((a, b) => Number(liveLine(b)) - Number(liveLine(a)));
  return (
    <div className="rr" role="list" aria-label="Who is ringing">
      {sorted.map((l) => {
        const rec = V.dialerRecordFor(l.phone);
        const facts = rec ? POP_FACTS[rec.kind].flatMap((k) => { const v = rec.facts.find(([label]) => label === k)?.[1]; return v ? [[k, v] as [string, string]] : []; }).slice(0, 4) : [];
        return (
          <section key={l.callId} role="listitem" className="rr-card pd-pop" data-live={liveLine(l)}>
            <div className="rr-head">
              <h2 className="rr-name">{rec?.name ?? l.name}</h2>
              <span className="pd-pop-state">{lineStateLabel(l.state, drop)}</span>
            </div>
            <p className="rr-meta">
              {rec ? `${rec.kind === 'buyer' ? 'Buyer' : 'Seller'}${rec.stage ? ` · ${rec.stage}` : ''}` : 'No CLOZR record'} · {formatPhone(l.phone)}
            </p>
            {rec?.kind === 'seller' && rec.address && <p className="rr-addr">{rec.address}</p>}
            {rec?.pitch && <PitchCard pitch={rec.pitch} compact />}
            <Facts rows={facts} />
            {rec && (
              <div className="rr-actions">
                <button type="button" className="rr-btn" onClick={rec.open}>Open record</button>
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

/* ── The live lines strip ─────────────────────────────────────────────────── */

/** How a line reads on the strip: its tone drives the animation (dialer-console.css .dcn-lc). */
function lineTone(state: DialLine['state'], drop: boolean): 'live' | 'ring' | 'vm' | 'hold' | 'dead' {
  if (state === 'talking') return 'live';
  if (state === 'dialing' || state === 'ringing') return 'ring';
  if (state === 'machine' && drop) return 'vm';
  // Answered while the rep was busy: they are hearing the recording.
  if (state === 'abandoned') return 'hold';
  return 'dead';
}

/** Every line of the batch across the top of the centre, each showing what it is doing right now. */
function LiveLines({ lines, now, drop }: { lines: DialLine[]; now: number; drop: boolean }) {
  if (!lines.length) return null;
  return (
    <div className="dcn-lv" role="list" aria-label="Live lines">
      {lines.map((l) => {
        const live = lineIsLive(l.state);
        const where = l.card?.property?.address_line1 || formatPhone(l.phone);
        return (
          <div key={l.callId} role="listitem" className="dcn-lc" data-tone={lineTone(l.state, drop)}>
            <span className="dcn-lvi" aria-hidden><i /><i /><i /></span>
            <span style={{ minWidth: 0 }}><b>{l.name}</b><span className="dcn-meta" title={l.from ? `From ${l.from}` : undefined}>{where}</span></span>
            <span className="dcn-lvs">{lineStateLabel(l.state, drop)}{live ? ` · ${clock((now - l.since) / 1000)}` : ''}</span>
            <span className="dcn-lvbar" aria-hidden><i /></span>
          </div>
        );
      })}
    </div>
  );
}

/* ── The lines of the batch ───────────────────────────────────────────────── */

function LinesCard({ lines, slots, now, drop, empty }: { lines: DialLine[]; slots: number; now: number; drop: boolean; empty: string }) {
  const order = (l: DialLine) => (l.state === 'talking' ? 0 : lineIsLive(l.state) ? 1 : 2);
  const sorted = [...lines].sort((a, b) => order(a) - order(b));
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="dial-h">Lines</h2>
        {lines.length > 0 && <span className="dial-label" style={{ fontVariantNumeric: 'tabular-nums' }}>{lines.filter(liveLine).length} of {lines.length} live</span>}
      </div>
      {/* Room for a full batch whether or not one is up, so the cards below hold still. */}
      {sorted.length === 0 ? (
        <p className="dial-hint" style={{ minHeight: Math.max(1, slots) * 53 - 2 }}>{empty}</p>
      ) : (
        <ul className="pd-lines" aria-label="Lines in this batch" style={{ minHeight: Math.max(1, slots) * 53 - 2 }}>
          {sorted.map((l) => {
            const live = lineIsLive(l.state);
            const city = l.card?.property ? [l.card.property.city, l.card.property.state].filter(Boolean).join(', ') : '';
            return (
              <li key={l.callId} className="pd-line" data-state={l.state} data-live={live}>
                <span className="pd-line-name">{l.name}</span>
                <span className="pd-line-meta" title={l.from ? `From ${l.from}` : undefined}>
                  {formatPhone(l.phone)}{city && ` · ${city}`}
                </span>
                <span className="pd-line-state">
                  <span className="pd-line-word">{lineStateLabel(l.state, drop)}</span>
                  {live && <span className="pd-line-clock">{clock((now - l.since) / 1000)}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/* ── The session's numbers ────────────────────────────────────────────────── */

function StatsCard({ V }: { V: ClozrView }) {
  const pd = V.talkrPhone.session;
  const s = pd.stats;
  const t = pd.tally;
  const pct = (n: number | null) => (n === null ? '–' : `${n}%`);
  const abandonTone = s.abandonRate === null ? undefined : s.abandonRate >= 3 ? 'bad' : s.abandonRate >= 2 ? 'warn' : undefined;
  return (
    <Card className="flex flex-col gap-2">
      <h2 className="dial-h">This session</h2>
      <dl className="pd-stats pd-stats-grouped">
        <div className="pd-stat"><dt>Dialed</dt><dd>{s.dialed}</dd></div>
        <div className="pd-stat"><dt>Connected</dt><dd>{s.connected}{s.contactRate !== null && <small>{pct(s.contactRate)}</small>}</dd></div>
        <div className="pd-stat"><dt>Machines</dt><dd>{s.machines}</dd></div>
        <div className="pd-stat" data-tone={abandonTone}><dt>Abandoned</dt><dd>{s.abandoned}<small>{s.abandonRate === null ? 'cap 3%' : `${pct(s.abandonRate)} · cap 3%`}</small></dd></div>
        <div className="pd-stat"><dt>Talk time</dt><dd>{talkTime(s.talkSeconds)}</dd></div>
        <div className="pd-stat"><dt>Per call</dt><dd>{s.avgTalkSeconds === null ? '–' : talkTime(s.avgTalkSeconds)}</dd></div>
        <div className="pd-stat"><dt>Pace</dt><dd>{s.dialsPerHour === null ? '–' : <>{s.dialsPerHour}<small>/hr</small></>}</dd></div>
        <div className="pd-stat"><dt>Left in list</dt><dd>{s.remaining ?? '–'}</dd></div>
        <div className="pd-stat"><dt>Appointments</dt><dd>{t.appointments}</dd></div>
        <div className="pd-stat"><dt>Offer-ready</dt><dd>{t.offers}</dd></div>
        <div className="pd-stat"><dt>Follow-ups</dt><dd>{t.followUps}</dd></div>
        <div className="pd-stat" data-tone={t.dnc ? 'bad' : undefined}><dt>Do not call</dt><dd>{t.dnc}</dd></div>
      </dl>
    </Card>
  );
}

/* ── Who is next ──────────────────────────────────────────────────────────── */

function UpNextCard({ leads }: { leads: CampaignQueueLeadDto[] }) {
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="dial-h">Up next</h2>
        <span className="dial-label">In order</span>
      </div>
      {leads.length === 0 ? (
        <p className="dial-hint">Nobody left that can be dialed right now.</p>
      ) : (
        <ol className="flex flex-col" aria-label="Up next">
          {leads.map((l, i) => {
            const where = [l.address, [l.city, l.state].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
            return (
              <li key={l.campaign_lead_id} className="pd-next">
                <span className="pd-next-n">{i + 1}</span>
                <span className="pd-next-name">{l.name ?? (l.phone ? formatPhone(l.phone) : 'Lead')}</span>
                <span className="pd-next-sub">{where || (l.phone ? formatPhone(l.phone) : '')}</span>
                {l.attempts > 0 && <span className="pd-next-try" title={`${l.attempts} ${l.attempts === 1 ? 'try' : 'tries'} so far`}>Try {l.attempts + 1}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}

/* ── After a session ──────────────────────────────────────────────────────── */

function SummaryCard({ V }: { V: ClozrView }) {
  const pd = V.talkrPhone.session;
  const sum = pd.summary;
  if (!sum) return null;
  const s = sum.stats;
  const t = sum.tally;
  const pct = (n: number | null) => (n === null ? '–' : `${n}%`);
  return (
    <Card className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="dial-h min-w-0 truncate" title={sum.title}>{sum.title}</h2>
        <span className="dial-label flex-none whitespace-nowrap">{sum.how === 'finished' ? 'Finished' : 'Ended'} · {sum.mode === 'predictive' ? 'Predictive' : 'Power'} · {sum.lines} {sum.lines === 1 ? 'line' : 'lines'}</span>
      </div>
      <dl className="pd-stats">
        <div className="pd-stat"><dt>Dialed</dt><dd>{s.dialed}</dd></div>
        <div className="pd-stat"><dt>Connected</dt><dd>{s.connected}{s.contactRate !== null && <small>{pct(s.contactRate)}</small>}</dd></div>
        <div className="pd-stat"><dt>Machines</dt><dd>{s.machines}</dd></div>
        <div className="pd-stat"><dt>Abandoned</dt><dd>{s.abandoned}{s.abandonRate !== null && <small>{pct(s.abandonRate)}</small>}</dd></div>
        <div className="pd-stat"><dt>Talk time</dt><dd>{talkTime(s.talkSeconds)}</dd></div>
        <div className="pd-stat"><dt>On the list</dt><dd>{clock(s.elapsedSeconds)}</dd></div>
        <div className="pd-stat"><dt>Appointments</dt><dd>{t.appointments}</dd></div>
        <div className="pd-stat"><dt>Offer-ready</dt><dd>{t.offers}</dd></div>
        <div className="pd-stat"><dt>Follow-ups</dt><dd>{t.followUps}</dd></div>
        <div className="pd-stat"><dt>Not interested</dt><dd>{t.notInterested}</dd></div>
        <div className="pd-stat"><dt>Wrong numbers</dt><dd>{t.wrong}</dd></div>
        <div className="pd-stat"><dt>Do not call</dt><dd>{t.dnc}</dd></div>
      </dl>
      <Button tone="ghost" onClick={pd.dismissSummary} style={{ alignSelf: 'flex-start' }}>Done</Button>
    </Card>
  );
}

/* ── Setup ────────────────────────────────────────────────────────────────── */

function LineStepper({ value, onChange, disabled = false, compact = false, max = null }: { value: number; onChange: (n: number) => void; disabled?: boolean; compact?: boolean; max?: number | null }) {
  const top = Math.min(MAX_LINES_PER_REP, max ?? MAX_LINES_PER_REP);
  return (
    <span className="pd-stepper" role="group" aria-label="Lines per batch" title="How many people ring at once. The first to answer is yours; the rest hear your voicemail.">
      <button type="button" aria-label="One line fewer" disabled={disabled || value <= 1} onClick={() => onChange(clampLines(value - 1))}><Icon name="minus" size={13} /></button>
      <output aria-live="polite">{value}{compact ? '' : value === 1 ? ' line' : ' lines'}</output>
      <button type="button" aria-label="One line more" disabled={disabled || value >= top} title={max !== null && value >= top && top < MAX_LINES_PER_REP ? 'Held here by the abandonment cap' : undefined} onClick={() => onChange(clampLines(value + 1))}><Icon name="plus" size={13} /></button>
    </span>
  );
}

function ReadinessRow({ item, busy, onFix }: { item: ReadinessItem; busy: boolean; onFix: (a: NonNullable<ReadinessItem['fix']>['action']) => void }) {
  return (
    <li className="pd-check" data-state={item.state}>
      <Icon name={item.state === 'ok' ? 'check' : 'x'} size={14} style={{ flex: 'none', marginTop: 2 }} />
      <span className="min-w-0 flex-1">
        {item.title}
        <small>{item.detail}</small>
      </span>
      {item.fix && item.state !== 'ok' && (
        <Button tone="ghost" className="pd-check-fix" disabled={busy} onClick={() => onFix(item.fix!.action)} style={{ padding: '5px 9px', font: '600 11.5px/1 var(--sans)' }}>
          {item.fix.label}
        </Button>
      )}
    </li>
  );
}

const WEBM = /\.webm$/i;

function SetupCard({ V }: { V: ClozrView }) {
  const pd = V.talkrPhone.session;
  const ws = V.floorWorkspaceId;
  const uid = V.floorMe;
  const [prefsRev, setPrefsRev] = useState(0);
  useEffect(() => {
    const on = () => setPrefsRev((n) => n + 1);
    window.addEventListener(DIAL_PREFS_CHANGED, on);
    return () => window.removeEventListener(DIAL_PREFS_CHANGED, on);
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const prefs = useMemo(() => readPrefs(ws, uid), [ws, uid, prefsRev]);
  const { facts, clips, reload, recheckMic } = useReadinessFacts(V);
  const noop = useCallback(() => undefined, []);
  const { fix, fixing } = useReadinessFix(V, recheckMic, noop);
  useEffect(() => { void reload(); recheckMic(); }, [reload, recheckMic]);

  const queueCount = V.callQueueCount;
  const sources = useMemo(() => [
    { id: 'queue', title: V.callQueueManual ? 'Your call queue' : 'Today', count: queueCount },
    ...pd.campaigns.map((c) => ({ id: c.id, title: c.name, count: c.lead_counts?.pending ?? null })),
  ], [V.callQueueManual, queueCount, pd.campaigns]);
  const [source, setSource] = useState('queue');
  const picked = sources.find((x) => x.id === source) ?? sources[0]!;
  // Power or predictive is the face of the Dialer the rep is on (the switch in the title bar).
  const mode = useDialMode();
  const [lines, setLines] = useState(prefs.lines);
  const [includeExhausted, setIncludeExhausted] = useState(prefs.includeExhausted);
  const [amd, setAmd] = useState(true);
  const [vmPick, setVmPick] = useState<number | null | undefined>(undefined);
  const recorded = clips.filter((c) => !!c.audio_path && !WEBM.test(c.audio_path));
  const mine = recorded.filter((c) => !!uid && c.created_by === uid);
  const remembered = recorded.some((c) => c.id === prefs.vmClipId) ? prefs.vmClipId : null;
  const vmClipId = vmPick !== undefined ? vmPick : remembered ?? (mine[mine.length - 1] ?? recorded[0])?.id ?? null;
  const items = facts ? dialerReadiness(facts, mode) : [];
  const blocked = items.some((i) => i.state === 'missing') || picked.count === 0 || !!pd.session;

  const start = () => {
    if (blocked) return;
    const n = clampLines(lines);
    savePrefs(ws, uid, { mode, depth: prefs.depth, vmClipId, lines: n, includeExhausted });
    if (picked.id === 'queue') void V.startQueue(mode, n, amd);
    else void pd.start(picked.id, mode, n, { title: picked.title, amd });
  };

  const modeName = mode === 'predictive' ? 'Predictive' : 'Power';
  return (
    <div className="dcn-card dcn-setup">
      <div className="dcn-hd">
        <div>
          <h2 className="dcn-name" style={{ fontSize: 18 }}>{modeName} session</h2>
          <span className="dcn-meta">{DIAL_MODES.find((m) => m.id === mode)?.hint}</span>
        </div>
        <span className="flex items-center gap-1.5 dcn-meta"><TalkrMark size={12} /> Calls rotate across your own numbers, local area code first.</span>
      </div>
      <div className="dcn-s2">
        <div>
          <h3 className="dcn-ct">List to call</h3>
          <div role="radiogroup" aria-label="List to dial">
            {sources.map((x) => (
              <label key={x.id} className="dcn-lrow">
                <input type="radio" name="dcn-list" checked={picked.id === x.id} onChange={() => setSource(x.id)} />
                <span><b>{x.title}</b></span>
                <b>{x.count ?? ''}</b>
              </label>
            ))}
          </div>
          {picked.count === 0 && <p className="dcn-meta" style={{ color: 'var(--amber)', margin: '6px 0 0' }}>Nobody is on this list. Add people to your queue first.</p>}

          <h3 className="dcn-ct" style={{ marginTop: 14 }}>How it calls</h3>
          <div className="dcn-reb" style={{ marginTop: 8 }}>
            <LineStepper value={lines} onChange={setLines} />
            <span className="dcn-meta">{lines === 1 ? 'One person at a time.' : `${lines} ring together; the first to answer is yours.`}</span>
          </div>
          {facts && !facts.callerId && <p className="dcn-meta" style={{ color: 'var(--amber)', margin: '6px 0 0' }}>You have no line of your own, so calls go out on the office numbers.</p>}
          <div className="dcn-reb" style={{ marginTop: 8 }}>
            <label className="dcn-meta" htmlFor="dcn-vm">Voicemail on a machine</label>
            <select id="dcn-vm" value={vmClipId ?? ''} onChange={(e) => setVmPick(e.target.value ? Number(e.target.value) : null)} className="sp-select min-w-0 flex-1" style={{ font: '500 12.5px/1 var(--sans)' }}>
              <option value="">None (hang up)</option>
              {recorded.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button type="button" className="dcn-gh" onClick={openVoicemailRecorder} title="Record a new voicemail">Record</button>
          </div>
        </div>
        <div>
          <h3 className="dcn-ct">Skip these people</h3>
          <label className="dcn-lrow">
            <input type="checkbox" checked={!includeExhausted} onChange={(e) => setIncludeExhausted(!e.target.checked)} />
            <span><b>People already at 3 passes</b><br /><span className="dcn-meta">Exhausted on the call list. Untick to include them.</span></span>
            <span className="dcn-meta">{includeExhausted ? 'off' : 'on'}</span>
          </label>
          <label className="dcn-lrow">
            <input type="checkbox" checked={amd} onChange={(e) => setAmd(e.target.checked)} />
            <span><b>Answering machines</b><br /><span className="dcn-meta">{amd ? 'A machine hears your voicemail, or a hang up; you only get people.' : 'Off: machines ring through to you.'}</span></span>
            <span className="dcn-meta">{amd ? 'on' : 'off'}</span>
          </label>
          {/* What the start already leaves out (useClozr dialOnTalkr): always on, so listed, not switched. */}
          {SKIP_RULES.map(([name, sub]) => (
            <div key={name} className="dcn-lrow" data-fixed>
              <input type="checkbox" checked readOnly disabled aria-label={`${name}, always on`} />
              <span><b>{name}</b><br /><span className="dcn-meta">{sub}</span></span>
              <span className="dcn-meta">always</span>
            </div>
          ))}
          {items.length > 0 && (
            <>
              <h3 className="dcn-ct" style={{ marginTop: 14 }}>Before you start</h3>
              <ul className="flex flex-col">
                {items.map((it) => <ReadinessRow key={it.key} item={it} busy={!!fixing} onFix={(a) => void fix(a)} />)}
              </ul>
            </>
          )}
        </div>
      </div>
      {pd.error && <p className="dcn-meta" role="alert" style={{ color: 'var(--red)', margin: 0 }}>{pd.error}</p>}
      <div className="dcn-sum">
        <span className="dcn-will">{picked.count ?? ''}</span>
        <span><b>{picked.count === null ? picked.title : `on ${picked.title}`}</b><br /><span className="dcn-meta">The skip rules apply when it starts, and it says how many it left out.</span></span>
        <span className="dcn-sp" />
        <button type="button" className="dcn-pri" style={{ height: 40, padding: '0 18px', fontSize: 14 }} onClick={start} disabled={blocked || pd.busy}
          title={pd.session ? 'A session is already running' : blocked ? 'Fix what is listed under Before you start first' : undefined}>
          {pd.busy ? 'Starting…' : `Start ${modeName.toLowerCase()} session`}
        </button>
      </div>
    </div>
  );
}

/** Who a session start leaves out today, whatever is ticked: each is enforced where the list is built (app/clozr/useClozr.ts dialOnTalkr). */
const SKIP_RULES: [string, string][] = [
  ['Anyone the queue already dialed today', 'A stopped queue started again picks up where it left off. One try a day.'],
  ['Leads a teammate has claimed', 'No two reps on the same seller.'],
  ['Buyers a teammate has talked to since they were queued', 'They come off your queue.'],
  ['Blacklisted people', 'Never dialed, from any list.'],
];

/* ── The phone's strip ────────────────────────────────────────────────────── */

export function PowerDialerStrip({ V }: { V: ClozrView }) {
  const pd = V.talkrPhone.session;
  const { callState } = useSoftphone();
  if (!pd.session) return null;
  const paused = pd.session.state === 'paused';
  const callUp = callState !== 'idle';
  const live = pd.lines.filter(liveLine).length;
  const s = pd.stats;
  const title = paused ? 'Paused' : callUp ? (pd.winner?.name ?? 'On a call') : pd.countdown !== null ? `Next in ${pd.countdown}` : live ? `Ringing ${live}` : pd.idle ? 'Nobody to dial' : 'Ready';
  const canNext = !paused && !callUp && !pd.busy;
  return (
    <div className="pd-strip" data-live={callUp} role="status">
      <span className="pd-strip-text">
        <span className="pd-strip-title">{title}</span>
        <span className="pd-strip-sub">{s.dialed} dialed · {s.connected} connected · {pd.lineCount} {pd.lineCount === 1 ? 'line' : 'lines'}{s.remaining !== null ? ` · ${s.remaining} left` : ''}</span>
      </span>
      <span className="pd-strip-btns">
        <button type="button" className="phone-iconbtn" aria-label={paused ? 'Resume' : 'Pause'} disabled={pd.busy} onClick={() => void (paused ? pd.resume() : pd.pause())}><Icon name={paused ? 'play' : 'pause'} size={18} /></button>
        <button type="button" className="phone-iconbtn" aria-label="End session" onClick={() => { if (window.confirm('End the session?')) void pd.end(); }}><Icon name="x" size={18} /></button>
        <button type="button" className="phone-iconbtn" aria-label="Next batch" disabled={!canNext} onClick={() => void pd.next()} style={{ background: canNext ? 'var(--phone-mint)' : undefined, color: canNext ? '#fff' : undefined }}><Icon name="phone" size={18} /></button>
      </span>
    </div>
  );
}
