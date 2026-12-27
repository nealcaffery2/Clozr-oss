'use client';

/**
 * The Dialer console (2026-11-27): the pieces the Dialer screen's three faces
 * (phone, power, predictive) are laid out from. A dark phone on the left, the
 * person and the call in the centre, the record and the thread on the right.
 *
 * Everything here is layout over what already existed: the dial box and its
 * search (DialerParts), the call card (ActiveCall), the caller ID choices
 * (CallerIdPicker), the queue, the thread, the script and the coach. Styles:
 * app/clozr/dialer-console.css.
 */

import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { duration, formatPhone, toE164, zoneForNumber } from '@/lib/talkr-web/time';
import { callerOverrideFor, setCallerOverride } from '@/lib/caller-spin';
import { everyWhileVisible } from '@/lib/visible-timer';
import { outcomeByKey, stageBarIndex, type OutcomeKey } from '@/lib/call-outcomes';
import { theirNumber } from '@/lib/missed-calls';
import { dialKindLabel, dialTarget } from '@/lib/dial-lookup';
import { type Contact } from '@/lib/contact-search';
import { TalkrCallRecording } from '@/app/components/record/CallRecording';
import { shortTime } from '@/app/components/inbox/CallsList';
import { Inbox } from '@/app/clozr/screens/Inbox';
import { useSoftphone } from './softphoneAdapter';
import { Icon } from './Icon';
import { CallerIdMenu, callerIdLabel } from './CallerIdPicker';
import { DialBlock, LiveCallCard, NotesCard, QueueList, useDialLookup, useRecentRows } from './DialerParts';
import type { ClozrRecord } from './CallContext';
import { CallProfileCard } from './CallProfileCard';
import { CampaignsPanel } from './Campaigns';
import { DialerTexts } from './DialerTexts';
import { LiveCoach } from './LiveCoach';
import { ProspectTime } from './ProspectTime';
import { PitchCard, RecordRail } from './RecordRail';
import { ScriptPanel } from './ScriptPanel';
import { LiveCallsStrip } from './Supervision';
import { setRepOutcome } from './AutoWrapUp';
import { useCallMorph } from './CallBar';
import { CreateProfileCard, type useCallScripts } from './DialerScreen';
import '@/app/clozr/dialer-console.css';

export type PhoneTab = 'keypad' | 'queue' | 'recent' | 'voicemail';

/**
 * The phone: Keypad, Queue (Lines while a session runs), Recent, Voicemail,
 * and the number calls and texts leave from. `call` is the call's own
 * controls once one is up; it takes the Keypad tab.
 */
export function PhoneConsole({ V, digits, setDigits, onText, onRvm, call, lines, phone, tab, setTab }: {
  V: ClozrView;
  tab: PhoneTab;
  setTab: (t: PhoneTab) => void;
  /** The number on screen (the call, or the record that is open), for the caller ID it defaults to. */
  phone: string | null;
  digits: string;
  setDigits: (d: string) => void;
  onText: (phone: string) => void;
  onRvm: () => void;
  call: ReactNode | null;
  /** A running session's lines and who is next: the second tab reads Lines. */
  lines?: ReactNode;
}) {
  // A call that comes up brings its controls forward.
  const [wasUp, setWasUp] = useState(!!call);
  if (wasUp !== !!call) { setWasUp(!!call); if (call) setTab('keypad'); }
  const pick = (e164: string) => { setDigits(e164.replace(/\D/g, '').slice(-10)); setTab('keypad'); };
  // The call moving here from the footer bar or the pop-up glides in (CallBar.useCallMorph).
  const morph = useRef<HTMLElement>(null);
  useCallMorph(morph, !!call);
  const tabs: [PhoneTab, string][] = [['keypad', 'Keypad'], ['queue', lines ? 'Lines' : V.callQueueCount ? `Queue ${V.callQueueCount}` : 'Queue'], ['recent', 'Recent'], ['voicemail', V.voicemails.length ? `Voicemail ${V.voicemails.length}` : 'Voicemail']];
  return (
    <aside ref={morph} className="dcn-phone" aria-label="Phone">
      <div className="dcn-ptabs" role="tablist" aria-label="Phone">
        {tabs.map(([id, label]) => (
          <button key={id} type="button" role="tab" id={`dcn-tab-${id}`} aria-selected={tab === id} aria-controls="dcn-pane" onClick={() => setTab(id)}>{label}</button>
        ))}
      </div>
      <div id="dcn-pane" role="tabpanel" aria-labelledby={`dcn-tab-${tab}`} className="dcn-pane">
        {tab === 'keypad' && (call ?? (
          <div className="dcn-pad">
            <DialBlock V={V} digits={digits} setDigits={setDigits} error={null} keyboard onText={onText} variant="console" onRvm={onRvm} />
          </div>
        ))}
        {tab === 'queue' && (lines ?? <div className="dcn-pad"><QueueList V={V} /></div>)}
        {tab === 'recent' && <ConsoleRecent V={V} onPick={pick} />}
        {tab === 'voicemail' && <ConsoleVoicemail V={V} onText={onText} />}
      </div>
      <CallerFoot V={V} phone={phone} />
    </aside>
  );
}

const PhoneGlyph = () => <Icon name="phone" size={16} />;

/** Recent calls: everyone or the missed ones, each one tap from calling back. */
function ConsoleRecent({ V, onPick }: { V: ClozrView; onPick: (e164: string) => void }) {
  const rows = useRecentRows(V);
  const [missed, setMissed] = useState(false);
  const shown = missed ? rows.filter((r) => r.missed) : rows;
  return (
    <>
      <div className="dcn-fil" role="group" aria-label="Filter calls">
        <button type="button" aria-pressed={!missed} onClick={() => setMissed(false)}>All</button>
        <button type="button" aria-pressed={missed} onClick={() => setMissed(true)}>Missed</button>
      </div>
      <div className="dcn-scroll">
        {shown.length === 0 && <p className="dcn-empty">{missed ? 'No missed calls.' : 'No calls yet. Your last few calls land here, one tap from calling back.'}</p>}
        {shown.map((c) => (
          <div key={c.id} className="dcn-rrow">
            <button type="button" className="dcn-two" style={{ all: 'unset', flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', cursor: c.phone ? 'pointer' : 'default' }}
              onClick={() => c.phone && onPick(c.phone)} title={c.phone ? `Open ${c.name}` : undefined}>
              <b className={c.missed ? 'miss' : undefined}>{c.name}</b>
              <span className="dcn-meta">{c.sub}</span>
            </button>
            <span className="dcn-meta">{c.right}</span>
            <button type="button" className="dcn-cbk" aria-label={`Call back ${c.name}`} disabled={!c.phone} onClick={() => V.dialE164(toE164(c.phone), c.name)}><PhoneGlyph /></button>
          </div>
        ))}
      </div>
    </>
  );
}

/** Voicemail as a phone lists it: tap one to hear it, read it, call or text back, or clear it. */
function ConsoleVoicemail({ V, onText }: { V: ClozrView; onText: (phone: string) => void }) {
  const [open, setOpen] = useState<number | null>(null);
  const vms = V.voicemails;
  return (
    <>
      <div className="dcn-fil">
        <b style={{ padding: '5px 4px', font: '600 13px/1.4 var(--sans)' }}>{vms.length} {vms.length === 1 ? 'voicemail' : 'voicemails'}</b>
        <span className="dcn-sp" />
        {vms.length > 1 && vms.some((v) => v.clear) && <button type="button" onClick={V.clearVoicemails} title="Clear every voicemail on this list. They stay in the inbox under Voicemail, Archived.">Clear all</button>}
      </div>
      <div className="dcn-scroll">
        {vms.length === 0 && <p className="dcn-empty">No voicemails. The ones left on your lines land here.</p>}
        {vms.map((v, i) => {
          const isOpen = open === i;
          return (
            <div key={`${v.id ?? v.name}-${i}`}>
              <button type="button" className="dcn-vmh" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : i)}>
                <span className="dcn-dot" aria-hidden />
                <span className="dcn-two"><b>{v.name}</b><span className="dcn-meta">{v.time}</span></span>
                <span className="dcn-meta">{v.text.split(' · ')[0]}</span>
              </button>
              {isOpen && (
                <div className="dcn-vmx">
                  {v.id && v.hasRecording
                    ? <div style={{ borderRadius: 10, overflow: 'hidden' }}><TalkrCallRecording talkrCallId={v.id} contactName={v.name} autoPlay /></div>
                    : <span className="dcn-meta">No recording on this one.</span>}
                  {v.text.includes(' · ') && <p className="dcn-vtx">{v.text.split(' · ').slice(1).join(' · ')}</p>}
                  <div className="dcn-vact">
                    <button type="button" onClick={v.callBack}>Call back</button>
                    <button type="button" disabled={!toE164(v.phone)} onClick={() => onText(toE164(v.phone))}>Text</button>
                    <button type="button" className="del" disabled={!v.clear} title="Takes it off this list. It stays in the inbox under Voicemail, Archived." onClick={() => { v.clear?.(); setOpen(null); }}>Delete</button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * The number calls and texts leave from, and the menu that changes it. With
 * someone we have reached before on screen it shows the line that reached
 * them (the smart default) and a pick here is for that number only; otherwise
 * it is the rep's own setting, as before.
 */
function CallerFoot({ V, phone }: { V: ClozrView; phone: string | null }) {
  const { me, setMe } = useSoftphone();
  const [open, setOpen] = useState(false);
  // A pick for this number lives in lib/caller-spin, outside React: bump to re-read it.
  const [, bump] = useState(0);
  const plan = phone ? V.dialerCallerFor(phone) : null;
  const known = !!plan?.prior && !!me;
  const override = phone ? callerOverrideFor(phone) : null;
  const lineLabel = (id: string | null) => { const n = me?.org_numbers.find((x) => x.id === id); return n ? formatPhone(n.phone_e164) : null; };
  const label = known
    ? (override === 'local_presence' ? 'Local presence' : lineLabel(plan!.pin) ?? 'Your default line')
    : (callerIdLabel(me) || V.callerIdLabel || 'No number assigned to you yet').replace(/^Calling from /, '');
  const canPick = !!me && me.org_numbers.length > 0;
  return (
    <div className="dcn-pfoot" onKeyDown={(e) => { if (e.key === 'Escape' && open) { e.stopPropagation(); setOpen(false); } }}>
      {open && me && (
        <div className="dcn-cidp" role="listbox" aria-label="Number to call and text from">
          {known && phone ? (
            <CallerIdMenu
              me={me} onChange={setMe} value={override ?? plan!.pin ?? ''}
              suggested={plan!.lastLineId ? { id: plan!.lastLineId, why: 'the number that last reached them' } : plan!.pin && !override ? { id: plan!.pin, why: 'you have been in touch before' } : null}
              onPick={(id) => { setCallerOverride(phone, id); bump((n) => n + 1); setOpen(false); }}
            />
          ) : (
            <CallerIdMenu me={me} onChange={(next) => { setMe(next); setOpen(false); }} />
          )}
        </div>
      )}
      <button type="button" className="dcn-cidb" aria-expanded={open} aria-haspopup="listbox" disabled={!canPick} onClick={() => setOpen((v) => !v)} aria-label={`Calling and texting from ${label}. Change the number`}>
        <span>{known && !override ? 'Calling from the line they know' : 'Calling and texting from'}</span>
        <b title={label}>{label}</b>
        {canPick && <span className="chev">{open ? 'Close' : 'Change'}</span>}
      </button>
    </div>
  );
}

/** A panel that used to be a tab or a column, opened over the desk from a button. */
export function DeskDialog({ title, onClose, wide = false, children }: { title: string; onClose: () => void; wide?: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="dcn-dialog" aria-label={title} onClose={onClose} style={wide ? { width: 'min(1040px, calc(100vw - 32px))', height: 'min(760px, calc(100dvh - 48px))' } : undefined}>
      <div className="dcn-dialog-head">
        <h2 className="dcn-ct" style={{ fontSize: 15 }}>{title}</h2>
        <button type="button" className="dcn-gh" onClick={onClose}>Close</button>
      </div>
      <div className="dcn-dialog-body" style={wide ? { padding: 0, minHeight: 0, height: 'calc(100% - 53px)' } : undefined}>{children}</div>
    </dialog>
  );
}

/* ── Centre: the person, the work, the outcome ────────────────────────────── */

/** mm:ss on the live call, ticking; null when no softphone leg is timing it (the demo). */
function useCallClock(): string | null {
  const { active, callState } = useSoftphone();
  const startedAt = callState === 'in_call' ? active?.startedAt ?? null : null;
  const [now, setNow] = useState(0);
  useEffect(() => (startedAt ? everyWhileVisible(() => setNow(Date.now()), 1000) : undefined), [startedAt]);
  return startedAt && now ? duration(Math.max(0, Math.floor((now - startedAt) / 1000))) : null;
}

type WorkTab = 'notes' | 'script' | 'coach';
export type DeskScripts = ReturnType<typeof useCallScripts>;

/**
 * Who is open and the call with them: the header (name, live timer, Done with
 * record), the deal a buyer is being pitched, then Notes / Script / Coach and
 * transcript, and the stage bar under it.
 */
export function RecordCentre({ V, phone, record, onCall, callUp, scripts, onDone, top }: {
  V: ClozrView;
  phone: string | null;
  record: ClozrRecord | null;
  /** A call is live (not wrapping up). */
  onCall: boolean;
  callUp: boolean;
  scripts: DeskScripts;
  /** Close the record. Left out while a session runs: the list decides who is next. */
  onDone?: () => void;
  /** Above the person: a session's live lines. */
  top?: ReactNode;
}) {
  const [tab, setTab] = useState<WorkTab>('notes');
  const clock = useCallClock();
  const name = record?.name ?? (callUp ? V.callTarget?.name : null) ?? (phone ? formatPhone(phone) : 'Nobody on the line');
  const facts = (record?.facts ?? []).filter(([k]) => k !== 'Notes' && k !== 'Pitching').slice(0, 5);
  const tabs: [WorkTab, string][] = [['notes', 'Notes'], ['script', 'Script'], ['coach', 'Coach and transcript']];
  return (
    <section className="dcn-centre" aria-label="The call">
      {top}
      {record?.pitch && <div className="rr" style={{ flex: 'none' }}><PitchCard pitch={record.pitch} /></div>}
      <div className="dcn-card dcn-person">
        <div className="dcn-phead">
          <div style={{ minWidth: 0 }}>
            <h2 className="dcn-name">{name}</h2>
            <span className="dcn-meta">
              {record ? (record.kind === 'buyer' ? 'Buyer' : 'Seller') : phone ? 'Not in Clozr yet' : ''}
              {phone && record ? ` · ${formatPhone(phone)}` : ''}
              {phone && zoneForNumber(phone) && <> · <ProspectTime e164={phone} size={11.5} icon={false} /></>}
            </span>
          </div>
          <span className="dcn-acts">
            {onCall && <span className="dcn-live" role="status"><span className="dcn-dot red" aria-hidden />On call{clock ? ` ${clock}` : ''}</span>}
            {record?.stage && <span className="dcn-pill">{record.stage}</span>}
            {record && <button type="button" className="dcn-gh" onClick={record.open}>Open record</button>}
            {onDone && <button type="button" className="dcn-pri" onClick={onDone} disabled={callUp} title={callUp ? 'Hang up first. The record stays open until you are done with it.' : 'Close this record and go back to the start'}>Done with record</button>}
          </span>
        </div>
        {facts.length > 0 && (
          <div className="dcn-facts">
            {facts.map(([k, v]) => <span key={k}><span className="dcn-meta">{k}</span><b title={v}>{v}</b></span>)}
          </div>
        )}
      </div>

      <div className="dcn-card dcn-work">
        <div className="dcn-tabs" role="tablist" aria-label="Call workspace">
          {tabs.map(([id, label]) => (
            <button key={id} type="button" role="tab" id={`dcn-work-${id}`} aria-selected={tab === id} aria-controls="dcn-work-pane" onClick={() => setTab(id)}>{label}</button>
          ))}
        </div>
        <div id="dcn-work-pane" role="tabpanel" aria-labelledby={`dcn-work-${tab}`} className="dcn-tabpane">
          {tab === 'notes' && <NotesCard V={V} />}
          {tab === 'script' && (
            <ScriptPanel scripts={scripts.scripts} rebuttals={scripts.rebuttals} values={scripts.values}
              openRebuttalId={onCall ? scripts.openRebuttal : undefined} onRebuttalShown={onCall ? scripts.rebuttalShown : undefined}
              onUsed={scripts.used} defaultId={scripts.pinned?.id ?? null} onDefault={scripts.makeDefault} />
          )}
          {tab === 'coach' && (
            <>
              <LiveCoach V={V} rebuttals={scripts.rebuttals} values={scripts.values} onOpenRebuttal={(id) => { scripts.setOpenRebuttal(id); setTab('script'); }} />
              {onCall && <LiveCallCard V={V} part="intel" />}
            </>
          )}
        </div>
      </div>

      <OutcomeBar V={V} record={record} />
    </section>
  );
}

/** The stage bar's six stops. `key` is the call outcome (lib/call-outcomes) that moves a seller there; Lead and Closed are not set from a call. */
const STAGE_STOPS: { label: string; key: OutcomeKey | null }[] = [
  { label: 'Lead', key: null },
  { label: 'Contacted', key: 'followup' },
  { label: 'Appointment', key: 'appt' },
  { label: 'Offer', key: 'offer' },
  { label: 'Contract', key: 'accepted' },
  { label: 'Closed', key: null },
];
/** Did not connect, and the one that ends it. Dead is Not interested: the long-term follow-up, off the queue. */
const NO_CONNECT: { label: string; key: OutcomeKey }[] = [
  { label: 'No answer', key: 'noanswer' },
  { label: 'Left voicemail', key: 'vm' },
  { label: 'Wrong number', key: 'wrong' },
  { label: 'Dead', key: 'notint' },
];

/** Where the seller's stage sits on the six stops; -1 off the bar (dead, refund). */
function stopOf(stage: string): number {
  const i = Math.max(stageBarIndex(stage, 'live'), stageBarIndex(stage, 'demo'));
  if (i < 0) return -1;
  if (i === 1) return /appointment/i.test(stage) ? 2 : 1;
  return i === 0 ? 0 : i + 1;
}

/**
 * Where does this leave them: the stage to move to, or how it did not connect.
 * A pick made while the call is up is what the automatic wrap-up logs
 * (AutoWrapUp.setRepOutcome); with no pick it logs what the call itself says,
 * as before. The plan under it is the same one the outcome picker shows.
 */
function OutcomeBar({ V, record }: { V: ClozrView; record: ClozrRecord | null }) {
  const { notes } = useSoftphone();
  const target = V.outcomeTarget;
  const live = V.callState === 'live' && !!target;
  const [pick, setPick] = useState<{ call: string; key: OutcomeKey } | null>(null);
  const sel = target && pick?.call === target.key ? pick.key : null;
  const choose = (k: OutcomeKey) => {
    if (!target || !live) return;
    const next = sel === k ? null : k;
    setPick(next ? { call: target.key, key: next } : null);
    setRepOutcome(target.key, next);
  };
  const stage = target?.stage ?? (record?.kind === 'seller' ? record.stage : '') ?? '';
  const at = stage ? stopOf(stage) : -1;
  const plan = sel && target ? target.plan(sel, { chip: null, textOn: null, pickAt: null, notes, now: new Date() }) : null;
  // A buyer or a number with no record has no stage to move: Talkr's own dispositions, as the notes card had them.
  if (!target && record?.kind !== 'seller') {
    if (V.callState === 'idle' || !V.dispositions.length) return null;
    return (
      <div className="dcn-card dcn-out">
        <div className="dcn-hd"><h3 className="dcn-ct">How did it go?</h3><span className="dcn-meta">Clozr logs the call when it ends. Pick one to say it yourself.</span></div>
        <div className="dcn-reb">{V.dispositions.map((d) => <button key={d.label} type="button" className="dcn-nc" onClick={d.go}>{d.label}</button>)}</div>
      </div>
    );
  }
  return (
    <div className="dcn-card dcn-out">
      <div className="dcn-hd">
        <h3 className="dcn-ct">Where does this leave them?</h3>
        <span className="dcn-meta">{V.callState === 'wrap' ? V.wrapStatusLine : live ? 'Pick the stage, or press its number. With no pick, Clozr logs what the call says.' : 'Pick a stage while you are on the call. Clozr logs the call when it ends.'}</span>
      </div>
      <div className="dcn-track" role="group" aria-label="Stage">
        {STAGE_STOPS.map((s, i) => (
          <button key={s.label} type="button" className="dcn-stg" data-stage={i + 1} aria-keyshortcuts={s.key ? String(i + 1) : undefined} data-at={i === at ? 'cur' : i < at ? 'past' : undefined}
            aria-pressed={!!s.key && sel === s.key} aria-current={i === at ? 'step' : undefined}
            disabled={!live || !s.key} title={s.key ? outcomeByKey(s.key).label : i === at ? 'Where they are now' : 'Set from the record, not from a call'}
            onClick={() => s.key && choose(s.key)}><i aria-hidden>{i + 1}</i>{s.label}</button>
        ))}
      </div>
      <div className="dcn-reb">
        <span className="dcn-meta">Did not connect</span>
        {NO_CONNECT.map((n) => (
          <button key={n.key} type="button" className={`dcn-nc${n.key === 'notint' ? ' dead' : ''}`} aria-pressed={sel === n.key} disabled={!live} title={outcomeByKey(n.key).label} onClick={() => choose(n.key)}>{n.label}</button>
        ))}
      </div>
      <div className="dcn-reb" aria-live="polite">
        <span className="dcn-meta">Then</span>
        {plan
          ? (plan.blocked ? [plan.blocked] : plan.lines).map((l) => <span key={l} className="dcn-pill">{l}</span>)
          : <span className="dcn-meta">{stage ? `Now: ${stage}.` : ''} Pick one to see what happens next.</span>}
      </div>
    </div>
  );
}

/* ── Right: the record, then texts, email, calls and recordings ───────────── */

export function RecordRight({ V, phone, record, callUp, onText, actions }: {
  V: ClozrView;
  phone: string | null;
  record: ClozrRecord | null;
  callUp: boolean;
  onText: (phone: string) => void;
  /** Open COMPR, Request contract: beside Open record. */
  actions?: ReactNode;
}) {
  const [open, setOpen] = useRecordOpen();
  return (
    <aside className="dcn-right" aria-label="Record and messages">
      {callUp && <CallProfileCard V={V} />}
      {record ? (
        // The record is a header the thread sits under: who it is and the three actions, the rest a click away.
        <div className="dcn-card dcn-rhead" data-open={open}>
          <div className="dcn-rhead-row">
            <button type="button" className="dcn-rhead-tog" aria-expanded={open} aria-controls="dcn-rhead-body" onClick={() => setOpen(!open)}
              title={open ? 'Hide the details' : 'Phone, email, address, Smart Summary and the rest'}>
              <span className="dcn-two"><b>{record.name}</b><span className="dcn-meta">{record.kind === 'buyer' ? 'Buyer' : 'Seller'}{record.stage ? ` · ${record.stage}` : ''}</span></span>
              <Icon name="chevron-down" size={16} style={{ transform: open ? 'rotate(180deg)' : undefined }} />
            </button>
            <div className="rr-actions">
              <button type="button" className="rr-btn" onClick={record.open}>Open record</button>
              {actions}
            </div>
          </div>
          {open && <div id="dcn-rhead-body" className="dcn-rhead-body"><RecordRail V={V} record={record} onText={onText} pitch={false} head={false} /></div>}
        </div>
      ) : (
        // Nobody to look up: adding them is the job, so it stays open.
        <CreateProfileCard V={V} phone={phone ?? ''} />
      )}
      {phone && <DialerTexts V={V} phone={phone} fill calls={<RecordCalls V={V} phone={phone} />} />}
    </aside>
  );
}

/** Whether the record's details are open, remembered per browser as lib/dialer-view remembers the mode. Shut until the rep opens them. */
const RECORD_OPEN_KEY = 'clozr.dialerRecordOpen';
function useRecordOpen(): [boolean, (next: boolean) => void] {
  const [open, setOpen] = useState(false);
  // Read after mount: the server render has no storage.
  useEffect(() => { try { if (localStorage.getItem(RECORD_OPEN_KEY) === '1') setOpen(true); } catch { /* private mode */ } }, []);
  return [open, (next) => { setOpen(next); try { localStorage.setItem(RECORD_OPEN_KEY, next ? '1' : '0'); } catch { /* private mode */ } }];
}

/** Every call with this number the phone has loaded, its recording played in place. */
function RecordCalls({ V, phone }: { V: ClozrView; phone: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const calls = V.talkrPhone.data.history.filter((h) => h.kind === 'call' && toE164(theirNumber(h)) === phone);
  if (!calls.length) return <p className="dcn-empty">No calls with this number yet. Calls and their recordings list here.</p>;
  return (
    <div className="dcn-scroll">
      {calls.map((h) => {
        const isOpen = open === h.id;
        const line = [h.direction === 'inbound' ? 'Incoming' : 'Outgoing', h.duration_seconds ? duration(h.duration_seconds) : h.status.replace(/_/g, ' '), h.user_name].filter(Boolean).join(' · ');
        return (
          <div key={h.id} className="dcn-cc" data-open={isOpen}>
            <div className="dcn-crow">
              <button type="button" className="dcn-play" disabled={!h.has_recording} aria-expanded={isOpen}
                aria-label={h.has_recording ? (isOpen ? 'Close the recording' : 'Play the recording') : 'No recording'} title={h.has_recording ? undefined : 'No recording'}
                onClick={() => setOpen(isOpen ? null : h.id)}><Icon name={isOpen ? 'pause' : 'play'} size={11} /></button>
              <span className="dcn-two"><b>{shortTime(h.at)}</b><span className="dcn-meta" title={line}>{line}</span></span>
              <span className="dcn-pill">{h.disposition_label ?? (h.has_recording ? 'Recorded' : h.status.replace(/_/g, ' '))}</span>
            </div>
            {isOpen && <TalkrCallRecording talkrCallId={h.id} contactName={h.contact_name} autoPlay />}
          </div>
        );
      })}
    </div>
  );
}

/* ── Rest: nobody on the line ─────────────────────────────────────────────── */

/**
 * Between people: the greeting, one search over everyone (the dial box's
 * lookup), what is waiting, the last calls and who to call next.
 */
export function RestState({ V, onOpen, onText, onTab }: {
  V: ClozrView;
  /** Open a number's record without calling it. */
  onOpen: (e164: string) => void;
  onText: (phone: string) => void;
  onTab: (tab: PhoneTab) => void;
}) {
  const [q, setQ] = useState('');
  const { names } = useDialLookup(V, q, '');
  const hits = q.trim() && names?.q === q ? names.matches.filter((c) => !!c.phone).slice(0, 6) : [];
  const recent = useRecentRows(V).slice(0, 8);
  const queue = V.callQueue;
  // ponytail: a callback is a queue row whose reason says so; count by task type if Today ever hands the type to the queue.
  const callbacks = queue.filter((r) => /call\s?back/i.test(r.reason)).length;
  const first = V.meName.trim().split(/\s+/)[0] ?? '';
  const call = (c: Contact) => V.dialE164(toE164(c.phone ?? ''), c.name, dialTarget(c));
  return (
    <section className="dcn-rest" aria-label="Start">
      <div className="dcn-hero">
        <span className="dcn-meta">{V.todayLabel ? `${V.todayLabel} · ` : ''}nobody on the line</span>
        <h2 className="dcn-hi">{V.greeting}{first ? `, ${first}` : ''}.</h2>
        <div className="dcn-hsearch">
          <Icon name="search" size={18} style={{ color: '#b4b4bd' }} />
          <input type="text" aria-keyshortcuts="/" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" spellCheck={false}
            aria-label="Search people, numbers, addresses and emails" placeholder="Search a name, number, address or email"
            onKeyDown={(e) => { if (e.key === 'Enter' && hits[0]) call(hits[0]); if (e.key === 'Escape') setQ(''); }} />
          <span className="dcn-kbd" aria-hidden>/</span>
        </div>
        {q.trim() ? (
          <div className="dcn-hres" role="list" aria-label="Matches">
            {hits.length === 0 && <span className="dcn-meta" style={{ padding: '10px 0' }}>{names?.q === q && !names.busy ? 'Nobody matches. Type a number on the keypad to call it new.' : 'Searching…'}</span>}
            {hits.map((c) => (
              <div key={`${c.kind}-${c.id}`} className="dcn-hr" role="listitem">
                <span className="dcn-tag">{dialKindLabel(c)}</span>
                <span className="dcn-two"><b>{c.name}</b><span className="dcn-meta">{[c.sub, formatPhone(c.phone ?? '')].filter(Boolean).join(' · ')}</span></span>
                <span className="dcn-meta" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.email ?? ''}</span>
                <span style={{ display: 'flex', gap: 6 }}>
                  <button type="button" className="dcn-mini g" onClick={() => call(c)}>Call</button>
                  <button type="button" className="dcn-mini" onClick={() => onText(toE164(c.phone ?? ''))}>Text</button>
                  <button type="button" className="dcn-mini" onClick={() => onOpen(toE164(c.phone ?? ''))}>Open</button>
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="dcn-tiles">
            <button type="button" className="dcn-tile" onClick={() => onTab('queue')}><b className="mint">{callbacks}</b><span>{callbacks === 1 ? 'callback due' : 'callbacks due'}<br /><span className="dcn-meta">On your queue</span></span></button>
            <button type="button" className="dcn-tile" onClick={() => onTab('voicemail')}><b>{V.voicemails.length}</b><span>{V.voicemails.length === 1 ? 'new voicemail' : 'new voicemails'}<br /><span className="dcn-meta">{V.voicemails[0] ? `${V.voicemails[0].name}, ${V.voicemails[0].time}` : 'All heard'}</span></span></button>
            <button type="button" className="dcn-tile" onClick={() => onTab('queue')}><b>{V.callQueueCount}</b><span>{V.callQueueManual ? 'on your call queue' : 'on Today to call'}<br /><span className="dcn-meta">Open the call queue</span></span></button>
          </div>
        )}
      </div>
      <div className="dcn-twocol">
        <div className="dcn-card dcn-rl">
          <div className="dcn-hd"><h3 className="dcn-ct">Pick up where you left off</h3><span className="dcn-meta">Your recent calls</span></div>
          {recent.length === 0 && <p className="dcn-empty" style={{ padding: '14px 0' }}>No calls yet today.</p>}
          {recent.map((r) => (
            <div key={r.id} className="dcn-rr">
              <span className="dcn-two"><b className={r.missed ? 'miss' : undefined}>{r.name}</b><span className="dcn-meta">{r.sub}</span></span>
              <span className="dcn-meta">{r.right}</span>
              <button type="button" className="dcn-gh" disabled={!r.phone} onClick={() => onText(toE164(r.phone))}>Text</button>
              <button type="button" className="dcn-cbk" disabled={!r.phone} aria-label={`Call ${r.name}`} onClick={() => V.dialE164(toE164(r.phone), r.name)}><PhoneGlyph /></button>
            </div>
          ))}
        </div>
        <div className="dcn-card dcn-rl">
          <div className="dcn-hd"><h3 className="dcn-ct">Call queue</h3><span className="dcn-meta" style={{ marginRight: 'auto' }}>{V.callQueueManual ? 'Yours, in order' : 'From Today, in order'}</span>
            {V.queueHidden > 0 && <button type="button" className="dcn-gh" title={`Bring back the ${V.queueHidden} called or taken off today`} onClick={V.resetCallQueue}>Reset</button>}
            {queue.length > 0 && <button type="button" className="dcn-gh" onClick={V.clearCallQueue}>Clear</button>}
            {queue.length > 12 && <button type="button" className="dcn-gh" onClick={() => onTab('queue')}>See all {queue.length}</button>}
          </div>
          {queue.length === 0 && <p className="dcn-empty" style={{ padding: '14px 0' }}>Nobody is waiting. Add sellers or buyers to your call queue from People.</p>}
          {queue.slice(0, 12).map((r, i) => (
            <div key={`${r.name}-${i}`} className="dcn-rr">
              <span className="dcn-two"><b>{r.name}</b><span className="dcn-meta" title={[r.reason, r.detail].filter(Boolean).join(' · ')}>{[r.reason, r.detail].filter(Boolean).join(' · ')}</span></span>
              {r.remove ? <button type="button" className="dcn-gh" aria-label={`Take ${r.name} off the queue`} onClick={r.remove}>Remove</button> : <span />}
              <button type="button" className="dcn-gh" disabled={!toE164(r.phone)} onClick={() => onText(toE164(r.phone))}>Text</button>
              <button type="button" className="dcn-cbk" aria-label={`Call ${r.name}`} onClick={() => void r.go()}><PhoneGlyph /></button>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/* ── Floor ────────────────────────────────────────────────────────────────── */

/** The foot of the desk: teammates' live calls, and what used to be the centre's other tabs. */
export function FloorStrip({ V }: { V: ClozrView }) {
  const { openTalkrSettings } = useSoftphone();
  const [open, setOpen] = useState<'campaigns' | 'inbox' | null>(null);
  return (
    <footer className="dcn-floor" aria-label="Team floor">
      <LiveCallsStrip />
      <span className="dcn-floor-btns">
        <button type="button" className="dcn-gh" onClick={() => setOpen('campaigns')}>Campaigns</button>
        {V.can.inbox && <button type="button" className="dcn-gh" onClick={() => setOpen('inbox')}>Inbox</button>}
        <button type="button" className="dcn-gh" onClick={() => openTalkrSettings('calling')}>Phone settings</button>
      </span>
      {open === 'campaigns' && <DeskDialog title="Campaigns" onClose={() => setOpen(null)}><CampaignsPanel V={V} /></DeskDialog>}
      {open === 'inbox' && <DeskDialog title="Inbox" wide onClose={() => setOpen(null)}><div className="dial-inbox flex min-h-0 flex-1 flex-col overflow-hidden" style={{ height: '100%' }}><Inbox V={V} compact /></div></DeskDialog>}
    </footer>
  );
}
