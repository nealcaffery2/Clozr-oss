// Silent mode: this browser stops ringing, popping up and chiming for a
// while, then turns itself back on.
//
// While it is on, a call that rings here is passed on at once (to the next
// rep or voicemail, the same path as Do not disturb), no incoming-call card
// or corner banner shows, and no alert sound or desktop notification plays.
// Everything still lands in the bell and the inbox, so nothing is lost; it is
// just quiet. Unlike Do not disturb it does not change what teammates see.
//
// Kept per browser, like presence (lib/talkr-presence): it is how this desk
// is working right now. Another tab picking it changes every tab.

'use client';

import { useSyncExternalStore } from 'react';

const KEY = 'clozr.silentUntil';
/** "Until I turn it back on": the last time a Date can hold. */
export const SILENT_FOREVER = 8.64e15;

export const SILENT_CHOICES = [
  { id: '30m', label: '30 minutes' },
  { id: '1h', label: '1 hour' },
  { id: '2h', label: '2 hours' },
  { id: 'morning', label: 'Until 8 AM' },
  { id: 'manual', label: 'Until I turn it back on' },
] as const;
export type SilentChoice = (typeof SILENT_CHOICES)[number]['id'];

/** When a choice ends. "Until 8 AM" is the next 8 AM: today's when it is still early, else tomorrow's. */
export function silentEnd(choice: SilentChoice, now: Date = new Date()): number {
  const t = now.getTime();
  if (choice === '30m') return t + 30 * 60_000;
  if (choice === '1h') return t + 60 * 60_000;
  if (choice === '2h') return t + 120 * 60_000;
  if (choice === 'manual') return SILENT_FOREVER;
  const d = new Date(now);
  d.setHours(8, 0, 0, 0);
  if (d.getTime() <= t) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/** "until 3:30 PM", "until tomorrow 8:00 AM", "until you turn it back on". */
export function silentUntilText(until: number, now: Date = new Date()): string {
  if (until >= SILENT_FOREVER) return 'until you turn it back on';
  const end = new Date(until);
  const time = end.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (end.toDateString() === now.toDateString()) return `until ${time}`;
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  if (end.toDateString() === tomorrow.toDateString()) return `until tomorrow ${time}`;
  return `until ${end.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

const listeners = new Set<() => void>();
let cached: number | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function stored(): number {
  if (cached !== null) return cached;
  let raw: string | null = null;
  try { raw = typeof window === 'undefined' ? null : window.localStorage.getItem(KEY); } catch { /* storage blocked */ }
  const n = Number(raw);
  cached = Number.isFinite(n) && n > 0 ? n : 0;
  return cached;
}

/** When silent mode ends, or 0 when it is off (never set, turned off, or run out). */
export function silentUntil(now = Date.now()): number {
  const u = stored();
  return u > now ? u : 0;
}

export function isSilent(now = Date.now()): boolean {
  return silentUntil(now) > 0;
}

function emit(): void {
  for (const fn of [...listeners]) fn();
}

// Wake the page when it runs out, so the button and the ring come back by
// themselves. isSilent() reads the clock, so a throttled background tab
// still rings on time even if this fires late.
function arm(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const u = silentUntil();
  if (!u || u >= SILENT_FOREVER || typeof window === 'undefined') return;
  timer = setTimeout(() => { timer = null; emit(); }, Math.min(u - Date.now() + 50, 2 ** 31 - 1));
}

/** Turn silent mode on until `until` (ms), or off with null. */
export function setSilentUntil(until: number | null): void {
  cached = until && until > Date.now() ? until : 0;
  try {
    if (cached) window.localStorage.setItem(KEY, String(cached));
    else window.localStorage.removeItem(KEY);
  } catch { /* storage blocked: kept for this tab */ }
  arm();
  emit();
}

function fromOtherTab(e: StorageEvent): void {
  if (e.key !== KEY) return;
  cached = null;
  arm();
  emit();
}

export function onSilent(fn: () => void): () => void {
  if (!listeners.size && typeof window !== 'undefined') {
    window.addEventListener('storage', fromOtherTab);
    arm();
  }
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (!listeners.size && typeof window !== 'undefined') window.removeEventListener('storage', fromOtherTab);
  };
}

/** When silent mode ends (ms), or 0 when it is off. */
export function useSilentUntil(): number {
  return useSyncExternalStore(onSilent, () => silentUntil(), () => 0);
}
