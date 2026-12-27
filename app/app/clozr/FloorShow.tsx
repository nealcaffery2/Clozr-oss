// Badges, passes, a signed contract, and one spin of the wheel.
// Toasts sit on the bottom left. A badge or a contract also takes the screen.
'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import {
  audienceSees, boardRawFor, boardRetryMs, boardSince, CATCH_UP_AFTER_MS, canSpin, catchUp, dayStats, diffFloor, floorBadgeHits, metricLabel,
  monthlyIsStale, signedFromContracts, signedFromMail, sliceMid, snapFrom, spinWheel, throttleLive, wheelPrizes,
  type FloorBoard, type FloorEvent, type WheelPrize,
} from '@/lib/floor-show';
import { playFloorSound, soundFor, unlockFloorAudio } from '@/lib/floor-audio';
import { everyWhileVisible } from '@/lib/visible-timer';
import { supabase } from '@/lib/supabase';
import { floorEventSilenced } from '@/lib/floor-notify';
import { isSilent, useSilentUntil } from '@/lib/silent-mode';
import { getFloorNotifyPrefs, useFloorNotifyPrefs } from '@/lib/floor-notify-prefs';
import {
  getLeaderboardResets, hasSpun, loadFloorBoard, loadFloorSettings, loadSnap, markNudgeShown, notifyWheelResult, nudgeShownToday,
  onFloorPreview, rememberSpin, saveSnap,
} from '@/lib/floor-store';
import { applyLeaderboardResets } from '@/lib/leaderboard';
import { openSettings } from '@/lib/settings-sections';
import type { ReportRaw } from '@/lib/reporting';
import { Trophy, X } from '@/lib/icons';
import { createPortal } from 'react-dom';

type Show = FloorEvent & { big: boolean; preview?: boolean; quiet?: boolean };

/** How long a toast (and the monthly-prize reminder) stays up. Gone after 5 s, or Clear all. */
const NUDGE_MS = 5000;
const TOAST_MS = 5000;

const COLORS = ['#12946a', 'var(--ink-deep, #1c1d1f)', '#c4a35a', '#0e7a57', 'var(--ink-3, #3f3f46)', '#b45309', '#166534', '#44403c', '#0f766e', '#854d0e'];

function useConfetti(on: boolean) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!on) return;
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    let live = true;
    const resize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    resize();
    window.addEventListener('resize', resize);
    const bits = Array.from({ length: 140 }, () => ({
      x: Math.random() * canvas.width,
      y: -20 - Math.random() * canvas.height * 0.4,
      r: 4 + Math.random() * 6,
      v: 2.2 + Math.random() * 3.4,
      drift: -1.2 + Math.random() * 2.4,
      spin: Math.random() * 6,
      color: COLORS[Math.floor(Math.random() * COLORS.length)],
    }));
    const tick = () => {
      if (!live) return;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const b of bits) {
        b.y += b.v;
        b.x += b.drift;
        b.spin += 0.08;
        ctx.save();
        ctx.translate(b.x, b.y);
        ctx.rotate(b.spin);
        ctx.fillStyle = b.color;
        ctx.fillRect(-b.r, -b.r / 2, b.r * 2, b.r);
        ctx.restore();
        if (b.y > canvas.height + 20) b.y = -20;
      }
      requestAnimationFrame(tick);
    };
    tick();
    return () => { live = false; window.removeEventListener('resize', resize); };
  }, [on]);
  return ref;
}

function Wheel({ prizes, rotation }: { prizes: WheelPrize[]; rotation: number }) {
  const total = prizes.reduce((s, p) => s + p.weight, 0);
  let at = 0;
  const stops: string[] = [];
  prizes.forEach((p, i) => {
    const deg = (p.weight / total) * 360;
    const color = p.jackpot ? '#c4a35a' : COLORS[i % COLORS.length];
    stops.push(`${color} ${at}deg ${at + deg}deg`);
    at += deg;
  });
  return (
    <div style={{ position: 'relative', width: 'min(320px, 78vw)', height: 'min(320px, 78vw)', margin: '0 auto' }}>
      <div style={{ position: 'absolute', left: '50%', top: '-6px', transform: 'translateX(-50%)', zIndex: 2, width: 0, height: 0, borderLeft: '10px solid transparent', borderRight: '10px solid transparent', borderTop: '18px solid var(--ink-deep, #1c1d1f)' }} />
      <div style={{
        width: '100%', height: '100%', borderRadius: '50%',
        background: `conic-gradient(${stops.join(',')})`,
        transform: `rotate(${rotation}deg)`,
        boxShadow: 'inset 0 0 0 8px var(--warm-card, #fdfcfa), 0 16px 40px rgba(28,29,31,.2)',
      }} />
      <div style={{ position: 'absolute', inset: '38%', borderRadius: '50%', background: 'var(--ink-deep, #1c1d1f)', color: 'var(--surface, #fff)', display: 'grid', placeItems: 'center', fontSize: '12px', fontWeight: 800, letterSpacing: '.08em' }}>SPIN</div>
    </div>
  );
}

/** How often the open, visible tab re-reads the board (floor_board, migration 295). */
const FLOOR_REFRESH_MS = 5 * 60_000;
/** How long after the screen opens the board makes its first read, so the first load stays the light one. */
const FLOOR_HOLD_AFTER_MS = 60_000;
/** Sellers and mail are read as what changed since the last read, with this much overlap (and this far back on the first). */
const FLOOR_OVERLAP_MS = 5 * 60_000;

type Mail = ClozrView['floorMail'][number];

export function FloorShow({ V }: { V: ClozrView }) {
  const notify = useFloorNotifyPrefs();
  const silent = useSilentUntil() > 0;
  const [queue, setQueue] = useState<Show[]>([]);
  const [current, setCurrent] = useState<Show | null>(null);
  const [toasts, setToasts] = useState<Show[]>([]);
  // The shell's bottom-right card stack (SmsBanners CornerStack). Toasts only arrive after mount, so it is on the page by then.
  const corner = toasts.length && typeof document !== 'undefined' ? document.getElementById('clozr-corner-stack') : null;
  const [wheelFor, setWheelFor] = useState<(Extract<FloorEvent, { kind: 'contract' }> & { preview?: boolean }) | null>(null);
  const [prizeAt, setPrizeAt] = useState<string | null>(null);
  // The workspace whose floor settings (and leaderboard resets) have loaded.
  const [settingsFor, setSettingsFor] = useState<number | null | undefined>(undefined);
  const settingsReady = settingsFor === V.floorWorkspaceId;
  const [monthly, setMonthly] = useState('AirPods');
  const [spinning, setSpinning] = useState(false);
  const [rotation, setRotation] = useState(0);
  const [landed, setLanded] = useState<WheelPrize | null>(null);
  const spinFrame = useRef(0);
  const [wheelNote, setWheelNote] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  // The first diff after the screen opens is a catch-up (see catchUp in lib/floor-show).
  const caughtUp = useRef(false);
  // When the board was last diffed: a long gap makes the next look a catch-up again.
  const lastDiff = useRef(0);
  const confettiOn = current?.kind === 'contract';
  const canvasRef = useConfetti(confettiOn);
  // The board's own read, for the workspace it was read for.
  const [board, setBoard] = useState<{ ws: number; data: FloorBoard; mail: Mail[] } | null>(null);

  // The workspace load with the board's read over it (boardRawFor): null until this workspace's
  // read lands, and while the shell's sellers stand in for a full load that is still coming or failed.
  const raw = useMemo(
    () => boardRawFor(V.floorRaw, { ok: V.crmOk, partial: V.crmPartial }, board, V.floorWorkspaceId),
    [V.floorRaw, V.crmOk, V.crmPartial, V.floorWorkspaceId, board],
  );
  const mail = useMemo(() => {
    if (!board?.mail.length || board.ws !== V.floorWorkspaceId) return V.floorMail;
    const have = new Set(V.floorMail.map((m) => m.id));
    return [...V.floorMail, ...board.mail.filter((m) => !have.has(m.id))];
  }, [V.floorMail, V.floorWorkspaceId, board]);

  const feedKey = useMemo(() => {
    if (!raw) return '';
    const filtered = applyLeaderboardResets(raw, getLeaderboardResets());
    const stats = dayStats(filtered);
    const hits = floorBadgeHits(filtered);
    const contracts = collectContracts(filtered, mail);
    return JSON.stringify({ stats, hits: hits.map((h) => `${h.personId}:${h.badge.id}@${h.window}`), contracts: contracts.map((c) => c.id), rev: V.floorResetRev });
  }, [raw, mail, V.floorResetRev]);

  // Unlock on the first click or key, never at mount: building an AudioContext
  // before a gesture logs "AudioContext was not allowed to start" on every load.
  useEffect(() => {
    const arm = () => unlockFloorAudio();
    window.addEventListener('pointerdown', arm, { once: true });
    window.addEventListener('keydown', arm, { once: true });
    return () => {
      window.removeEventListener('pointerdown', arm);
      window.removeEventListener('keydown', arm);
    };
  }, []);

  useEffect(() => {
    let live = true;
    const ws = V.floorWorkspaceId;
    void loadFloorSettings(ws).then((s) => {
      if (!live) return;
      setMonthly(s.monthlyPrize);
      setPrizeAt(s.updatedAt);
      setSettingsFor(ws);
    }).catch(() => undefined); // unread resets keep the floor quiet rather than announce imported history
    return () => { live = false; };
  }, [V.floorWorkspaceId]);

  useEffect(() => onFloorPreview((event) => push(event, true)), []);

  // The board diffs offers, deal money, calls, contracts and new leads. It reads
  // them itself (floor_board, migration 295) a minute after the screen opens,
  // then every five minutes while the tab is showing, instead of holding the
  // reporting reads (offer gaps, the long call history) and re-reading the whole
  // workspace. Sellers and mail come as what changed since the last read. A
  // workspace switch drops the board, its sellers and its cursor, so nothing
  // diffs until the new workspace's own read lands.
  useEffect(() => {
    const ws = V.floorWorkspaceId;
    if (!ws) return;
    let live = true;
    let busy = false;
    // When the next read is due. Only a good read waits the full five minutes; a
    // failed one tries again sooner (boardRetryMs), since nothing diffs without it.
    let due = Date.now() + FLOOR_HOLD_AFTER_MS;
    let failures = 0;
    let changed = new Date(Date.now() - FLOOR_OVERLAP_MS).toISOString();
    const sellers = new Map<number, FloorBoard['sellers'][number]>();
    const letters = new Map<string, Mail>();
    const fail = () => { failures += 1; due = Date.now() + boardRetryMs(failures, FLOOR_REFRESH_MS); };
    const read = () => {
      if (busy || document.visibilityState !== 'visible' || Date.now() < due) return;
      busy = true;
      const at = Date.now();
      void loadFloorBoard(ws, new Date(boardSince()).toISOString(), changed).then((r) => {
        if (!live) return;
        if (!r) { fail(); return; }
        failures = 0;
        due = at + FLOOR_REFRESH_MS;
        changed = new Date(Date.parse(r.at) - FLOOR_OVERLAP_MS).toISOString();
        for (const s of r.sellers) sellers.set(s.id, s);
        for (const m of r.mail) letters.set('ct' + m.id, { id: 'ct' + m.id, subject: m.subject, body: m.body, who: '', ownerId: m.owner_id, ownerName: '' });
        setBoard({ ws, data: { ...r, sellers: [...sellers.values()] }, mail: [...letters.values()] });
      }).catch(fail).finally(() => { busy = false; });
    };
    const stop = everyWhileVisible(read, 30_000);
    // A deal fully executed (docs.ts notifyTeamExecuted writes everyone a bell row):
    // read now so the contract show and spin land live, not up to five minutes late.
    const db = supabase;
    const ch = db?.channel(`floor-executed:${ws}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `workspace_id=eq.${ws}` }, (m) => {
        const row = m.new as { category?: string; title?: string };
        if (row.category !== 'Contracts' || !String(row.title ?? '').startsWith('Fully executed')) return;
        due = 0;
        read();
      })
      .subscribe();
    return () => { live = false; stop(); if (db && ch) void db.removeChannel(ch); setBoard(null); };
  }, [V.floorWorkspaceId]);

  // A switch flipped off, or silent mode on, while a popup is up: drop it, including one already on screen.
  // Deferred so the preference update is not a setState inside the effect body.
  useEffect(() => {
    const keep = (e: Show) => e.preview || (!silent && !floorEventSilenced(e.kind, notify));
    const id = window.setTimeout(() => {
      setQueue((q) => (q.every(keep) ? q : q.filter(keep)));
      setToasts((t) => (t.every(keep) ? t : t.filter(keep)));
      setCurrent((c) => (c && !keep(c) ? null : c));
    }, 0);
    return () => window.clearTimeout(id);
  }, [notify, silent]);

  useEffect(() => {
    // Not before the workspace's leaderboard resets are in. Until then a rep
    // zeroed after an import still has the imported deals, so every login
    // announced their old badges again and the reset took them away a second later.
    // Not on the workspace load alone either (raw stays null until the board's own read lands):
    // it has no offers, no deal money and only the newest calls, so the catch-up was spent on it
    // (with a false "Warm Milk" from the empty offers) and every badge the full read then revealed
    // popped up one by one with a sound. A failed read leaves the last good one standing.
    if (!raw || !settingsReady) return;
    const filtered = applyLeaderboardResets(raw, getLeaderboardResets());
    const stats = dayStats(filtered);
    const hits = floorBadgeHits(filtered);
    const contracts = collectContracts(filtered, mail);
    const prev = loadSnap(V.floorWorkspaceId);
    const events = diffFloor(prev, stats, hits, contracts).filter((e) => audienceSees(e, V.floorMe, V.floorAdmin));
    saveSnap(V.floorWorkspaceId, snapFrom(stats, hits, contracts, prev));
    const now = Date.now();
    const first = !caughtUp.current || now - lastDiff.current > CATCH_UP_AFTER_MS;
    caughtUp.current = true;
    lastDiff.current = now;
    if (first) for (const e of catchUp(events, now)) push(e, false, true);
    else {
      const { loud, quiet } = throttleLive(events, now);
      for (const e of loud) push(e, false);
      for (const e of quiet) push(e, false, true);
    }
    // feedKey is the snapshot of the board; the function closes over the latest view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedKey, settingsReady]);

  useEffect(() => {
    if (!settingsReady || !V.floorAdmin || !monthlyIsStale(prizeAt) || nudgeShownToday()) return;
    markNudgeShown();
    const id = 'nudge:' + new Date().toISOString().slice(0, 10);
    push({ id, kind: 'nudge', text: 'The monthly wheel prize is due for a refresh. Pick this month’s prize under Settings, You, Notifications.' }, false);
    // A reminder, not news: it goes after a few seconds instead of sitting on
    // the composer and the More sheet until someone closes it.
    // No cleanup on purpose: a re-run returns early (nudgeShownToday), so
    // clearing the timer here would leave the toast up for good.
    window.setTimeout(() => setToasts((all) => all.filter((x) => x.id !== id)), NUDGE_MS);
  }, [settingsReady, prizeAt, V.floorAdmin]);

  useEffect(() => {
    if (current || !queue.length) return;
    const [next, ...rest] = queue;
    let cancel = false;
    queueMicrotask(() => {
      if (cancel) return;
      setQueue(rest);
      setCurrent(next);
      playFor(next);
    });
    return () => { cancel = true; };
  }, [current, queue]);

  useEffect(() => {
    if (!current) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [current]);

  /** quiet: a toast only, no takeover and no sound (what happened while the screen was closed). */
  function push(event: FloorEvent, preview: boolean, quiet = false) {
    if (!preview && floorEventSilenced(event.kind, getFloorNotifyPrefs())) return;
    // Silent mode (lib/silent-mode): no takeover and no card. The leaderboard still has it.
    if (!preview && isSilent()) return;
    if (!preview && seen.current.has(event.id)) return;
    if (!preview) seen.current.add(event.id);
    const big = !quiet && (event.kind === 'badge' || event.kind === 'contract');
    const show: Show = { ...event, big, preview, quiet };
    if (big) setQueue((q) => [...q, show]);
    setToasts((t) => [...t.filter((x) => x.id !== event.id), show].slice(-4));
    window.setTimeout(() => setToasts((t) => t.filter((x) => x !== show)), TOAST_MS);
  }

  function playFor(show: Show) {
    if (!show.preview && floorEventSilenced(show.kind, getFloorNotifyPrefs())) return;
    if (show.kind === 'badge') playFloorSound(show.tier === 'shame' ? soundFor('badge-shame') : soundFor('badge-good'));
    else if (show.kind === 'contract') playFloorSound(soundFor('contract'));
    else if (show.kind === 'pass') playFloorSound(soundFor('pass'));
  }

  function dismiss() {
    setCurrent(null);
  }

  function openBoard(id?: string) {
    if (id) setToasts((t) => t.filter((x) => x.id !== id));
    setCurrent(null);
    V.goLeaderboard();
  }

  /** The prize reminder says "under Settings, You, Notifications", so that is where it goes. */
  function openPrize(id: string) {
    setToasts((t) => t.filter((x) => x.id !== id));
    openSettings('you/notifications');
  }

  function openWheel(event: Extract<FloorEvent, { kind: 'contract' }>, preview?: boolean) {
    window.cancelAnimationFrame(spinFrame.current);
    setLanded(null);
    setWheelNote(null);
    setSpinning(false);
    setRotation(0);
    setWheelFor({ ...event, preview });
    setCurrent(null);
  }

  async function spin() {
    if (!wheelFor || spinning || landed) return;
    if (!wheelFor.preview && hasSpun(wheelFor.contractId)) {
      setWheelNote('This contract already had its spin.');
      return;
    }
    unlockFloorAudio();
    const slices = wheelPrizes(monthly);
    const { index, prize } = spinWheel(slices);
    const mid = sliceMid(slices, index);
    const from = rotation;
    const to = from + 5 * 360 + (360 - mid);
    const started = performance.now();
    const dur = 4200;
    const who = wheelFor;
    setSpinning(true);
    const step = (now: number) => {
      const t = Math.min(1, (now - started) / dur);
      const eased = 1 - Math.pow(1 - t, 3);
      setRotation(from + (to - from) * eased);
      if (t < 1) {
        spinFrame.current = window.requestAnimationFrame(step);
        return;
      }
      setSpinning(false);
      setLanded(prize);
      playFloorSound(prize.jackpot ? 'airhorn' : 'chime');
      if (!who.preview) {
        rememberSpin(who.contractId);
        void notifyWheelResult(V.floorWorkspaceId, V.floorAdminIds, `${who.ownerName} spun the wheel`, `${prize.label}${prize.jackpot ? ' — monthly prize' : ''}`).then((r) => {
          setWheelNote(r.ok ? 'Admins have it in the bell.' : (r.message ?? 'Saved on this screen.'));
        });
      } else {
        setWheelNote('Test spin — nothing was recorded.');
      }
    };
    spinFrame.current = window.requestAnimationFrame(step);
  }

  const prizes = wheelPrizes(monthly);

  return (
    <>
      <style>{`
        @keyframes floorIn { from { transform: translateY(12px) scale(.98); opacity: 0 } to { transform: none; opacity: 1 } }
        @keyframes floorToast { from { transform: translateX(-16px); opacity: 0 } to { transform: none; opacity: 1 } }
      `}</style>
      {confettiOn ? <canvas ref={canvasRef} style={{ position: 'fixed', inset: 0, zIndex: 'calc(var(--z-confirm) - 2)', pointerEvents: 'none' }} /> : null}
      {current?.big ? (
        <div role="dialog" aria-label={current.kind === 'badge' ? current.badgeName : 'Contract signed'} onClick={dismiss} style={{ position: 'fixed', inset: 0, zIndex: 'calc(var(--z-confirm) - 1)', background: 'rgba(28,29,31,.55)', display: 'grid', placeItems: 'center', padding: '24px' }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 'min(440px, 100%)', background: 'var(--warm-card, #fdfcfa)', borderRadius: '22px', padding: '28px 24px 20px', textAlign: 'center', boxShadow: '0 30px 80px rgba(28,29,31,.35)', animation: 'floorIn .35s ease' }}>
            {current.kind === 'badge' ? (
              <>
                <div style={{ fontSize: '11px', fontWeight: 800, color: current.tier === 'shame' ? 'var(--tx-red, #b91c1c)' : 'var(--tx-green-2, #0e7a57)' }}>{current.tier === 'shame' ? 'Hall of shame' : 'Badge unlocked'}</div>
                <img src={current.image} alt="" style={{ width: '148px', height: '148px', objectFit: 'cover', borderRadius: '50%', margin: '14px auto', display: 'block', border: `4px solid ${current.tier === 'shame' ? 'var(--tint-red-2, #fecaca)' : '#c4a35a'}`, background: 'var(--warm-track, #eceae3)' }} />
                <div style={{ fontSize: '26px', fontWeight: 800, letterSpacing: '-0.03em' }}>{current.badgeName}</div>
                <div style={{ marginTop: '6px', fontSize: '15px', color: 'var(--ink-3, #3f3f46)' }}>{current.person}</div>
                <div style={{ marginTop: '4px', fontSize: '13px', color: 'var(--meta, #71717a)' }}>{current.hint}</div>
              </>
            ) : current.kind === 'contract' ? (
              <>
                <div style={{ fontSize: '11px', fontWeight: 800, color: 'var(--tx-green-2, #0e7a57)' }}>{current.source === 'email' ? 'Inbox · signed' : 'Signed with Signr'}</div>
                <div style={{ fontSize: '42px', lineHeight: 1, margin: '10px 0' }}>🔔</div>
                <div style={{ fontSize: '26px', fontWeight: 800, letterSpacing: '-0.03em' }}>Contract signed</div>
                <div style={{ marginTop: '6px', fontSize: '15px', fontWeight: 600, textWrap: 'balance', overflowWrap: 'anywhere' }}>{current.title}</div>
                <div style={{ marginTop: '4px', fontSize: '13px', color: 'var(--meta, #71717a)' }}>{current.sentBy ? `Sent by ${current.sentBy}` : current.ownerName}</div>
                {canSpin(current, V.floorMe, V.floorAdmin) && !hasSpun(current.contractId) ? (
                  <button type="button" onClick={() => openWheel(current, current.preview)} style={primary}>Spin the wheel</button>
                ) : (
                  <div style={{ marginTop: '10px', fontSize: '12.5px', color: 'var(--meta, #71717a)' }}>{current.ownerName} gets one spin.</div>
                )}
              </>
            ) : null}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '16px' }}>
              <button type="button" onClick={() => openBoard()} style={primary}>Leaderboard</button>
              <button type="button" onClick={dismiss} style={ghost}>Close</button>
            </div>
          </div>
        </div>
      ) : null}
      {/* Floor show cards stack in the shell's bottom-right corner with the texts and deal news (SmsBanners CornerStack), same card. */}
      {corner && toasts.length ? createPortal((
        <>
        {toasts.map((t) => (
          <div key={t.id} className="sms-banner" style={{ position: 'relative', pointerEvents: 'auto' }}>
          <button type="button" aria-label="Dismiss" onClick={() => setToasts((all) => all.filter((x) => x.id !== t.id))} style={{ position: 'absolute', top: 2, right: 2, zIndex: 1, width: 32, height: 32, display: 'grid', placeItems: 'center', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--meta, #71717a)', cursor: 'pointer' }}>
            <X aria-hidden size={14} />
          </button>
          <button type="button" onClick={() => (t.kind === 'nudge' ? openPrize(t.id) : openBoard(t.id))} style={{ width: '100%', display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr)', gap: '10px', alignItems: 'start', textAlign: 'left', border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', borderRadius: 'var(--r-card, 12px)', padding: '10px 36px 10px 10px', boxShadow: 'var(--shadow-md)', cursor: 'pointer', color: 'var(--ink, #18181b)', font: 'inherit' }}>
            <span aria-hidden style={{ width: 28, height: 28, borderRadius: 8, display: 'grid', placeItems: 'center', background: t.kind === 'badge' && t.tier === 'shame' ? 'var(--tx-red, #b91c1c)' : 'var(--c-gold, #c4a35a)', color: '#fff' }}>
              <Trophy size={15} />
            </span>
            <span style={{ minWidth: 0, display: 'block' }}>
            <span style={{ display: 'block', fontSize: '11px', fontWeight: 650, color: 'var(--meta, #71717a)', lineHeight: 1.3, marginBottom: '1px' }}>{toastKicker(t)}</span>
            <span style={{ display: 'block', fontSize: '13.5px', fontWeight: 650, lineHeight: 1.3 }}>{toastText(t)}</span>
            {t.kind === 'contract' && (t.preview || canSpin(t, V.floorMe, V.floorAdmin)) && (t.preview || !hasSpun(t.contractId)) ? (
              <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); if (t.kind === 'contract') openWheel(t, t.preview); }} style={{ display: 'inline-block', marginTop: '6px', fontSize: '12px', fontWeight: 700, color: 'var(--tx-green-2, #0e7a57)' }}>Spin the wheel</span>
            ) : null}
            {t.kind === 'digest' ? (() => {
              // Contracts folded into a catch-up keep their spins: one at a time, next unspun first.
              const left = (t.contracts ?? []).filter((c) => canSpin(c, V.floorMe, V.floorAdmin) && !hasSpun(c.contractId));
              return left.length ? (
                <span role="button" tabIndex={0} onClick={(e) => { e.stopPropagation(); openWheel(left[0]); }} style={{ display: 'inline-block', marginTop: '6px', fontSize: '12px', fontWeight: 700, color: 'var(--tx-green-2, #0e7a57)' }}>
                  Spin the wheel for {left[0].title}{left.length > 1 ? ` (${left.length} to spin)` : ''}
                </span>
              ) : null;
            })() : null}
            </span>
          </button>
          </div>
        ))}
        </>
      ), corner) : null}
      {wheelFor ? (
        <div role="dialog" aria-label="Spin the wheel" style={{ position: 'fixed', inset: 0, zIndex: 'calc(var(--z-confirm) + 10)', background: 'rgba(28,29,31,.62)', display: 'grid', placeItems: 'center', padding: '20px' }}>
          <div style={{ width: 'min(460px, 100%)', background: 'var(--warm-page, #f4f2ec)', borderRadius: '22px', padding: '22px 18px 18px', textAlign: 'center' }}>
            <div style={{ fontSize: '12px', fontWeight: 800, color: 'var(--tx-green-2, #0e7a57)' }}>One spin</div>
            <div style={{ fontSize: '22px', fontWeight: 800, margin: '4px 0 14px' }}>{wheelFor.ownerName}</div>
            <Wheel prizes={prizes} rotation={rotation} />
            <div style={{ marginTop: '14px', minHeight: '44px', fontSize: landed ? '20px' : '15px', fontWeight: 800 }}>{landed ? `You won ${landed.label}` : 'Equal chances. The gold slice is this month’s prize.'}</div>
            {wheelNote ? <div style={{ fontSize: '12.5px', color: 'var(--meta, #71717a)' }}>{wheelNote}</div> : null}
            <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', marginTop: '12px' }}>
              <button type="button" disabled={spinning || !!landed} onClick={() => void spin()} style={{ ...primary, opacity: spinning || landed ? 0.55 : 1 }}>{landed ? 'Spun' : spinning ? 'Spinning…' : 'Spin'}</button>
              <button type="button" onClick={() => setWheelFor(null)} style={ghost}>Close</button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function collectContracts(raw: ReportRaw, mail: ClozrView['floorMail']) {
  const deals = raw.deals;
  const members = raw.members;
  const nameOf = (id: string | null) => members.find((m) => m.id === id)?.name ?? 'the team';
  const fromEsign = signedFromContracts(raw.contracts ?? [], (dealId) => {
    const d = deals.find((x) => x.id === dealId);
    const seller = raw.sellers.find((s) => s.id === d?.seller_id);
    return { id: d?.owner_id ?? null, name: nameOf(d?.owner_id ?? null), label: seller?.address || seller?.name || 'Purchase contract' };
  }, (id) => members.find((m) => m.id === id)?.name);
  const fromMail = signedFromMail(mail.map((m) => ({ ...m, ownerName: m.ownerName || nameOf(m.ownerId) })));
  const dealIds = new Set(fromEsign.map((c) => c.id));
  return [...fromEsign, ...fromMail.filter((m) => !dealIds.has(m.id))];
}

function toastKicker(t: Show): string {
  if (t.kind === 'badge') return t.tier === 'shame' ? 'Shame badge' : 'Badge';
  if (t.kind === 'pass') return `Passed on ${metricLabel(t.metric)}`;
  if (t.kind === 'contract') return 'Contract signed';
  if (t.kind === 'digest') return 'While you were away';
  return 'Floor show';
}

function toastText(t: Show): string {
  if (t.kind === 'badge') return `${t.person} got ${t.badgeName}`;
  if (t.kind === 'pass') return `${t.passer} passed ${t.passed} · ${t.value} ${metricLabel(t.metric)}`;
  if (t.kind === 'contract') return `${t.sentBy ?? t.ownerName} · ${t.title}`;
  return t.text;
}

const primary: React.CSSProperties = { marginTop: '8px', height: '36px', padding: '0 14px', borderRadius: '10px', border: '1px solid var(--ink-deep, #1c1d1f)', background: 'var(--ink-deep, #1c1d1f)', color: 'var(--surface, #fff)', fontWeight: 700, cursor: 'pointer' };
const ghost: React.CSSProperties = { marginTop: '8px', height: '36px', padding: '0 14px', borderRadius: '10px', border: '1px solid var(--warm-line-2, #ddd9ce)', background: 'var(--surface, #fff)', fontWeight: 650, cursor: 'pointer' };
