// Which of the org's lines a text goes out from.
//
// One choice for the whole CRM, shown and changeable on every texting box: the
// record composer, the quick text popup, bulk texts and buyer texts. lib/sms
// reads it on every send, so a box that forgets to pass it still honours it.
// Null is "my default line", which Talkr resolves: the thread's line when one
// is open with that number, else the rep's default number (Settings →
// Numbers, the same default Talkr dials from).
//
// The pick lasts the page, not the browser. It used to be kept in
// localStorage, and a line picked once for one text silently became every
// later text's line, credited to that line's owner. A rep now starts each
// session on their own default.
'use client';

import { useSyncExternalStore } from 'react';
import { talkr, talkrToken, type MeDto } from './talkr';
import { isAiLine } from './caller-spin';
import { api } from './talkr-web/api';

const KEY = 'clozr.smsFrom';
export type SmsLine = MeDto['org_numbers'][number];

let current: string | null = null;
// Forget what an earlier build remembered, so nobody keeps sending on it.
try { if (typeof localStorage !== 'undefined') localStorage.removeItem(KEY); } catch { /* private mode */ }
const listeners = new Set<() => void>();

/** The chosen line's Talkr id, or null for the rep's default. */
export function getSmsFrom(): string | null {
  return current;
}

export function setSmsFrom(id: string | null) {
  current = id || null;
  for (const l of listeners) l();
}

export function useSmsFrom(): [string | null, (id: string | null) => void] {
  const v = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => current,
    () => null,
  );
  return [v, setSmsFrom];
}

// ---- the lines ----------------------------------------------------------------

type Lines = { lines: SmsLine[]; defaultId: string | null; error: string | null };
let loaded: Lines | null = null;
let loading: Promise<Lines> | null = null;
const lineListeners = new Set<() => void>();

/** The org's lines, read once per page load from Talkr's /v1/me. */
export function loadSmsLines(force = false): Promise<Lines> {
  if (loaded && !force) return Promise.resolve(loaded);
  if (loading && !force) return loading;
  // Nobody signed in (the /demo sample) has no lines to read: no request, no 401 in the console.
  loading = talkrToken()
    .then((token) => (token ? talkr.me() : null))
    // Never an AI agent's line: a reply there reaches the agent, not the rep.
    .then((me) => ({ lines: (me?.org_numbers ?? []).filter((n) => !isAiLine(n)), defaultId: me?.default_phone_number_id ?? null, error: null }))
    .catch((e: unknown) => ({ lines: [], defaultId: null, error: e instanceof Error ? e.message : 'Could not read your lines from Talkr.' }))
    .then((r) => {
      loaded = r;
      // A remembered line the org no longer has falls back to the default.
      if (current && r.lines.length && !r.lines.some((n) => n.id === current)) setSmsFrom(null);
      for (const l of lineListeners) l();
      return r;
    });
  return loading;
}

export function useSmsLines(): Lines | null {
  return useSyncExternalStore(
    (cb) => { lineListeners.add(cb); void loadSmsLines(); return () => lineListeners.delete(cb); },
    () => loaded,
    () => null,
  );
}

// ---- the line a contact was last texted on ------------------------------------

const threadLines = new Map<string, Promise<string | null>>();

/**
 * The org number (E.164) of the latest thread with `e164`: what Talkr sends
 * from when no line is picked (services/messages.ts reuses the most recent
 * thread with that number). Null when there is no thread yet. Once per number
 * per page load; a failed read is not kept.
 */
export function threadLineFor(e164: string): Promise<string | null> {
  const hit = threadLines.get(e164);
  if (hit) return hit;
  const tail = e164.replace(/\D/g, '').slice(-10);
  const p = api.listConversations({ q: tail, limit: 10 }).then((r) => {
    const mine = r.conversations
      .filter((c) => c.their_number.replace(/\D/g, '').slice(-10) === tail)
      .sort((a, b) => Date.parse(b.last_message_at ?? '') - Date.parse(a.last_message_at ?? ''));
    return mine[0]?.our_number ?? null;
  }, () => { threadLines.delete(e164); return null; });
  threadLines.set(e164, p);
  return p;
}
