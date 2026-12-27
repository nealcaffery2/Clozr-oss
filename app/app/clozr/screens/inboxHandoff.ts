// "Open in Inbox" from an email on a record: which thread the Inbox should
// open. A hand-off like settingsTab.ts — read when the Inbox mounts, pushed to
// it when it is already open. The take* reads do not clear it: the Inbox is a
// lazy screen and React may throw a first render away, which would swallow
// it. The Inbox clears them once it is on screen (settleInboxHandoffs).
'use client';

import { emailThreadKey } from '@/lib/email-thread';
import type { MsgFocus } from '@/lib/msg-focus';

let pending: string | null = null;
const listeners = new Set<(key: string) => void>();
// The same for a text thread, keyed by the other side's E.164 number: a bell
// row for a text from a number that is not a contact yet opens it here.
// A reply notification also says which text in it (lib/msg-focus), to scroll to and flash.
let pendingSms: { e164: string; focus: MsgFocus | null } | null = null;
const smsListeners = new Set<(e164: string, focus: MsgFocus | null) => void>();

/** The Inbox's thread key for a message (data.ts groupThreads: counterpart | base subject). */
export function threadKeyFor(e: { inbound: boolean; from: string; to: string[]; subject: string }): string {
  return emailThreadKey(e);
}

export function requestInboxThread(key: string): void {
  if (listeners.size) listeners.forEach((l) => l(key));
  else pending = key;
}

export function takeInboxThread(): string | null {
  return pending;
}

/** The Inbox is on screen with what was pending: none of it opens again on a later visit. */
export function settleInboxHandoffs(): void {
  pending = null;
  pendingSms = null;
  pendingEmail = null;
  pendingCall = null;
}

export function onInboxThread(fn: (key: string) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

export function requestInboxSms(e164: string, focus: MsgFocus | null = null): void {
  if (smsListeners.size) smsListeners.forEach((l) => l(e164, focus));
  else pendingSms = { e164, focus };
}

export function takeInboxSms(): { e164: string; focus: MsgFocus | null } | null {
  return pendingSms;
}

export function onInboxSms(fn: (e164: string, focus: MsgFocus | null) => void): () => void {
  smsListeners.add(fn);
  return () => void smsListeners.delete(fn);
}

// An email reply's bell row or card: the message itself (communications.id).
// The Inbox finds its thread once the mail list is read.
let pendingEmail: number | null = null;
const emailListeners = new Set<(commId: number) => void>();

export function requestInboxEmail(commId: number): void {
  if (emailListeners.size) emailListeners.forEach((l) => l(commId));
  else pendingEmail = commId;
}

export function takeInboxEmail(): number | null {
  return pendingEmail;
}

export function onInboxEmail(fn: (commId: number) => void): () => void {
  emailListeners.add(fn);
  return () => void emailListeners.delete(fn);
}

// A missed call or voicemail's card or bell row: that call itself (Talkr's id),
// opened on the Calls or Voicemail tab with its recording ready.
export type InboxCall = { id: string; voicemail: boolean };
let pendingCall: InboxCall | null = null;
const callListeners = new Set<(c: InboxCall) => void>();

export function requestInboxCall(c: InboxCall): void {
  if (callListeners.size) callListeners.forEach((l) => l(c));
  else pendingCall = c;
}

export function takeInboxCall(): InboxCall | null {
  return pendingCall;
}

export function onInboxCall(fn: (c: InboxCall) => void): () => void {
  callListeners.add(fn);
  return () => void callListeners.delete(fn);
}
