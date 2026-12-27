// The softphone: Talkr's media leg, owned by the browser tab.
//
// Two-step click-to-call, exactly as Talkr's own web app does it: the server
// creates the call (`POST /v1/calls` — suppression, quiet hours and caller-ID
// rules run there) and the browser then opens the media leg for the call id.
// Call *control* — hold, add a party, transfer — is a server operation on the
// call's conference room; this hook only asks and re-reads the roster.
//
// Which carrier SDK carries the audio is the Talkr server's decision
// (`/v1/voice/token` names it) and lives behind lib/softphone-engine.ts:
// Twilio's Voice SDK or Telnyx's WebRTC SDK, same events either way.
//
// Kept outside React state where it must be: the engine and the active call
// live in refs, because re-rendering must never recreate a WebRTC session.
'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BrowserLegError, HAND_DIAL_INVITE_MS, isBrowserLegError, legEndedOnServer } from './browser-leg';
import { everyWhileVisible } from './visible-timer';
import { createEngine, engineKindOf, type EngineAudio, type EngineCall, type SoftphoneEngine } from './softphone-engine';
import {
  callWhileLockedElsewhere, createSoftphoneLock, mayAutoAcquirePhone, PHONE_OTHER_TAB, USE_PHONE_HERE, type SoftphoneLock,
} from './softphone-lock';
import { MACHINE_HANGUP_EVENT, VM_DROPPED_EVENT, isMachineAnsweredBy, lineEvent, machineFromEvent, sessionCallNeedsWrapUp } from './power-dialer';
import { reportClientError } from './client-errors';
import { eventFacts, onTalkrEvent, type TalkrEvent } from './talkr-events';
import { playUrlOnPeer } from './vm-playback';
import { busyAnswer } from './busy-answer';
import { TalkrError, talkr, type CallDto, type ParticipantDto } from './talkr';
import { probeTracksToStop } from './mic-release';
import {
  getAudioPrefs, isBellCategoryMuted, isBenignHangupError, isTouchPhone, micConstraints, micFailureText, openMic, playEvent, primeRemoteCallAudio,
  remoteHasLiveAudio, setCarrierHeard, startOutgoingRing, startRing, stopRing, subscribeAudioPrefs, yieldLocalRingToCarrier,
} from './phone-audio';
import { setOnCall } from './chunk-reload';
import { applyCallRoute, getCallRoute, releaseCallAudioSession, resetCallRoute } from './call-route';
import { NEVER_DIALED_AFTER_MS, RING_GUARD_POLL_MS, RING_GUARD_WINDOW_MS, SELLER_CLAIM_GRACE_MS, SELLER_POLL_MS, ringVerdict, sellerState, type RingVerdict, type RosterRow } from './ring-guard';

export type DeviceState = 'off' | 'connecting' | 'ready' | 'error';
/**
 * What Talkr says answered the session line this browser was just on, asked
 * when the leg ends. Null when it cannot say. The event stream carries the
 * same verdict, but it drops whatever fires while it reconnects.
 */
export type SettleLine = () => Promise<{ answeredBy: string | null; abandoned: boolean } | null>;
export type CallPhase = 'idle' | 'connecting' | 'ringing' | 'in_call' | 'wrapup';

export type IncomingInfo = {
  from: string;
  talkrCallId: string | null;
  /** Rang while the rep was on another call: accepting ends that call first. */
  waiting?: boolean;
  /** A teammate is transferring this caller here: their name. */
  transferFrom?: string | null;
};

/**
 * The transfer or supervisor leg ringing this browser. Talkr writes its row
 * right after the carrier accepts the dial, which can be a moment after the
 * invite lands here, so ask a few times.
 */
async function offeredLeg(): Promise<Awaited<ReturnType<typeof talkr.offeredCall>> | null> {
  for (let i = 0; i < 4; i++) {
    const found = await talkr.offeredCall().catch(() => null);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 600));
  }
  return null;
}

export type Softphone = {
  deviceState: DeviceState;
  deviceError: string | null;
  /** Which carrier SDK is loaded, once connected. */
  carrier: 'twilio' | 'telnyx' | null;
  phase: CallPhase;
  /** The Talkr call record for the live (or just-ended) call. */
  call: CallDto | null;
  /** When the far end picked up; drives the clock. */
  startedAt: number | null;
  /** When the leg ended, so the wrap-up shows the call's length; null while it runs. */
  endedAt: number | null;
  muted: boolean;
  onHold: boolean;
  participants: ParticipantDto[];
  incoming: IncomingInfo | null;
  /**
   * Someone called while this browser was already on a line. The browser
   * holds one call, so that ring was declined. Cleared once the rep is told.
   */
  calledBack: string | null;
  clearCalledBack: () => void;
  /** The last control that was refused, in the rep's words. */
  controlError: string | null;
  /**
   * The call was hung up for the rep because the seller's side was over (rang
   * out, busy, failed) or never started (lib/ring-guard.ts). Cleared on the next call.
   */
  ringOut: RingVerdict | null;
  /**
   * Register the softphone. `claim` is a press (Connect, Retry, Enable,
   * Use phone here): it takes the lock from another tab. The default backs
   * off, and a hidden tab does not even try — only automatic connects do that.
   */
  initDevice: (opts?: { claim?: boolean }) => Promise<boolean>;
  /** Another tab holds a fresh lock. Call uses this before it asks for the mic. */
  phoneInOtherTab: () => boolean;
  /**
   * Unregister and drop the engine, unless a call is up or being opened —
   * then it returns false and leaves it be. For when another surface (the
   * Talkr extension) takes the phone.
   */
  releaseDevice: () => boolean;
  /** `amd`: a session call, so Talkr runs machine detection on the seller. A hand-dialed call leaves it off: the rep hears the greeting and can leave a message. */
  placeCall: (input: { to_number?: string; contact_id?: string; lead_id?: string; from_phone_number_id?: string; amd?: boolean }) => Promise<CallDto>;
  /**
   * Open the leg for a call the server already created — a dial session's
   * `next` (docs/dialers.md §3). Same path as `placeCall` without the create.
   */
  connectToCall: (record: CallDto, gesture?: Promise<MediaStream | null>) => Promise<CallDto>;
  /**
   * A Talkr-run batch (parallel lines): the server dialled the sellers itself
   * and rings this browser only when one answers. Arm the softphone to take
   * that invite the moment it lands, with local ringback until then. Resolves
   * with the call once the leg is up; rejects with `code: 'no_answer'` when
   * nobody answered inside `timeoutMs` or the wait was cancelled. `record` is
   * the batch's first line until `retarget` names the one Talkr bridged.
   */
  awaitBridge: (record: CallDto, gesture?: Promise<MediaStream | null>, opts?: { timeoutMs?: number; ring?: () => Promise<boolean>; settle?: SettleLine }) => Promise<CallDto>;
  /** Stop an `awaitBridge` that is still waiting (every line rang out, Next again, End). */
  cancelBridgeWait: () => void;
  /** The leg on screen belongs to this call (Talkr's `bridged` names which line of a batch answered). */
  retarget: (record: CallDto) => void;
  /**
   * Talkr let the machine on this call go and kept the rep's parked leg up:
   * the other lines of the batch are still ringing, so the leg is waiting
   * again, not on a call, until `retarget` names the next one to answer.
   */
  repark: (callId: string) => void;
  acceptIncoming: () => Promise<void>;
  rejectIncoming: () => void;
  hangup: () => void;
  toggleMute: () => void;
  sendDigits: (digits: string) => void;
  toggleHold: () => Promise<void>;
  addParticipant: (input: { user_id?: string; to_number?: string }) => Promise<void>;
  transfer: (input: { mode: 'warm' | 'blind'; user_id?: string; to_number?: string }) => Promise<void>;
  completeTransfer: () => Promise<void>;
  /** Both legs' audio, for the live transcript. Null until the call is up. */
  getStreams: () => { local: MediaStream | null; remote: MediaStream | null };
  /** Leave wrap-up; the dialer goes back to idle. */
  finishWrapup: () => void;
  /** The engine's mic/speaker control (the Talkr dialer's Audio button). Null until connected. */
  getAudio: () => EngineAudio | null;
  /**
   * A one-click recovery when the browser leg never rang, or when another
   * tab already holds the phone. Null when there is nothing to press.
   */
  deviceAction: { label: string; run: () => void } | null;
  /**
   * Play a recording to the person on the line, then hang up. Resolves after
   * the file ends. The session hears `clozr-vm-dropped` and, in predictive
   * mode, dials the next number.
   */
  dropVoicemail: (url: string) => Promise<void>;
  /**
   * Talkr said an answering machine picked up the live call (its AMD verdict,
   * `machine_end_beep` and the like; lib/power-dialer.ts says what Talkr has to
   * send). Null until it does, and again once the line is down.
   */
  machine: string | null;
  /**
   * A person is on the far end of the live call: the seller picked up (a
   * hand-dial's rep leg is in the room while their phone still rings), the
   * caller of an accepted inbound call, or the line Talkr bridged a batch to,
   * and no machine verdict since. The live transcript waits for this.
   */
  sellerUp: boolean;
  /**
   * Hang up on a machine with nothing to drop: no wrap-up, the session hears
   * `clozr-machine-hangup` and dials the next number.
   */
  hangupOnMachine: () => void;
};

const REFUSALS: Record<string, string> = {
  call_not_active: 'The call is not active any more.',
  no_customer: 'Nobody is on the line to hold.',
  nothing_to_merge: 'There is no second party to merge.',
  already_held: 'The seller is already on hold.',
  not_held: 'The seller is not on hold.',
  invalid_target: 'That is not a valid number or teammate.',
  suppressed: 'This number is on the Do-Not-Call list.',
  quiet_hours: "Outside this number's calling window.",
  invalid_caller_id: 'That caller ID is not one of your lines.',
  no_carrier: 'Talkr has no carrier connected.',
  unlinked: 'Talkr does not recognise this sign-in yet.',
  already_bound: 'This call is already ringing your browser.',
  browser_leg_is_client: 'The carrier expects the browser to dial; reload and try again.',
  call_in_flight: 'The last line is still closing out. Press Next again in a moment.',
};

export function refusalText(err: unknown): string {
  if (err instanceof TalkrError) return REFUSALS[err.code] ?? err.message;
  return err instanceof Error ? err.message : String(err);
}

/**
 * The longest the far end stays muted behind the browser's own ringback with
 * no word from Talkr on whether the seller answered. A read that hangs or
 * keeps failing must not leave the rep deaf to a seller who is already talking.
 */
export const SELLER_MUTE_CAP_MS = 8_000;

/**
 * A stream event about `callId`: the cue to re-read the call now instead of
 * on the next poll. The stream names the call, not the leg that answered, so
 * the read (sellerState) still decides.
 */
export function callNudge(e: TalkrEvent, callId: string | null): boolean {
  return !!callId && e.type === 'call.updated' && eventFacts(e).callId === callId;
}

/**
 * The stream saying the seller of `callId` picked up (`call.answered`, leg
 * customer): the far end is opened on this alone, with no read. The rep's own
 * leg answering (agent), another call, or an event with no leg is not it. A
 * Talkr that never sends the event leaves the nudge, the poll and the cap.
 */
export function sellerAnsweredEvent(e: TalkrEvent, callId: string | null): boolean {
  if (!callId || e.type !== 'call.answered' || eventFacts(e).callId !== callId) return false;
  const top = e.data ?? {};
  const inner = (top.data && typeof top.data === 'object' ? top.data : {}) as Record<string, unknown>;
  return (inner.leg ?? top.leg) === 'customer';
}

/**
 * End pressed while a call was still being set up, with the call already
 * created on Talkr. A hand-dial is hung up there (nothing else will close it)
 * and keeps its record for the wrap-up. A batch line belongs to the session:
 * nothing to hang up, nothing to wrap up. Never a wrap-up without a call.
 */
export function cancelledDial(bridge: boolean): { hangup: boolean; keepCall: boolean; phase: 'idle' | 'wrapup' } {
  return bridge ? { hangup: false, keepCall: false, phase: 'idle' } : { hangup: true, keepCall: true, phase: 'wrapup' };
}

/**
 * How long to wait before asking for a credential again after `failures`
 * asks in a row failed: 15 s, 30 s, 60 s, then doubling up to 5 minutes. The
 * refresh starts a minute before the credential runs out, so the first two
 * retries still land inside its life.
 */
export function tokenRetryMs(failures: number): number {
  return Math.min(300_000, 15_000 * 2 ** Math.max(0, failures - 1));
}

/**
 * How much life a credential must have left for a dial to start on it without
 * asking for a new one first. Setting a call up takes seconds; the scheduled
 * refresh replaces the credential a minute before it runs out.
 */
export const TOKEN_DIAL_MARGIN_MS = 120_000;

/**
 * Whether a dial may start on the phone as it stands and ask for the fresh
 * credential behind the call instead of before it: this tab is the registered
 * phone and the credential it last got has more than the margin left. Anything
 * else (not registered, never fetched, old, a clock that jumped) waits for the
 * credential first, as every dial used to.
 */
export function dialSkipsTokenWait(f: { registered: boolean; ready: boolean; holding: boolean; tokenAt: number | null; ttlSeconds: number; now: number }): boolean {
  if (!f.registered || !f.ready || !f.holding || f.tokenAt == null) return false;
  const age = f.now - f.tokenAt;
  return age >= 0 && age < f.ttlSeconds * 1000 - TOKEN_DIAL_MARGIN_MS;
}

/**
 * The steps of a dial, in the order they finish on a slow path. `phone`: the
 * credential and registration, when the dial had to wait for them. `invite`:
 * this browser has its leg. `media`: the leg is up. `answered`: the seller is.
 */
export type DialMark = 'mic' | 'token' | 'phone' | 'createCall' | 'browserLeg' | 'invite' | 'media' | 'answered';
const DIAL_MARKS: DialMark[] = ['mic', 'token', 'phone', 'createCall', 'browserLeg', 'invite', 'media', 'answered'];

/**
 * One line per call for client_errors (kind 'softphone'): how many ms after
 * the dial started each step was done. Steps that never happened are left out.
 * `fast`: the dial did not wait for a credential (dialSkipsTokenWait).
 */
export function dialTimingLine(f: { mode: 'hand' | 'session' | 'batch'; fast: boolean; outcome: string; marks: Partial<Record<DialMark, number>> }): string {
  const steps = DIAL_MARKS.filter((m) => f.marks[m] != null).map((m) => `${m}=${Math.round(f.marks[m]!)}`);
  return ['dial timing', f.mode, `fast=${f.fast ? 'yes' : 'no'}`, `outcome=${f.outcome}`, ...steps, '(ms from dial start)'].join(' ');
}

type DialTiming = { fast: boolean; callId: string | null; outcome: string; mark: (m: DialMark) => void; finish: (outcome?: string) => void };

/** The clock for one dial. Each step is marked once; `finish` writes the line once. */
function startDialTiming(mode: 'hand' | 'session' | 'batch'): DialTiming {
  const t0 = performance.now();
  const marks: Partial<Record<DialMark, number>> = {};
  let done = false;
  const t: DialTiming = {
    fast: false,
    callId: null,
    outcome: 'failed',
    mark: (m) => { if (!done) marks[m] ??= performance.now() - t0; },
    finish: (outcome) => {
      if (done) return;
      done = true;
      reportClientError(new Error(dialTimingLine({ mode, fast: t.fast, outcome: outcome ?? t.outcome, marks })), { kind: 'softphone', where: `softphone call ${t.callId ?? '?'}` });
    },
  };
  return t;
}

/** How often the tab that holds the phone checks its registration is still alive. */
export const REREGISTER_CHECK_MS = 30_000;

/**
 * Whether that check registers again: this tab is the phone, its registration
 * is gone, and nothing is on the line (rebuilding the engine ends a call).
 */
export function needsReregister(f: { holding: boolean; registered: boolean; busy: boolean }): boolean {
  return f.holding && !f.registered && !f.busy;
}

/** How many times that check tries to register before it leaves the phone in the error state that waits for focus or a press. */
export const REREGISTER_TRIES = 3;

/**
 * After `failures` tries in a row failed: how long to wait before the next,
 * or null to stop. 2 s, then 5 s. One failed ask (a dropped request, a slow
 * login) used to be enough to stop the phone until somebody looked at the tab.
 */
export function reregisterRetryMs(failures: number): number | null {
  if (failures >= REREGISTER_TRIES) return null;
  return failures <= 1 ? 2_000 : 5_000;
}

/** Last ten digits only, so "+1 (346) 555-0214" and "13465550214" compare equal. */
function last10(n: string | null | undefined): string {
  return (n ?? '').replace(/\D/g, '').slice(-10);
}

/**
 * An invite from one of our org numbers. On Telnyx that is either our outbound
 * server leg ringing back, or another softphone's (the Chrome extension) —
 * never a customer. Used to avoid SipHangupCause=486 on those legs.
 */
function isOwnNumberInvite(from: string | null | undefined, own: Set<string>): boolean {
  const key = last10(from);
  return key.length === 10 && own.has(key);
}

/** Push the saved audio preferences onto a carrier engine. */
function applyAudio(engine: SoftphoneEngine): void {
  const p = getAudioPrefs();
  engine.applyMic(micConstraints(p));
  // A phone call starts in the earpiece (lib/call-route.ts). The desk speaker
  // saved in Settings would put that call on the loudspeaker.
  if (isTouchPhone()) return;
  if (p.outputDeviceId && engine.audio.isOutputSelectionSupported) {
    void engine.audio.speakerDevices.set(p.outputDeviceId).catch(() => undefined);
  }
}

function outputSinks(engine: SoftphoneEngine | null): { deviceId: string; label: string }[] {
  return [...(engine?.audio.availableOutputDevices.values() ?? [])].map((d) => ({ deviceId: d.deviceId, label: d.label }));
}

export function useSoftphone({ enabled }: { enabled: boolean }): Softphone {
  const [deviceState, setDeviceState] = useState<DeviceState>('off');
  const [deviceError, setDeviceErrorState] = useState<string | null>(null);
  const deviceErrorRef = useRef<string | null>(null);
  const setErr = useCallback((message: string | null) => {
    deviceErrorRef.current = message;
    setDeviceErrorState(message);
  }, []);
  const [deviceAction, setDeviceAction] = useState<Softphone['deviceAction']>(null);
  const [carrier, setCarrier] = useState<'twilio' | 'telnyx' | null>(null);
  const [phase, setPhase] = useState<CallPhase>('idle');
  const [call, setCall] = useState<CallDto | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [endedAt, setEndedAt] = useState<number | null>(null);
  const [muted, setMuted] = useState(false);
  const [participants, setParticipants] = useState<ParticipantDto[]>([]);
  const [incoming, setIncoming] = useState<IncomingInfo | null>(null);
  const [calledBack, setCalledBack] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const [ringOut, setRingOut] = useState<RingVerdict | null>(null);
  /** Outbound hand-dial whose seller has not picked up yet: the rep's leg is in the room, ringback keeps playing. */
  const [awaitSeller, setAwaitSeller] = useState(false);
  /** Like awaitSeller, but cleared only by the seller's pickup: a give-up (no pickup in the window) leaves it set. */
  const [sellerPending, setSellerPending] = useState(false);
  const [machine, setMachine] = useState<string | null>(null);

  const engineRef = useRef<SoftphoneEngine | null>(null);
  const callRef = useRef<EngineCall | null>(null);
  const incomingRef = useRef<EngineCall | null>(null);
  const callIdRef = useRef<string | null>(null);
  /** End pressed before the leg attached (see placeCall). */
  const cancelledRef = useRef(false);
  /**
   * A leg is being opened: from the tap until it attaches or fails. `phase`
   * is still idle while the mic and the carrier login are coming up (Telnyx
   * registration alone can take seconds), so this is what lets End and a
   * second dial see that something is already on its way.
   */
  const openingRef = useRef(false);
  /** Mic opened inside the tap. Stopped when the call ends, not when it connects. */
  const gestureRef = useRef<Promise<MediaStream | null> | null>(null);
  const initPromise = useRef<Promise<boolean> | null>(null);
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When the engine last took a credential from Talkr, and how long that one lives (dialSkipsTokenWait). */
  const tokenRef = useRef<{ at: number; ttlSeconds: number } | null>(null);
  /** The clock of the dial being opened, then of the call it became (dialTimingLine). */
  const timingRef = useRef<DialTiming | null>(null);
  /** Last ten digits of every org number — server legs and other softphones present these. */
  const ownNumbersRef = useRef<Set<string>>(new Set());
  /** A voicemail drop, or a machine with nothing to drop, is hanging up: skip wrap-up and tell the session. */
  const endGo = useRef<null | 'dropped' | 'machine'>(null);
  /** That hang-up is Talkr's own (it took a session line to the drop): nobody pressed anything. */
  const endAuto = useRef(false);
  const phaseRef = useRef<CallPhase>('idle');
  useEffect(() => { phaseRef.current = phase; });
  /**
   * A session batch whose leg Talkr rings at once and parks until a seller
   * answers (talkr docs/dialers.md, the parked rep leg), so the seller lands
   * on a line that is already up instead of waiting for this browser to ring
   * and pick up. `parkedRef`: the leg on the line is that one and no seller is
   * on it yet. `goLiveRef`: it has picked up; this makes it the call once
   * Talkr says who answered. `bridgedRef`: Talkr said so before it was up.
   */
  const parkedRef = useRef(false);
  const goLiveRef = useRef<(() => void) | null>(null);
  const bridgedRef = useRef(false);
  /** A parked leg's way onto a call, kept so it can wait and go live a second time (repark). */
  const againRef = useRef<(() => void) | null>(null);
  /** The live leg's own end handler: calling a batch off clears the line before the next press dials. */
  const endNowRef = useRef<(() => void) | null>(null);
  /** Counts legs attached, so a late answer about an ended leg cannot act on the one that followed it. */
  const legSeq = useRef(0);
  const lockRef = useRef<SoftphoneLock | null>(null);
  const releaseRef = useRef<() => boolean>(() => false);
  const takeoverRef = useRef<() => void>(() => undefined);
  const reconnectRef = useRef<() => void>(() => undefined);
  const initRef = useRef<(opts?: { soft?: boolean }) => Promise<boolean>>(async () => false);
  /** The registration check is already trying (reregister). */
  const reregistering = useRef(false);
  /** False once the hook is disabled or unmounted: a retry that was waiting must not build a phone after that. */
  const aliveRef = useRef(false);

  const onHold = participants.some((p) => p.role !== 'agent' && p.state !== 'left' && p.hold);

  const refreshParticipants = useCallback(async () => {
    const id = callIdRef.current;
    if (!id) return;
    try {
      const r = await talkr.participants(id);
      setParticipants(r.participants);
    } catch {
      /* the roster is advisory */
    }
  }, []);

  /** Wire a media leg's lifecycle into state. Shared by outbound and accepted inbound. */
  const attach = useCallback((leg: EngineCall, record: CallDto, opts?: { awaitSeller?: boolean; parked?: boolean; settle?: SettleLine; timing?: DialTiming }) => {
    callRef.current = leg;
    const mine = ++legSeq.current;
    /** When a seller was put on this leg, for how long the rep was actually on with them. */
    let liveAt: number | null = null;
    parkedRef.current = !!opts?.parked;
    goLiveRef.current = null;
    setAwaitSeller(!!opts?.awaitSeller);
    setSellerPending(!!opts?.awaitSeller);
    callIdRef.current = record.id;
    setCall(record);
    setMuted(false);
    setParticipants([]);
    setControlError(null);
    setRingOut(null);
    setMachine(null);
    let ringCheck: number | null = null;
    let up = false;
    leg.on('ringing', () => {
      setPhase((p) => (p === 'connecting' ? 'ringing' : p));
      engineRef.current?.primePlayback?.();
      const hearCarrier = () => {
        // Answered since: the far end is what plays now, never the ringback's mute.
        if (up) return;
        const prefs = getAudioPrefs();
        // The carrier's early media is the piano hold music. While this
        // browser is playing its own ringback (a built-in tone or an MP3),
        // that piano stays muted. It comes back the moment they answer.
        if (prefs.outgoingRingback) {
          setCarrierHeard(false);
          return;
        }
        setCarrierHeard(true);
        if (yieldLocalRingToCarrier({
          touch: isTouchPhone(),
          remoteAudio: remoteHasLiveAudio(leg.remoteStream()),
          customWaitMusic: !!prefs.outgoingCustomRingtoneUrl,
        })) stopRing();
      };
      hearCarrier();
      // The second look used to run even after a quick answer and mute the
      // far end for the whole call (the rep heard nothing, the seller heard them).
      if (ringCheck) window.clearTimeout(ringCheck);
      ringCheck = window.setTimeout(hearCarrier, 400);
    });
    const goLive = () => {
      parkedRef.current = false;
      goLiveRef.current = null;
      liveAt = Date.now();
      // On Telnyx this leg is answered on joining the room, before the seller
      // picks up. While the browser plays its own ringback the carrier (whose
      // early media is a second ringback) stays muted until they answer
      // (the seller watch below); otherwise the far end plays now.
      setCarrierHeard(!(opts?.awaitSeller && getAudioPrefs().outgoingRingback));
      stopRing();
      setStartedAt(Date.now());
      setEndedAt(null);
      setPhase('in_call');
      engineRef.current?.primePlayback?.();
      playEvent('connected');
      void refreshParticipants();
    };
    againRef.current = opts?.parked ? goLive : null;
    leg.on('accept', () => {
      up = true;
      opts?.timing?.mark('media');
      // The line of a hand-dial is written when the seller answers (the seller watch) or the leg ends.
      if (!opts?.awaitSeller) opts?.timing?.finish('up');
      if (ringCheck) {
        window.clearTimeout(ringCheck);
        ringCheck = null;
      }
      // Parked: the leg is up but nobody has answered a line yet. To the rep,
      // and to the session's counters, it is still ringing until Talkr names
      // the seller it moved onto it (retarget).
      if (parkedRef.current && !bridgedRef.current) {
        goLiveRef.current = goLive;
        setPhase('ringing');
        return;
      }
      goLive();
    });
    leg.on('mute', (m: boolean) => setMuted(m));
    let ended = false;
    const onEnd = () => {
      if (ended) return;
      ended = true;
      opts?.timing?.finish('ended');
      // A leg cancelled within 400 ms of ringing: the second look must not
      // run after this and mute the shared far-end element for the next call.
      up = true;
      if (ringCheck) {
        window.clearTimeout(ringCheck);
        ringCheck = null;
      }
      setCarrierHeard(true);
      setAwaitSeller(false);
      stopRing();
      // The carrier keeps its own capture after the signaling ends. Stopping
      // the gesture probe and the leg, then dropping any input the audio
      // helper re-opened on devicechange, is what turns the mic light off.
      const gesture = gestureRef.current;
      gestureRef.current = null;
      void gesture?.then((s) => s && probeTracksToStop(s, null, false).forEach((t) => t.stop()));
      leg.localStream()?.getTracks().forEach((t) => t.stop());
      const release = () => engineRef.current?.audio.unsetInputDevice().catch(() => undefined);
      void release();
      // Twilio schedules a fresh getUserMedia on setTimeout(0) when the
      // default track ends. A second release runs after that reopen.
      setTimeout(() => void release(), 0);
      setTimeout(() => void release(), 300);
      callRef.current = null;
      endNowRef.current = null;
      // A parked leg nobody was ever put on (the batch rang out, was called
      // off, or Talkr let it go): not a call, so no ended tone and no wrap-up.
      const neverLive = parkedRef.current;
      parkedRef.current = false;
      goLiveRef.current = null;
      againRef.current = null;
      setEndedAt(Date.now());
      if (!neverLive) playEvent('ended');
      const go = endGo.current;
      endGo.current = null;
      const auto = endAuto.current;
      endAuto.current = false;
      setMachine(null);
      if (neverLive) {
        callIdRef.current = null;
        setCall(null);
        setPhase('idle');
      } else if (go) {
        setPhase('idle');
        window.dispatchEvent(new CustomEvent(go === 'dropped' ? VM_DROPPED_EVENT : MACHINE_HANGUP_EVENT, { detail: { auto } }));
      } else if (opts?.settle) {
        // A dial session's line. A wrap-up, with its summary and transcript,
        // is for a call the rep talked on: not for a machine Talkr took off
        // the line, and not for a connection that was gone in a second or two.
        const liveMs = liveAt ? Date.now() - liveAt : 0;
        const id = callIdRef.current;
        const decide = (wrap: boolean, why: string, machine = false) => {
          // Another call took the line while Talkr was being asked.
          if (legSeq.current !== mine || callRef.current) return;
          reportClientError(new Error(`session line ended live=${(liveMs / 1000).toFixed(1)}s ${why} wrapup=${wrap ? 'yes' : 'no'}`), { kind: 'softphone', where: `softphone call ${id ?? '?'}` });
          if (wrap) { setPhase('wrapup'); return; }
          callIdRef.current = null;
          setCall(null);
          setStartedAt(null);
          setPhase('idle');
          window.dispatchEvent(new CustomEvent(machine ? VM_DROPPED_EVENT : MACHINE_HANGUP_EVENT, { detail: { auto: true } }));
        };
        if (!sessionCallNeedsWrapUp({ liveMs })) {
          decide(false, 'too short to be a conversation');
        } else {
          const asked = opts.settle().catch(() => null);
          const gaveUp = new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 2_000));
          void Promise.race([asked, gaveUp]).then((v) => {
            const wrap = !v || sessionCallNeedsWrapUp({ liveMs, answeredBy: v.answeredBy, abandoned: v.abandoned });
            decide(wrap, v ? `answeredBy=${v.answeredBy ?? 'person'}${v.abandoned ? ' abandoned' : ''}` : 'verdict unknown', !!v && isMachineAnsweredBy(v.answeredBy));
          });
        }
      } else {
        setPhase('wrapup');
      }
    };
    endNowRef.current = onEnd;
    leg.on('disconnect', onEnd);
    leg.on('cancel', onEnd);
    leg.on('error', (err: { message?: string }) => {
      setControlError(err?.message ?? 'The call dropped.');
      onEnd();
    });
  }, [refreshParticipants]);

  // Talkr's stream names the machine; the leg itself cannot hear the beep.
  useEffect(() => onTalkrEvent((e) => {
    const verdict = machineFromEvent(e, callIdRef.current);
    if (verdict && callRef.current) setMachine(verdict);
  }), []);

  /** Keep the credential fresh for as long as the softphone is up. */
  const scheduleRefresh = useCallback((engine: SoftphoneEngine, ttlSeconds: number) => {
    const beforeExpiry = (seconds: number) => Math.max(30, seconds - 60) * 1000;
    let failures = 0;
    const arm = (ms: number) => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      refreshTimer.current = setTimeout(async () => {
        refreshTimer.current = null;
        if (engineRef.current !== engine) return;
        try {
          const t = await talkr.voiceToken();
          if (engineRef.current !== engine) return;
          engine.updateToken(t.token);
          tokenRef.current = { at: Date.now(), ttlSeconds: t.ttl_seconds };
          failures = 0;
          arm(beforeExpiry(t.ttl_seconds));
        } catch {
          // One failed ask used to end the refresh for good, and the phone
          // ran on until its credential expired. Ask again, backing off.
          if (engineRef.current !== engine) return;
          failures += 1;
          arm(tokenRetryMs(failures));
        }
      }, ms);
    };
    arm(beforeExpiry(ttlSeconds));
  }, []);

  /**
   * The per-dial credential ask, moved behind a dial that did not wait for it.
   * `cutover` turns true if Talkr now mints for the other carrier.
   */
  const refreshBehindDial = useCallback((engine: SoftphoneEngine): { cutover: boolean } => {
    const seen = { cutover: false };
    void talkr.voiceToken().then((t) => {
      timingRef.current?.mark('token');
      if (engineRef.current !== engine) return;
      if (engineKindOf(t) !== engine.kind) {
        seen.cutover = true;
        // The next dial waits for the credential again, and that path rebuilds.
        tokenRef.current = null;
        return;
      }
      engine.updateToken(t.token);
      tokenRef.current = { at: Date.now(), ttlSeconds: t.ttl_seconds };
      scheduleRefresh(engine, t.ttl_seconds);
    }).catch(() => undefined); // the scheduled refresh keeps asking
    return seen;
  }, [scheduleRefresh]);

  const showOtherTab = useCallback(() => {
    setDeviceState('error');
    setErr(PHONE_OTHER_TAB);
    setDeviceAction({ label: USE_PHONE_HERE, run: () => takeoverRef.current() });
  }, [setErr]);

  const phoneInOtherTab = useCallback(() => lockRef.current?.status() === 'other', []);

  // `soft`: a failure leaves the lock and the state alone and only answers
  // false, for a caller that is about to try again (the registration check).
  const initDevice = useCallback(async (opts?: { claim?: boolean; soft?: boolean }): Promise<boolean> => {
    if (!enabled) return false;
    // A drop mid-call ('off') must not rebuild the engine under the live leg:
    // destroying it ends the call, and on Telnyx may never say so, leaving the
    // phase stuck in_call. The media often outlives the signalling socket, so
    // the call is left to finish and the reconnect waits for it.
    if (callRef.current && engineRef.current) return false;
    // Never skip a token fetch when "ready": a carrier cutover (Twilio → Telnyx)
    // leaves a registered engine that can no longer place calls. Always ask
    // /v1/voice/token and rebuild when provider changes.
    if (initPromise.current) {
      const ok = await initPromise.current;
      if (ok || !opts?.claim) return ok;
      if (callRef.current && engineRef.current) return false;
    }
    // A press takes the phone from whichever tab holds it. Automatic
    // registration backs off, and a tab the rep is not looking at does not
    // even ask — restored background tabs were registering over the live one.
    if (opts?.claim && lockRef.current) {
      lockRef.current.takeover();
      if (!lockRef.current.holding()) {
        showOtherTab();
        return false;
      }
    }
    const run = (async () => {
      if (!opts?.claim) {
        // The tab that already holds the phone may renew it while hidden: it is the one that rings.
        if (!lockRef.current?.holding() && !mayAutoAcquirePhone(typeof document === 'undefined' ? null : document)) return false;
        const gate = lockRef.current?.tryHold() ?? 'ok';
        if (gate === 'other') {
          showOtherTab();
          return false;
        }
      }
      setDeviceState('connecting');
      setErr(null);
      setDeviceAction(null);
      try {
        const token = await talkr.voiceToken();
        const tokenAt = Date.now();
        timingRef.current?.mark('token');
        const existing = engineRef.current;
        if (existing && existing.kind === engineKindOf(token) && existing.isRegistered() && deviceState === 'ready') {
          existing.updateToken(token.token);
          await existing.register();
          scheduleRefresh(existing, token.ttl_seconds);
          tokenRef.current = { at: tokenAt, ttlSeconds: token.ttl_seconds };
          setDeviceState('ready');
          setCarrier(existing.kind);
          return true;
        }
        if (existing) {
          engineRef.current = null;
          existing.destroy();
        }
        let engine: SoftphoneEngine | null = null;
        engine = await createEngine(token, {
          onRegistered: () => {
            if (engineRef.current === engine) setDeviceState('ready');
          },
          onUnregistered: () => {
            if (engineRef.current === engine) setDeviceState((s) => (s === 'error' ? s : 'off'));
          },
          onError: (err) => {
            // Ending a call that is still ringing is a hangup, not a broken phone.
            if (isBenignHangupError(err.message)) {
              if (deviceErrorRef.current && isBenignHangupError(deviceErrorRef.current)) setErr(null);
              return;
            }
            setErr(err.message);
            if (err.fatal && engineRef.current === engine) setDeviceState('error');
          },
          onIncoming: (leg) => {
            // On Telnyx every outbound call rings this browser back from our
            // own caller ID. If the engine fails to claim that invite as its
            // pending leg (ANI mismatch, dual registration), it lands here
            // while `openingRef` is still true. Rejecting it sends
            // SipHangupCause=486 and the outbound call dies in ~1s before the
            // seller is ever dialed — which is exactly the "signs in, call
            // hangs up, never rings" failure. Ignore while connecting; the
            // connect() timeout still covers a miss.
            if (openingRef.current) return;
            // Truly on another call: only busy-reject a customer inbound.
            // An invite from one of our numbers is another softphone's
            // outbound ring-back (or our own late leg) — hanging it up also
            // produces 486 and can cancel the fork the answering client holds.
            const offer = (info: IncomingInfo) => {
              incomingRef.current = leg;
              setIncoming(info);
              const clear = () => {
                if (incomingRef.current === leg) {
                  incomingRef.current = null;
                  setIncoming(null);
                }
              };
              // The caller hung up (or routing moved on) before anyone here answered.
              leg.on('cancel', () => {
                if (incomingRef.current === leg) {
                  if (!isBellCategoryMuted('Call')) playEvent('missed');
                  // Rang out while the rep stayed on the other line: say who it was.
                  if (callRef.current) setCalledBack(info.from);
                }
                clear();
              });
              leg.on('disconnect', clear);
              leg.on('reject', clear);
            };
            const own = isOwnNumberInvite(leg.from, ownNumbersRef.current);
            if (callRef.current) {
              // Our own caller-ID ringing back is the outbound leg, not a second person.
              if (busyAnswer({ ownNumber: own }) === 'ignore') return;
              // Call waiting: Talkr only rings a rep on a live call for their
              // own line or a caller they were still dialing. The card says who
              // they are on with; Accept ends that call and takes this one.
              if (incomingRef.current) { leg.reject(); return; }
              offer({ from: leg.from ?? 'Unknown', talkrCallId: leg.talkrCallId, waiting: true });
              return;
            }
            if (own) {
              // Our own number ringing an idle browser: a teammate transferring
              // a call here, or the supervisor leg this rep asked for. Talkr
              // knows which; anything it does not know is a stray ring-back.
              void offeredLeg().then((o) => {
                if (!o || callRef.current || incomingRef.current) return;
                offer({ from: o.customer_number, talkrCallId: o.call.id, transferFrom: o.role === 'teammate' ? (o.from_rep ?? 'a teammate') : null });
              });
              return;
            }
            offer({ from: leg.from ?? 'Unknown', talkrCallId: leg.talkrCallId });
          },
        });
        engineRef.current = engine;
        applyAudio(engine);
        setCarrier(engine.kind);
        await engine.register();
        // Org numbers so the engine recognises a server leg that presents a
        // different ANI than the call's own caller ID.
        void talkr
          .me()
          .then((me) => {
            const numbers = (me.org_numbers ?? []).map((n) => n.phone_e164);
            ownNumbersRef.current = new Set(numbers.map(last10).filter((n) => n.length === 10));
            engine?.setOwnNumbers?.(numbers);
          })
          .catch(() => undefined);
        scheduleRefresh(engine, token.ttl_seconds);
        tokenRef.current = { at: tokenAt, ttlSeconds: token.ttl_seconds };
        setDeviceState('ready');
        return true;
      } catch (err) {
        if (opts?.soft) return false;
        lockRef.current?.release();
        setDeviceState('error');
        setErr(refusalText(err));
        setDeviceAction(null);
        return false;
      } finally {
        initPromise.current = null;
      }
    })();
    initPromise.current = run;
    return run;
  }, [enabled, deviceState, scheduleRefresh, showOtherTab, setErr]);

  // The rep's mic, speaker and processing choices follow them onto the engine,
  // now and whenever Settings → Talkr → Audio changes them.
  useEffect(() => subscribeAudioPrefs(() => {
    if (engineRef.current) applyAudio(engineRef.current);
  }), []);

  // Ring while a call is offered to this browser; the card clearing (answer,
  // decline, caller hung up) stops it.
  useEffect(() => {
    if (!incoming) return;
    // Call waiting: a short tone in the ear, not the ringtone over the conversation.
    if (incoming.waiting) {
      if (!isBellCategoryMuted('Call')) playEvent('missed', undefined, undefined, { inEar: true });
      return;
    }
    startRing();
    return stopRing;
  }, [incoming]);

  // Outbound ringback while connecting/ringing — same custom MP3 or built-in
  // tone as Settings → Talkr → Audio (inbox, dialer, and floating call share
  // this softphone hook).
  useEffect(() => {
    // An offered inbound call rings with startRing. Outbound ringback must
    // not start over it, or a call coming in sounds like one you placed.
    if (incoming) return;
    // On Telnyx the rep's leg is answered the moment it joins the room, while
    // the seller's phone is only starting to ring: keep ringing until they pick up.
    if (phase !== 'connecting' && phase !== 'ringing' && !(phase === 'in_call' && awaitSeller)) return;
    startOutgoingRing(bridgeWaitRef.current || parkedRef.current);
    return stopRing;
  }, [phase, incoming, awaitSeller]);

  // Watch for the seller's pickup (lib/ring-guard.ts sellerState). Fast, so
  // the ringback stops on their hello; the far end is already playing.
  const sellerWatchId = phase === 'in_call' && awaitSeller && call?.direction === 'outbound' ? call.id : null;
  useEffect(() => {
    if (!sellerWatchId) return;
    const since = Date.now();
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    // Answered (or given up on): the ringback stops and the far end is heard.
    const done = () => { stop = true; setAwaitSeller(false); setCarrierHeard(true); };
    // No read has come back for SELLER_MUTE_CAP_MS: stop guessing and let the
    // far end play. Each read that does come back pushes this out again, so a
    // seller whose phone is simply still ringing stays behind the ringback.
    let cap: ReturnType<typeof setTimeout> | null = null;
    const armCap = () => {
      if (cap) clearTimeout(cap);
      cap = setTimeout(() => { if (!stop) setCarrierHeard(true); }, SELLER_MUTE_CAP_MS);
    };
    armCap();
    let reading = false;
    let again = false;
    const tick = async () => {
      if (stop) return;
      // A nudge during a read: that read may predate the answer, so read once more right after it.
      if (reading) { again = true; return; }
      const upFor = Date.now() - since;
      // A leg still up a minute in is no longer ringing (carriers give up near 30 s): someone is there.
      if (upFor > RING_GUARD_WINDOW_MS) { setSellerPending(false); return done(); }
      reading = true;
      try {
        const r = await talkr.call(sellerWatchId);
        if (stop || callIdRef.current !== sellerWatchId) return;
        armCap();
        const s = sellerState(r.events);
        // No claim at all: a path where the rep's own leg is the dial, so its answer is the seller's.
        if (s === 'answered' || (s === 'no_claim' && upFor >= SELLER_CLAIM_GRACE_MS)) {
          setSellerPending(false);
          const timing = timingRef.current;
          if (timing?.callId === sellerWatchId) {
            timing.mark('answered');
            timing.finish('answered');
          }
        }
        if (s === 'answered' || (s === 'no_claim' && upFor >= SELLER_CLAIM_GRACE_MS) || legEndedOnServer(r.call.status)) return done();
      } catch {
        /* retried on the next tick */
      } finally {
        reading = false;
      }
      if (!stop) timer = setTimeout(() => void tick(), again ? 0 : SELLER_POLL_MS);
      again = false;
    };
    void tick();
    // Talkr's stream says the call changed the moment the seller picks up:
    // read now, not up to SELLER_POLL_MS later. The poll stays as the fallback.
    const offNudge = onTalkrEvent((e) => {
      if (stop) return;
      // Talkr named the seller's leg as answered: open the ear now, no read.
      if (sellerAnsweredEvent(e, sellerWatchId)) {
        setSellerPending(false);
        const timing = timingRef.current;
        if (timing?.callId === sellerWatchId) {
          timing.mark('answered');
          timing.finish('answered');
        }
        return done();
      }
      if (!callNudge(e, sellerWatchId)) return;
      if (timer) { clearTimeout(timer); timer = null; }
      void tick();
    });
    return () => {
      stop = true;
      offNudge();
      if (timer) clearTimeout(timer);
      if (cap) clearTimeout(cap);
    };
  }, [sellerWatchId]);

  // No automatic reload (a new deploy's chunk guard) while anyone is on the phone.
  useEffect(() => {
    setOnCall(phase !== 'idle' || incoming !== null);
  }, [phase, incoming]);
  useEffect(() => () => setOnCall(false), []);

  // A phone call plays in the receiver until Speaker is tapped. The incoming
  // ringtone stays on the loudspeaker; the route applies once this browser is
  // actually on the call. The next call starts in the receiver again.
  useEffect(() => {
    if (!isTouchPhone()) return;
    const onCall = !incoming && (phase === 'connecting' || phase === 'ringing' || phase === 'in_call');
    if (!onCall) {
      releaseCallAudioSession();
      if (phase === 'idle' || phase === 'wrapup') resetCallRoute();
      return;
    }
    const wanted = getCallRoute();
    const engine = engineRef.current;
    void applyCallRoute(wanted, outputSinks(engine)).then((sink) => {
      if (getCallRoute() !== wanted) return;
      void engine?.audio.speakerDevices.set(sink).catch(() => undefined);
    });
  }, [phase, incoming]);

  // The ring guard (lib/ring-guard.ts). While an outbound call is young, re-read
  // it: once Talkr says the seller's side is over, or the rep has sat alone in
  // the room past Talkr's own retry, hang the rep's leg up instead of leaving
  // them on a dead line with the clock running.
  const watchCallId = phase === 'in_call' && call?.direction === 'outbound' ? call.id : null;
  useEffect(() => {
    if (!watchCallId) return;
    const since = Date.now();
    let stop = false;
    let sawSeller = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (stop) return;
      const upForMs = Date.now() - since;
      if (upForMs > RING_GUARD_WINDOW_MS) return;
      try {
        // The roster is only needed to spot a seller who was never dialled.
        const wantRoster = !sawSeller && upForMs >= NEVER_DIALED_AFTER_MS;
        const [fresh, roster] = await Promise.all([
          talkr.call(watchCallId).then((r) => r.call),
          wantRoster ? talkr.participants(watchCallId).then((r) => r.participants as RosterRow[]).catch(() => null) : Promise.resolve(null),
        ]);
        if (stop || callIdRef.current !== watchCallId) return;
        if (roster?.some((p) => p.role !== 'agent')) sawSeller = true;
        const verdict = ringVerdict({ status: fresh.status, roster: sawSeller ? null : roster, upForMs: Date.now() - since });
        const leg = callRef.current;
        if (verdict && leg) {
          setCall(fresh);
          setRingOut(verdict);
          setControlError(verdict.message);
          leg.disconnect();
          return;
        }
      } catch {
        /* a missed read is retried on the next tick */
      }
      if (!stop) timer = setTimeout(() => void tick(), RING_GUARD_POLL_MS);
    };
    timer = setTimeout(() => void tick(), RING_GUARD_POLL_MS);
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [watchCallId]);

  // Tear the engine down when the hook is disabled (sign-out) or unmounts.
  // The cleanup runs on both, so one effect covers both paths.
  useEffect(() => {
    if (!enabled) return;
    return () => {
      if (refreshTimer.current) clearTimeout(refreshTimer.current);
      engineRef.current?.destroy();
      engineRef.current = null;
      setDeviceState('off');
    };
  }, [enabled]);

  /**
   * Open this browser's leg for a call, creating it first or taking one the
   * server has already created.
   *
   * A dial session's `next` creates the call itself (docs/dialers.md §3) and
   * hands back the record, so the browser's job there is only the leg. Both
   * paths are otherwise identical — the mic gesture, the engine, the
   * cancelled-while-connecting guard — and keeping them one function is what
   * stops the power dialer drifting away from click-to-call.
   */
  /** Set while `awaitBridge` is waiting for Talkr's invite, so End cancels the wait instead of opening a wrap-up. */
  const bridgeWaitRef = useRef(false);

  const openLeg = useCallback(
    async (obtain: () => Promise<CallDto>, existing = false, gesture?: Promise<MediaStream | null>, bridge?: { timeoutMs: number; ring?: () => Promise<boolean>; settle?: SettleLine }): Promise<CallDto> => {
      if (callRef.current || openingRef.current) throw new Error('A call is already active.');
      // Before the microphone, the ring, or any await. Another tab holding
      // the phone is not a mic problem and it is not "the softphone could
      // not connect". Name it and offer the button that takes the lock.
      // Stealing on the dial itself would register a second phone under a
      // call that is live over there. Connect, Retry, Enable and Use phone
      // here are the presses that take it; Call is the one that asks.
      const elsewhere = callWhileLockedElsewhere(lockRef.current?.status() ?? 'free');
      if (elsewhere) {
        showOtherTab();
        throw Object.assign(new Error(PHONE_OTHER_TAB), { code: 'other_tab' as const });
      }
      // Set before the first await: End pressed at any point from here on
      // must be seen by the checks below, not wiped by a reset after it.
      openingRef.current = true;
      cancelledRef.current = false;
      bridgedRef.current = false;
      // Still inside the tap. A phone will not play wait music, or the far
      // end, on an element that has not played from this gesture.
      primeRemoteCallAudio();
      engineRef.current?.primePlayback?.();
      // A session batch rings on Talkr's side: this tone is all the rep hears until someone answers.
      startOutgoingRing(!!bridge);
      // Ask for the mic now, while this still runs inside the rep's tap: iOS
      // Safari only prompts (and only lets the far end's audio autoplay) from
      // a gesture, and everything after the first await below is not one.
      // A dial session opens this inside its own tap and passes it in, because
      // the leg itself starts only after the server answers.
      const mic: Promise<MediaStream | null> = gesture ?? openMic();
      // Marks for one line per call in client_errors: where the time to ring went.
      const timing = startDialTiming(bridge ? 'batch' : existing ? 'session' : 'hand');
      timingRef.current = timing;
      void mic.then(() => timing.mark('mic'), () => undefined);
      // `code: 'device'`: this browser cannot carry the call at all (no WebRTC,
      // mic refused, carrier login failed), as opposed to Talkr refusing it.
      // Thrown before the call exists, so nothing was dialled.
      const deviceFailure = (message: string) => Object.assign(new Error(message), { code: 'device' as const });
      // End pressed before anything was dialled. Not a failure to show anyone.
      const cancelled = () => Object.assign(new Error('The call was cancelled.'), { code: 'cancelled' as const });
      try {
        // A registered phone on a credential with life left dials now. The
        // credential is still asked for on every dial, behind the call: a
        // carrier cutover (see initDevice) shows up as a token for the other
        // carrier, and the engine is rebuilt before the leg opens (below).
        const live = engineRef.current;
        const behind = live && dialSkipsTokenWait({
          registered: live.isRegistered(),
          ready: deviceState === 'ready',
          holding: !!lockRef.current?.holding(),
          tokenAt: tokenRef.current?.at ?? null,
          ttlSeconds: tokenRef.current?.ttlSeconds ?? 0,
          now: Date.now(),
        }) ? refreshBehindDial(live) : null;
        timing.fast = !!behind;
        // Nothing below needs another step's answer until the leg opens (it
        // needs the call id and a registered engine), so the mic, the phone
        // and the call come up together instead of one after the other.
        // A hand-dial on a ready phone is created on Talkr now. Creating it
        // rings nobody: opening the leg does.
        let created: Promise<CallDto> | null = null;
        if (behind && !existing) {
          setPhase('connecting');
          setStartedAt(null);
          setEndedAt(null);
          created = obtain();
          created.catch(() => undefined); // read below, in order
        }
        /** The mic or the phone failed with the call already asked for: close it on Talkr, where nothing else will. */
        const unwind = () => {
          if (!created) return;
          void created.then((r) => talkr.hangupCall(r.id)).catch(() => undefined);
          setPhase('idle');
        };
        // Otherwise the lock is free or already ours. Claim it so a press is
        // not the automatic path that backs off.
        // Started beside the mic, read after it: a refused mic says so at once.
        const phone = behind ? true : initDevice({ claim: true });
        if (!(await mic)) {
          unwind();
          throw deviceFailure(await micFailureText());
        }
        const ok = await phone;
        if (!behind) timing.mark('phone');
        let engine = engineRef.current;
        if (!ok || !engine) {
          unwind();
          const reason = deviceErrorRef.current ?? 'The softphone could not connect.';
          if (reason === PHONE_OTHER_TAB || lockRef.current?.status() === 'other') {
            showOtherTab();
            throw Object.assign(new Error(PHONE_OTHER_TAB), { code: 'other_tab' as const });
          }
          throw deviceFailure(reason);
        }
        // A call the server already created (dial session) still gets its
        // wrap-up, below; one not yet created is simply never created.
        // One already asked for is closed out below, like End during the create.
        if (cancelledRef.current && !existing && !created) {
          timing.outcome = 'cancelled';
          throw cancelled();
        }
        if (!created) {
          setPhase('connecting');
          setStartedAt(null);
          setEndedAt(null);
        }
        let record: CallDto;
        try {
          record = await (created ?? obtain());
        } catch (err) {
          setPhase('idle');
          throw new Error(refusalText(err));
        }
        setCall(record);
        callIdRef.current = record.id;
        timing.callId = record.id;
        if (!existing) timing.mark('createCall');
        // End pressed with the call already on the server (cancelledDial).
        const dropCancelled = () => {
          timing.outcome = 'cancelled';
          cancelledRef.current = false;
          callIdRef.current = null;
          const end = cancelledDial(!!bridge);
          if (end.hangup) void talkr.hangupCall(record.id).catch(() => undefined);
          if (!end.keepCall) setCall(null);
          setPhase(end.phase);
        };
        // End pressed while the call was being created: it exists on the
        // server, so keep the record for wrap-up, but never open the leg — on
        // Telnyx opening it is what rings the seller.
        if (cancelledRef.current) {
          dropCancelled();
          // A batch nobody was bridged on yet has nothing to wrap up.
          if (bridge) throw cancelled();
          return record;
        }
        let leg: EngineCall;
        let parked = false;
        try {
          if (behind?.cutover) {
            // The carrier changed under the engine this dial started on, and
            // it can no longer place calls: rebuild, as the awaited path does.
            if (!(await initDevice({ claim: true })) || !engineRef.current) throw new BrowserLegError('timeout');
            engine = engineRef.current;
          }
          if (bridge) {
            // The sellers are already ringing on Talkr's side; asking it to
            // ring a browser leg for this call would be refused (already
            // bound). Wait for the bridge invite instead: it comes from the
            // campaign's caller ID, which is this record's from_number.
            bridgeWaitRef.current = true;
            try {
              leg = await engine.connect(record.id, {
                // Asked for only now, with the softphone listening: Talkr rings
                // this browser for the batch and parks the leg (true), or says
                // no and rings it when a seller answers.
                ringServer: async () => {
                  parked = bridge.ring ? await bridge.ring().catch(() => false) : false;
                  timing.mark('browserLeg');
                },
                expectFrom: record.from_number,
                timeoutMs: bridge.timeoutMs,
              });
            } finally {
              bridgeWaitRef.current = false;
            }
          } else {
          // Twilio: the browser dials with the call id. Telnyx: the server rings
          // this browser for the call and the engine answers.
          // While the leg is on its way, watch the call: a leg the carrier
          // could not deliver ends it on Talkr in a second, and the invite
          // never comes. Fail into the same reconnect path as a lost invite.
          let watching = true;
          let watch: ReturnType<typeof setTimeout> | null = null;
          const serverEnded = new Promise<never>((_, reject) => {
            const tick = async () => {
              if (!watching) return;
              const fresh = await talkr.call(record.id).then((r) => r.call).catch(() => null);
              if (!watching) return;
              if (fresh && legEndedOnServer(fresh.status)) return reject(new BrowserLegError('timeout'));
              watch = setTimeout(() => void tick(), RING_GUARD_POLL_MS);
            };
            watch = setTimeout(() => void tick(), RING_GUARD_POLL_MS);
          });
          serverEnded.catch(() => undefined);
          try {
            leg = await Promise.race([
              engine.connect(record.id, {
                ringServer: async () => {
                  await talkr.ringBrowserLeg(record.id);
                  timing.mark('browserLeg');
                },
                expectFrom: record.from_number,
                // This browser answers the invite itself: a lost one fails in
                // seconds, into the same hang-up and re-register as before.
                inviteTimeoutMs: HAND_DIAL_INVITE_MS,
              }),
              serverEnded,
            ]);
          } finally {
            watching = false;
            if (watch) clearTimeout(watch);
          }
          }
        } catch (err) {
          // End pressed while the leg was on its way (hangup): the call is
          // hung up on Talkr and kept for the wrap-up. The phone is fine.
          if (!bridge && (err as { code?: string }).code === 'cancelled') {
            dropCancelled();
            return record;
          }
          callIdRef.current = null;
          setCall(null);
          setPhase('idle');
          // Nobody answered the batch, or the wait was called off: the phone
          // is fine, so no Reconnect and nothing to hang up on Talkr.
          if (bridge && (isBrowserLegError(err) || (err as { code?: string }).code === 'cancelled')) {
            timing.outcome = 'no_answer';
            throw Object.assign(new Error('Nobody answered.'), { code: 'no_answer' as const });
          }
          if (isBrowserLegError(err)) {
            void talkr.hangupCall(record.id).catch(() => undefined);
            const stuck = engineRef.current;
            engineRef.current = null;
            try { stuck?.destroy(); } catch { /* already gone */ }
            // The client is gone. Holding the lock here is what leaves every
            // other tab unable to register while this one waits on the rep.
            lockRef.current?.release();
            setDeviceState('error');
            setErr(err.message);
            setDeviceAction({ label: 'Reconnect', run: () => reconnectRef.current() });
          } else if (err instanceof TalkrError && err.code === 'timeout') {
            // Talkr never answered the ask to ring this browser, but the call
            // exists there: close it rather than leave it open behind the error.
            void talkr.hangupCall(record.id).catch(() => undefined);
          }
          throw new Error(refusalText(err));
        }
        timing.mark('invite');
        // End was pressed while this leg was still connecting: drop it instead
        // of wiring it up, or the far end answering would revive a call the
        // rep already ended.
        if (cancelledRef.current) {
          try { leg.disconnect(); } catch { /* already gone */ }
          dropCancelled();
          return record;
        }
        // A bridged batch leg arrives with the seller already on; a hand-dial
        // joins the room before the seller's phone rings.
        attach(leg, record, { awaitSeller: !bridge && record.direction === 'outbound', parked, settle: bridge?.settle, timing });
        return record;
      } finally {
        openingRef.current = false;
        // No leg came of it: the line says how far the dial got.
        if (!callRef.current) timing.finish();
        if (!callRef.current) stopRing();
        void mic.then((s) => {
          if (!s) return;
          const leg = callRef.current;
          if (!leg) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          // Keep a track the carrier is still sending. Stopping it here is
          // what leaves the mic on after Always.
          gestureRef.current = Promise.resolve(s);
          probeTracksToStop(s, leg.localStream(), true).forEach((t) => t.stop());
        });
      }
    },
    [attach, initDevice, showOtherTab, setErr, deviceState, refreshBehindDial],
  );

  const releaseDevice = useCallback(() => {
    if (callRef.current || openingRef.current || incomingRef.current) return false;
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    const engine = engineRef.current;
    engineRef.current = null;
    engine?.destroy();
    lockRef.current?.release();
    setDeviceState('off');
    return true;
  }, []);

  const takeover = useCallback(() => {
    if (callRef.current || openingRef.current) return;
    const engine = engineRef.current;
    engineRef.current = null;
    try { engine?.destroy(); } catch { /* already gone */ }
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    setDeviceAction(null);
    setErr(null);
    setDeviceState('off');
    // claim takes the lock from the other tab, then registers here.
    void initDevice({ claim: true });
  }, [initDevice, setErr]);

  const reconnect = useCallback(() => {
    if (callRef.current || openingRef.current) return;
    setDeviceAction(null);
    const engine = engineRef.current;
    engineRef.current = null;
    try { engine?.destroy(); } catch { /* already gone */ }
    if (refreshTimer.current) clearTimeout(refreshTimer.current);
    refreshTimer.current = null;
    setErr(null);
    setDeviceState('off');
    void initDevice({ claim: true });
  }, [initDevice, setErr]);

  useEffect(() => {
    releaseRef.current = releaseDevice;
    takeoverRef.current = takeover;
    reconnectRef.current = reconnect;
    initRef.current = initDevice;
  }, [releaseDevice, takeover, reconnect, initDevice]);

  useEffect(() => {
    aliveRef.current = enabled;
    return () => { aliveRef.current = false; };
  }, [enabled]);

  /** This tab is the phone, its registration is gone and nothing is on the line. */
  const deadRegistration = useCallback(() => needsReregister({
    holding: !!lockRef.current?.holding(),
    registered: !!engineRef.current?.isRegistered(),
    busy: !!(callRef.current || openingRef.current || incomingRef.current),
  }), []);

  /**
   * Register again, up to REREGISTER_TRIES times. The tries before the last
   * fail quietly; the last fails like any other, into the error state.
   */
  const reregister = useCallback(async () => {
    if (reregistering.current) return;
    reregistering.current = true;
    try {
      for (let tries = 1; tries <= REREGISTER_TRIES; tries++) {
        if (await initRef.current({ soft: tries < REREGISTER_TRIES })) return;
        const wait = reregisterRetryMs(tries);
        if (wait == null) return;
        await new Promise((r) => setTimeout(r, wait));
        // A call, another tab, a press or sign-out since: theirs to handle now.
        if (!aliveRef.current || !deadRegistration()) return;
      }
    } finally {
      reregistering.current = false;
    }
  }, [deadRegistration]);

  useEffect(() => {
    const lock = createSoftphoneLock({
      onLost: () => {
        if (!releaseRef.current()) return;
        showOtherTab();
      },
    });
    lockRef.current = lock;
    return () => {
      lock.destroy();
      if (lockRef.current === lock) lockRef.current = null;
    };
  }, [showOtherTab]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;
    const wake = () => {
      // Visible is not enough: a window behind another must not register.
      if (!mayAutoAcquirePhone(document)) return;
      const engine = engineRef.current;
      if (!engine || engine.isRegistered()) return;
      if (callRef.current || openingRef.current || incomingRef.current) return;
      if (lockRef.current?.tryHold() === 'other') {
        showOtherTab();
        return;
      }
      void initDevice();
    };
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('online', wake);
    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('online', wake);
    };
  }, [initDevice, showOtherTab]);

  // A registration can die with no focus, visibility or online event to say
  // so (a socket gone quiet, a re-login that failed). The tab holding the
  // phone checks on a timer, hidden or not. 'error' is left alone, as above.
  useEffect(() => {
    if (!enabled || deviceState === 'error') return;
    const timer = setInterval(() => {
      if (engineRef.current && deadRegistration()) void reregister();
    }, REREGISTER_CHECK_MS);
    return () => clearInterval(timer);
  }, [enabled, deviceState, deadRegistration, reregister]);

  // On a phone, leaving the tab (or closing it) lets go of the phone and its
  // mic. A live call is left alone; releaseDevice refuses while one is up.
  // The wake above registers again when the tab comes back.
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined' || !isTouchPhone()) return;
    const leave = (e: Event) => {
      if (e.type === 'pagehide' || document.visibilityState === 'hidden') releaseRef.current();
    };
    document.addEventListener('visibilitychange', leave);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', leave);
      window.removeEventListener('pagehide', leave);
    };
  }, []);

  useEffect(() => {
    if (deviceError !== PHONE_OTHER_TAB) return;
    // A background tab must not pick the phone up. Visible and focused tabs
    // retry every 30s; showing the tab tries immediately (the wake effect above).
    return everyWhileVisible(() => {
      if (!mayAutoAcquirePhone(document)) return;
      if (lockRef.current?.tryHold() !== 'ok') return;
      setErr(null);
      setDeviceAction(null);
      setDeviceState('off');
    }, 30_000);
  }, [deviceError, setErr]);

  const placeCall = useCallback<Softphone['placeCall']>(
    (input) => openLeg(async () => (await talkr.createCall(input)).call),
    [openLeg],
  );

  const connectToCall = useCallback<Softphone['connectToCall']>(
    (record, gesture) => openLeg(async () => record, true, gesture),
    [openLeg],
  );

  // Lines ring up to 30 s and the bridge adds its own 15 s; a little slack on top.
  const BRIDGE_WAIT_MS = 60_000;
  const awaitBridge = useCallback<Softphone['awaitBridge']>(
    (record, gesture, opts) => openLeg(async () => record, true, gesture, { timeoutMs: opts?.timeoutMs ?? BRIDGE_WAIT_MS, ring: opts?.ring, settle: opts?.settle }),
    [openLeg],
  );
  const cancelBridgeWait = useCallback(() => {
    // A parked leg whose batch is over: hang it up and clear the line now, so the next press can dial.
    const parked = parkedRef.current ? callRef.current : null;
    if (parked) {
      const end = endNowRef.current;
      try { parked.disconnect(); } catch { /* already gone */ }
      end?.();
      return;
    }
    if (!bridgeWaitRef.current) return;
    cancelledRef.current = true;
    engineRef.current?.cancelConnect?.();
  }, []);
  const retarget = useCallback((record: CallDto) => {
    if (!callRef.current && !bridgeWaitRef.current) return;
    callIdRef.current = record.id;
    setCall(record);
    // Talkr named the seller: a parked leg is their call from here (it is being moved into their room).
    bridgedRef.current = true;
    goLiveRef.current?.();
  }, []);

  const repark = useCallback((callId: string) => {
    // Only the call on the line, and only a leg Talkr parked for a batch.
    if (!callRef.current || callIdRef.current !== callId || !againRef.current || parkedRef.current) return;
    parkedRef.current = true;
    bridgedRef.current = false;
    goLiveRef.current = againRef.current;
    endGo.current = null;
    endAuto.current = false;
    setMachine(null);
    setParticipants([]);
    setStartedAt(null);
    setPhase('ringing');
  }, []);

  const acceptIncoming = useCallback(async () => {
    const leg = incomingRef.current;
    const info = incoming;
    if (!leg || !info) return;
    if (openingRef.current) return;
    // Call waiting: end the call on the line, then take this one.
    const current = callRef.current;
    if (current) {
      current.disconnect();
      for (let i = 0; i < 40 && callRef.current === current; i++) await new Promise((r) => setTimeout(r, 75));
      if (callRef.current || incomingRef.current !== leg) return;
    }
    incomingRef.current = null;
    setIncoming(null);
    primeRemoteCallAudio();
    engineRef.current?.primePlayback?.();
    const placeholder: CallDto = {
      id: info.talkrCallId ?? 'unknown',
      direction: 'inbound',
      status: 'in_progress',
      user_id: null,
      lead_id: null,
      contact_id: null,
      from_number: info.from,
      to_number: '',
      answered_at: null,
      ended_at: null,
      duration_seconds: null,
      disposition_id: null,
      contact_name: null,
      created_at: new Date().toISOString(),
    };
    attach(leg, placeholder);
    setStartedAt(Date.now());
    setEndedAt(null);
    setPhase('in_call');
    leg.accept();
    // A Telnyx invite names the caller, not our call. Without the id, hold,
    // add call and transfer have nothing to act on, so ask which call is
    // ringing from that number (what Talkr's own softphone does).
    const record = info.talkrCallId
      ? talkr.call(info.talkrCallId)
      : talkr.ringingCall(info.from);
    void record
      .then((r) => {
        if (callRef.current !== leg) return; // hung up before the answer came back
        callIdRef.current = r.call.id;
        setCall(r.call);
      })
      .catch(() => undefined);
  }, [attach, incoming]);

  const clearCalledBack = useCallback(() => setCalledBack(null), []);

  const rejectIncoming = useCallback(() => {
    incomingRef.current?.reject();
    incomingRef.current = null;
    setIncoming(null);
  }, []);

  const hangup = useCallback(() => {
    const c = callRef.current;
    if (c) c.disconnect();
    // Waiting on a batch: nothing is on the line yet, so stop waiting and go idle.
    else if (bridgeWaitRef.current) { cancelledRef.current = true; engineRef.current?.cancelConnect?.(); }
    else if (phase === 'connecting' || phase === 'ringing') {
      cancelledRef.current = true;
      setPhase('wrapup');
      // Stop waiting for the leg too. Left waiting, an invite that never came
      // turned this wrap-up into a phone error up to 30 s later, and one that
      // did come was answered (which is what rings the seller) to be hung up.
      engineRef.current?.cancelConnect?.({ dropLate: true });
    }
    // Still bringing up the mic or the softphone: nothing is dialled yet, so
    // there is no wrap-up to show — openLeg stops at its next check.
    else if (openingRef.current) cancelledRef.current = true;
  }, [phase]);

  const toggleMute = useCallback(() => {
    const c = callRef.current;
    if (!c) return;
    c.mute(!c.isMuted());
  }, []);

  const sendDigits = useCallback((digits: string) => {
    callRef.current?.sendDigits(digits);
  }, []);

  const control = useCallback(
    async (fn: (id: string) => Promise<unknown>) => {
      const id = callIdRef.current;
      if (!id) return;
      setControlError(null);
      try {
        await fn(id);
      } catch (err) {
        setControlError(refusalText(err));
      } finally {
        void refreshParticipants();
      }
    },
    [refreshParticipants],
  );

  const toggleHold = useCallback(() => control((id) => talkr.hold(id, !onHold)), [control, onHold]);
  const addParticipant = useCallback<Softphone['addParticipant']>((input) => control((id) => talkr.addParticipant(id, input)), [control]);
  const transfer = useCallback<Softphone['transfer']>((input) => control((id) => talkr.transfer(id, input)), [control]);
  const completeTransfer = useCallback(() => control((id) => talkr.completeTransfer(id)), [control]);

  const getStreams = useCallback(() => {
    const c = callRef.current;
    if (!c) return { local: null, remote: null };
    return { local: c.localStream(), remote: c.remoteStream() };
  }, []);

  const finishWrapup = useCallback(() => {
    callIdRef.current = null;
    setRingOut(null);
    setCall(null);
    setStartedAt(null);
    setEndedAt(null);
    setParticipants([]);
    setMuted(false);
    setMachine(null);
    setPhase('idle');
  }, []);

  // A session line Talkr took to the drop itself (talkr /twiml/campaign-amd):
  // the seller is bridged here the moment they answer, the machine verdict
  // comes later, and on a beep Talkr plays the recording and hangs this leg
  // up. That hang-up is a machine, not a call to wrap up.
  useEffect(() => onTalkrEvent((e) => {
    if (e.type !== 'session.updated') return;
    const hit = lineEvent(e);
    if (hit?.state !== 'machine' || hit.callId !== callIdRef.current) return;
    // `machine_rep`: the rep pressed Drop VM, so power still waits for their Next.
    const top = (e.data ?? {}) as Record<string, unknown>;
    const inner = (top.data && typeof top.data === 'object' ? top.data : {}) as Record<string, unknown>;
    const auto = (inner.answeredBy ?? top.answeredBy) !== 'machine_rep';
    // Talkr kept this leg up for the lines still ringing: back to waiting, nothing to hang up.
    if ((inner.parked ?? top.parked) === true) { repark(hit.callId); return; }
    const leg = callRef.current;
    if (leg) {
      endGo.current = 'dropped';
      endAuto.current = auto;
      // Talkr's hang-up for this leg can be lost: do not leave the rep on a dead line.
      // Not a leg that has since gone back to waiting (repark heard from the session poll).
      window.setTimeout(() => { if (callRef.current === leg && !parkedRef.current) leg.disconnect(); }, 3_000);
      return;
    }
    // The hang-up got here first and opened a wrap-up for a machine.
    if (phaseRef.current !== 'wrapup') return;
    finishWrapup();
    window.dispatchEvent(new CustomEvent(VM_DROPPED_EVENT, { detail: { auto } }));
  }), [finishWrapup, repark]);

  const getAudio = useCallback(() => engineRef.current?.audio ?? null, []);

  const dropVoicemail = useCallback(async (url: string) => {
    const leg = callRef.current;
    const id = callIdRef.current;
    const peer = leg?.peerConnection() ?? null;
    if (!leg || !peer) throw new Error('The call is not up yet, so there is nowhere to play the recording.');
    endGo.current = 'dropped';
    try {
      // A session line Talkr dialed: it plays the recording to the machine
      // itself and frees this line now, instead of this line carrying the
      // recording to its end. Anything else (a hand-dialed call, Talkr out of
      // reach) plays it from here as before.
      const dropped = id ? await talkr.vmDrop(id, url).catch(() => null) : null;
      if (dropped) {
        // Other lines of the batch are still ringing and Talkr kept this leg up for them: wait on it, do not hang it up.
        if (dropped.parked) { repark(id!); return; }
        window.setTimeout(() => { if (callRef.current === leg && !parkedRef.current) leg.disconnect(); }, 3_000);
        return;
      }
      await playUrlOnPeer(peer, url);
      callRef.current?.disconnect();
    } catch (err) {
      endGo.current = null;
      throw err;
    }
  }, [repark]);

  const hangupOnMachine = useCallback(() => {
    const leg = callRef.current;
    if (!leg) return;
    endGo.current = 'machine';
    leg.disconnect();
  }, []);

  return useMemo<Softphone>(
    () => ({
      deviceState: enabled ? deviceState : 'off',
      deviceError,
      carrier,
      phase,
      call,
      startedAt,
      endedAt,
      muted,
      onHold,
      participants,
      incoming,
      calledBack,
      clearCalledBack,
      controlError,
      ringOut,
      initDevice,
      phoneInOtherTab,
      releaseDevice,
      placeCall,
      connectToCall,
      awaitBridge,
      cancelBridgeWait,
      retarget,
      repark,
      acceptIncoming,
      rejectIncoming,
      hangup,
      toggleMute,
      sendDigits,
      toggleHold,
      addParticipant,
      transfer,
      completeTransfer,
      getStreams,
      finishWrapup,
      getAudio,
      deviceAction: enabled ? deviceAction : null,
      dropVoicemail,
      machine,
      sellerUp: phase === 'in_call' && !sellerPending && !machine,
      hangupOnMachine,
    }),
    [
      enabled, deviceState, deviceError, deviceAction, carrier, phase, call, startedAt, endedAt, muted, onHold, participants, incoming, calledBack, clearCalledBack, controlError, ringOut,
      initDevice, phoneInOtherTab, releaseDevice, placeCall, connectToCall, awaitBridge, cancelBridgeWait, retarget, repark, acceptIncoming, rejectIncoming, hangup, toggleMute, sendDigits, toggleHold, addParticipant,
      transfer, completeTransfer, getStreams, finishWrapup, getAudio, dropVoicemail, machine, sellerPending, hangupOnMachine,
    ],
  );
}
