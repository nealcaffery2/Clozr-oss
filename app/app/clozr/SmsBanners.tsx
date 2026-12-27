'use client';

// Everything that pops up, as one kind of card in one corner: a text that just
// came in, a missed call or voicemail (useCallCards), deal news (a seller moving, an offer, a contract, a mention) and a
// deal sheet that needs filling in. Each slides in, stays a few seconds and
// slides out; pressing it opens the thread or record. Closing one or letting it
// leave keeps it in the bell. The clock stops while the pointer or the keyboard
// is on the stack, and a card lingers a moment after. Rules in lib/sms-banner.

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ClozrView } from './view';
import { Briefcase, FileText, MessageSquare, PhoneMissed, Voicemail, X } from '@/lib/icons';
import { useCallCards } from './useCallCards';
import { NewVersionCard } from './NewVersionCard';
import { BANNER_MAX, STAY_MS, nextExpiry, reminderDay, sheetsToPop, showing, type Stay } from '@/lib/sms-banner';
import { useSilentUntil } from '@/lib/silent-mode';

type Card = { id: string; who: string; preview: string; kicker?: string; arrivedAt: number; open: () => void; kind: 'sms' | 'deal' | 'sheet' | 'call' | 'voicemail' };

const LEAVE_MS = 200;
const TILE: Record<Card['kind'], { bg: string; Icon: typeof MessageSquare }> = {
  sms: { bg: 'var(--sms-out, #0B6FE6)', Icon: MessageSquare },
  deal: { bg: 'var(--tx-mint, #0a8560)', Icon: Briefcase },
  sheet: { bg: 'var(--tx-orange, #c2410c)', Icon: FileText },
  call: { bg: 'var(--tx-red, #b91c1c)', Icon: PhoneMissed },
  voicemail: { bg: 'var(--tx-violet, #6d28d9)', Icon: Voicemail },
};
/** The day (lib/sms-banner reminderDay) whose deal sheet reminders this browser has already popped. */
const SHEET_POP_KEY = 'clozr.sheetPopDay';
const SHEET_KICKER: Record<string, string> = { Acquisitions: 'Acquisitions', Dispositions: 'Dispositions', Coordination: 'Transaction coordination' };

export function SmsBanners({ V }: { V: ClozrView }) {
  // A deal sheet reminder has no arrival time of its own: it pops once a day, the first time this
  // browser sees that day's reminders with the tab in view and silent mode off. A reload, a second
  // tab or a reminder that moves up the list later the same day stays in the bell (it used to pop
  // on every reload).
  const sheets = V.sectionGapPops;
  const callCards = useCallCards(V);
  const silent = useSilentUntil() > 0;
  const [seen, setSeen] = useState<Record<string, number>>({});
  const popped = useRef<string | null>(null);
  const [inView, setInView] = useState(true);
  useEffect(() => {
    const sync = () => setInView(!document.hidden);
    sync();
    document.addEventListener('visibilitychange', sync);
    return () => document.removeEventListener('visibilitychange', sync);
  }, []);
  useEffect(() => {
    if (silent || !inView || !sheets?.length || !sheetsToPop(sheets, popped.current).length) return;
    const t = setTimeout(() => {
      try { popped.current = window.localStorage.getItem(SHEET_POP_KEY) ?? popped.current; } catch { /* storage blocked: once per tab */ }
      const fresh = sheetsToPop(sheets, popped.current);
      if (!fresh.length) return;
      popped.current = reminderDay(fresh[0].id);
      try { window.localStorage.setItem(SHEET_POP_KEY, popped.current); } catch { /* storage blocked */ }
      const at = Date.now();
      setSeen((s) => ({ ...s, ...Object.fromEntries(fresh.map((p) => [p.id, at])) }));
    }, 0);
    return () => clearTimeout(t);
  }, [sheets, silent, inView]);
  const list = useMemo<Card[]>(() => {
    const sheetCards = (sheets ?? []).filter((p) => p.id in seen).map((p): Card => (
      { id: p.id, kind: 'sheet', kicker: `${SHEET_KICKER[p.cat] ?? p.cat} · deal sheet`, who: p.text, preview: '', arrivedAt: seen[p.id], open: p.open }));
    return [
      ...(V.smsBanners ?? []).map((b): Card => ({ ...b, kind: 'sms' })),
      ...(V.dealCards ?? []).map((b): Card => ({ ...b, kind: 'deal' })),
      ...sheetCards,
      ...callCards,
    ].sort((a, b) => b.arrivedAt - a.arrivedAt);
  }, [V.smsBanners, V.dealCards, sheets, seen, callCards]);

  const [clock, setClock] = useState(() => Date.now());
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  // While the pointer or the keyboard is on the stack, time stands still at the moment the hold began.
  const [heldAt, setHeldAt] = useState<number | null>(null);
  const [stay, setStay] = useState<Stay>(null);
  // The clock only ticks when a card is due to leave, so one that lands later is newer than it: read time from whichever is later.
  const now = heldAt ?? Math.max(clock, list[0]?.arrivedAt ?? 0);
  const shown = useMemo(() => showing(list, now, hidden, stay), [list, now, hidden, stay]);

  // Cards that just left stay drawn for LEAVE_MS with the exit animation.
  const [leaving, setLeaving] = useState<Card[]>([]);
  const prev = useRef<Card[]>([]);
  useEffect(() => {
    const ids = new Set(shown.map((c) => c.id));
    const gone = prev.current.filter((c) => !ids.has(c.id));
    prev.current = shown;
    if (!gone.length) return;
    // Not cancelled on the next render: a list redrawn inside the 200ms used to
    // clear the drop, and the card stayed on screen, unclickable, for good.
    setTimeout(() => setLeaving((l) => [...l, ...gone]), 0);
    setTimeout(() => setLeaving((l) => l.filter((c) => !gone.includes(c))), LEAVE_MS);
  }, [shown]);

  // One timer, set for the next card due to leave.
  useEffect(() => {
    if (heldAt != null) return;
    const ms = nextExpiry(shown, now, stay);
    if (ms == null) return;
    const t = setTimeout(() => setClock(Date.now()), ms + 20);
    return () => clearTimeout(t);
  }, [shown, now, heldAt, stay]);

  const drawn = [...shown, ...leaving.filter((c) => !shown.some((s) => s.id === c.id))].slice(0, BANNER_MAX + 2);
  if (!drawn.length) return null;
  const hold = () => setHeldAt((h) => h ?? Date.now());
  const release = () => {
    if (heldAt == null) return;
    const t = Date.now();
    setStay({ ids: new Set(shown.map((b) => b.id)), until: t + STAY_MS });
    setHeldAt(null);
    setClock(t);
  };
  const close = (id: string) => setHidden((h) => new Set(h).add(id));
  return (
    <div role="region" aria-label="Notifications" aria-live="polite" onPointerEnter={hold} onPointerLeave={release} onFocus={hold} onBlur={release}
      style={{ display: 'flex', flexDirection: 'column', gap: '8px', pointerEvents: 'auto' }}>
      {drawn.map((b) => {
        const out = !shown.includes(b);
        const { bg, Icon } = TILE[b.kind];
        return (
          <div key={b.id} className={out ? 'sms-banner is-leaving' : 'sms-banner'} aria-hidden={out || undefined} style={{ position: 'relative' }}>
            <button type="button" aria-label="Close" title="Close (stays in the bell)" onClick={() => close(b.id)} tabIndex={out ? -1 : undefined}
              style={{ position: 'absolute', top: 2, right: 2, zIndex: 1, width: 32, height: 32, display: 'grid', placeItems: 'center', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--meta, #71717a)', cursor: 'pointer' }}>
              <X aria-hidden size={14} />
            </button>
            <button type="button" tabIndex={out ? -1 : undefined} onClick={() => { close(b.id); b.open(); }} aria-label={`Open: ${b.kicker ? b.kicker + ', ' : ''}${b.who}${b.preview ? ': ' + b.preview : ''}`}
              style={{ width: '100%', display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr)', gap: '10px', alignItems: 'start', textAlign: 'left', border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', borderRadius: 'var(--r-card, 12px)', padding: '10px 36px 10px 10px', boxShadow: 'var(--shadow-md)', cursor: 'pointer', color: 'var(--ink, #18181b)', font: 'inherit' }}>
              <span aria-hidden style={{ width: 28, height: 28, borderRadius: 8, display: 'grid', placeItems: 'center', background: bg, color: '#fff' }}>
                <Icon size={15} />
              </span>
              <span style={{ minWidth: 0, display: 'block' }}>
                {b.kicker ? <span style={{ display: 'block', fontSize: '11px', fontWeight: 650, color: 'var(--meta, #71717a)', lineHeight: 1.3, marginBottom: '1px' }}>{b.kicker}</span> : null}
                <span title={b.who} style={{ display: '-webkit-box', WebkitLineClamp: b.preview ? 1 : 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', overflowWrap: 'anywhere', fontSize: '13.5px', fontWeight: 650, lineHeight: 1.3 }}>{b.who}</span>
                {b.preview ? <span title={b.preview} style={{ marginTop: '2px', fontSize: '12.5px', fontWeight: 500, lineHeight: 1.4, color: 'var(--ink-3, #3f3f46)', overflowWrap: 'anywhere', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{b.preview}</span> : null}
              </span>
            </button>
          </div>
        );
      })}
    </div>
  );
}

/**
 * The bottom-right corner, where everything that pops up stacks instead of
 * overlapping. On a phone it spans the width, above the tab bar and the slot
 * the toast uses.
 */
export function CornerStack({ V }: { V: ClozrView }) {
  const bars = 'env(safe-area-inset-bottom, 0px) + var(--clozr-callbar, 0px) + var(--clozr-todaybar, 0px)';
  // A card over the Help drawer hid the foot of the guide being read (the new-version card most of all,
  // up in every tab after a deploy), so with Help open the cards stand beside the drawer.
  const right = V.dialerOpen && !V.isDialer ? `calc(${V.dialerWidth} + 96px)` : '80px';
  // Silent mode (lib/silent-mode): the text and call banners keep their clock
  // but stay out of sight, so a stack of old ones does not pop up when it ends.
  const silent = useSilentUntil() > 0;
  return (
    <div id="clozr-corner-stack" style={{
      position: 'fixed', zIndex: 'var(--z-toast)', display: 'flex', flexDirection: 'column', gap: '8px', pointerEvents: 'none',
      ...(V.isMobile
        ? { left: '12px', right: '12px', bottom: `calc(118px + ${bars} + var(--clozr-dock, 0px))` }
        // Beside the stack of floating buttons (HelpDock), and beside the dialer popup or the Help drawer while one is open.
        : { right, bottom: `calc(16px + ${bars})`, width: 'min(340px, calc(100vw - 96px))' }),
    }}>
      <NewVersionCard />
      <div style={{ display: silent ? 'none' : 'contents' }}><SmsBanners V={V} /></div>
    </div>
  );
}
