'use client';

/**
 * The dialer pieces the Talkr Dialer screen and CLOZR's slide-out quick dialer
 * share. The keypad, Recent list, softphone row and notes card are lifted out
 * of Talkr's app/(app)/dialer/page.tsx (so both surfaces are the same
 * component); the rest is what CLOZR's dialer had and Talkr's does not — the
 * live transcript and seller intelligence, record / AI toggles, the call
 * queue, voicemail, dispositions, and the wrap-up that writes the call to the
 * CLOZR record — built in Talkr's card style.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import type { ClozrView } from '@/app/clozr/view';
import { duration, formatPhone, toE164 } from '@/lib/talkr-web/time';
import { isMissed } from '@/lib/missed-calls';
import { openReach } from '@/app/components/record/reach';
import { Icon } from './Icon';
import { DialerSetupFlag } from './DialerReadiness';
import { DIAL_PREFS_CHANGED, readPrefs } from '@/lib/dial-session';
import { dialModeLabel } from '@/lib/power-dialer';
import { QUEUE_DEPTHS } from '@/lib/seller-phones';
import { Mark } from '@/components/ds/mark';
import { Button, Card, EmptyState, Eyebrow, Toggle } from './ui';
import { aiTargetFrom, useAiCall } from '@/lib/ai-call';
import { TalkrCallRecording } from '@/app/components/record/CallRecording';
import { PhoneText } from './CopyPhone';
import { type Contact } from '@/lib/contact-search';
import { searchDialable } from '@/lib/dial-search';
import { dialKindLabel, dialTarget, isNameQuery, mergeDialMatches, whoseNumber } from '@/lib/dial-lookup';
import { shortDeviceLabel, useSoftphone } from './softphoneAdapter';
import { useSession } from '@/lib/session';
import { dbId } from '@/lib/crm';
import { type Suggestion, suggestForCall } from '@/lib/record-suggest';
import { SuggestionList } from '@/app/components/record/CallInsight';

/** The Talkr mark in Talkr Red. Lives in components/brand (inline SVG); re-exported for the dialer's imports. */
export { TalkrMark } from '@/app/components/brand/TalkrMark';

const KEYS: Array<[string, string]> = [
  ['1', ''], ['2', 'ABC'], ['3', 'DEF'],
  ['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO'],
  ['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ'],
  ['*', ''], ['0', '+'], ['#', ''],
];

/**
 * What the dialer keeps of a typed or pasted number: digits, and a leading +.
 * "(210) 555-0134" pastes as 2105550134; "+44 20 7946 0958" keeps its +.
 */
export function dialDigits(raw: string): string {
  const t = raw.trim();
  const plus = t.startsWith('+');
  return ((plus ? '+' : '') + t.replace(/\D/g, '')).slice(0, plus ? 16 : 11);
}

/** How the display shows it: grouped for a North American number, as typed otherwise. */
const shown = (d: string) => (d.startsWith('+') ? d : formatPhone(d));

/**
 * The number being dialed — the Phone app's big centred display, with an ⓧ
 * that clears it all. Typed, pasted or tapped in. Letters turn it into a
 * search, the command bar's (lib/record-search): `query` holds what was
 * typed, and `lookup` matches drop down under it (arrow keys and Enter pick,
 * Esc closes). Focused with nothing typed, it lists `recent` contacts, as the
 * command bar does; ↓ walks them and Enter on one picks it.
 */
export function NumberField({
  digits,
  setDigits,
  onDial,
  big,
  query = '',
  setQuery,
  lookup,
  recent,
  onPick,
}: {
  digits: string;
  setDigits: (next: string) => void;
  onDial: () => void;
  big: boolean;
  query?: string;
  setQuery?: (q: string) => void;
  lookup?: DialLookupState;
  /** Who to offer before anything is typed. */
  recent?: () => Contact[];
  onPick?: (c: Contact) => void;
}) {
  const { callState } = useSoftphone();
  const listId = useId();
  const [open, setOpen] = useState(false);
  // -1: nothing picked yet, so Enter on an empty box never calls someone by accident.
  const [active, setActive] = useState(-1);
  const naming = !!query;
  const empty = !query && !digits;
  // Read once each time the box opens empty, not on every render of the dialer.
  const [recents, setRecents] = useState<Contact[]>([]);
  const recentRef = useRef(recent);
  recentRef.current = recent;
  useEffect(() => {
    if (!open || !empty || !recentRef.current) return;
    const list = recentRef.current();
    queueMicrotask(() => setRecents(list));
  }, [open, empty]);
  const rows = !open ? [] : naming ? (lookup?.q === query ? lookup.matches : []) : empty ? recents : [];
  const showList = open && !!setQuery && (naming || (empty && recents.length > 0));
  const at = rows.length ? Math.min(Math.max(active, naming ? 0 : -1), rows.length - 1) : -1;
  const pick = (c: Contact) => {
    onPick?.(c);
    setActive(-1);
  };
  const size = naming ? (big ? 24 : 22) : (big ? 34 : 30) - (digits.length > 10 ? 6 : 0);
  return (
    <div className="dial-display relative flex w-full items-center justify-center" style={{ minHeight: big ? 56 : 48 }}>
      <input
        value={naming ? query : shown(digits)}
        onChange={(e) => {
          const raw = e.target.value;
          setOpen(true);
          setActive(-1);
          if (setQuery && isNameQuery(raw)) {
            setQuery(raw);
            setDigits('');
          } else {
            setQuery?.('');
            setDigits(dialDigits(raw));
          }
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (rows.length && showList) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(rows.length - 1, at + 1)); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(naming ? 0 : -1, at - 1)); return; }
            if (e.key === 'Enter' && at >= 0) { e.preventDefault(); pick(rows[at]); return; }
          }
          if (e.key === 'Escape' && showList) { e.preventDefault(); setOpen(false); return; }
          if (e.key === 'Enter' && digits && callState === 'idle') onDial();
        }}
        placeholder={setQuery ? 'Number or name' : 'Enter a number'}
        // Text, not tel: a name has letters. The keys below are the number pad.
        inputMode={setQuery ? 'text' : 'tel'}
        // Off, and ignored by password managers: their autofill badge sat on
        // top of the last digits.
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        data-lpignore="true"
        data-1p-ignore="true"
        data-bwignore="true"
        enterKeyHint="go"
        aria-label={setQuery ? 'Number to dial, or a name, address or email to look up' : 'Number to dial'}
        role={setQuery ? 'combobox' : undefined}
        aria-expanded={setQuery ? showList : undefined}
        aria-controls={setQuery ? listId : undefined}
        aria-autocomplete={setQuery ? 'list' : undefined}
        aria-activedescendant={showList && at >= 0 ? `${listId}-${at}` : undefined}
        className="w-full min-w-0 bg-transparent text-center outline-none"
        // A full (217) 555-0100 at 30px overran the narrow desk column; long numbers step down, and a name sits smaller.
        style={{ font: `500 ${size}px/1.15 var(--sans)`, letterSpacing: '-0.01em', padding: '0 30px' }}
      />
      {(digits || query) && (
        <button
          type="button"
          onClick={() => {
            setDigits('');
            setQuery?.('');
          }}
          aria-label={naming ? 'Clear search' : 'Clear number'}
          title={naming ? 'Clear search' : 'Clear number'}
          className="absolute right-1 inline-flex items-center justify-center"
          style={{ width: 24, height: 24, borderRadius: '50%', border: 'none', background: 'rgba(118,118,128,.32)', color: '#fff', cursor: 'pointer' }}
        >
          <Icon name="x" size={12} />
        </button>
      )}
      {showList && (
        <div className="dial-lookup">
          <DialMatchList
            id={listId}
            rows={rows}
            active={at}
            setActive={setActive}
            onPick={pick}
            label={naming ? undefined : 'Recent'}
            note={naming && !rows.length ? (lookup?.q === query && !lookup.busy ? `Nobody matching “${query.trim()}” has a number on file.` : 'Searching…') : null}
          />
        </div>
      )}
    </div>
  );
}

/**
 * The rows the dial search offers: badge, name, number, then the property or
 * company. The desk's popover and the phone's search sheet both draw this.
 */
export function DialMatchList({
  id,
  rows,
  active,
  setActive,
  onPick,
  label,
  note,
}: {
  id: string;
  rows: Contact[];
  active: number;
  setActive: (i: number) => void;
  onPick: (c: Contact) => void;
  /** A group label over the rows ("Recent"). */
  label?: string;
  /** Said in place of rows: still searching, or nobody matched. */
  note?: string | null;
}) {
  return (
    <div id={id} role="listbox" aria-label={label ? `${label} contacts` : 'Contacts'}>
      {label && rows.length > 0 && (
        <div className="dial-lookup-group" role="presentation">
          {label}
        </div>
      )}
      {rows.map((c, i) => (
        <div
          key={`${c.kind}:${c.id}`}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === active}
          className="dial-lookup-row"
          // On press, not click: the box keeps focus, and its blur does not close the list first.
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(c);
          }}
          onMouseEnter={() => setActive(i)}
        >
          <DialKindBadge c={c} />
          <span className="min-w-0 flex-1">
            <span className="dial-lookup-name">{c.name}</span>
            <span className="dial-lookup-sub" title={[c.sub, c.phone].filter(Boolean).join(' · ')}>
              {c.phone ? formatPhone(c.phone) : ''}
              {c.sub ? ` · ${c.sub}` : ''}
            </span>
          </span>
        </div>
      ))}
      {note && !rows.length && (
        <div className="dial-lookup-note" role="status">
          {note}
        </div>
      )}
    </div>
  );
}

/** Seller, Buyer, or a vendor's trade (Lender, Title): the word does the work, so the badge stays neutral. */
export function DialKindBadge({ c }: { c: Contact }) {
  return <span className="dial-kind">{dialKindLabel(c)}</span>;
}

export type DialLookupState = { q: string; matches: Contact[]; busy: boolean };

/**
 * The dial box's lookups: matches for what was typed (a name, an address, an
 * email), and whose a typed number is. People and buyers already loaded
 * answer at once, with the command bar's search (V.dialerContacts); from two
 * characters the database adds vendors and anyone not loaded, a beat after
 * typing stops. `recent` is who to offer before anything is typed. The desk's
 * dial box and the phone's search sheet both use it.
 */
export function useDialLookup(V: ClozrView, query: string, digits: string) {
  const workspaceId = V.templatesWorkspaceId ?? null;
  // Talkr's own contacts join the search once Talkr knows this rep.
  const talkrOn = V.talkrStatus === 'ok';
  const local = useRef(V.dialerContacts);
  local.current = V.dialerContacts;
  // The role's own contacts only (an SDR has no sellers, Partnerships only its submissions).
  const sees = useRef(V.dialerSees);
  sees.current = V.dialerSees;
  const search = useCallback(
    async (q: string) => {
      const mine = local.current(q, 12);
      const theirs = workspaceId !== null ? await searchDialable(workspaceId, q, { talkr: talkrOn }).catch(() => null) : null;
      return mergeDialMatches(mine, (theirs?.matches ?? []).filter((c) => sees.current(c)), 12, theirs?.bad);
    },
    [workspaceId, talkrOn],
  );
  const [names, setNames] = useState<DialLookupState | null>(null);
  useEffect(() => {
    const q = query.trim();
    if (!q) return;
    let live = true;
    // The loaded people answer on this keystroke; the database only from two characters.
    const remote = q.length >= 2;
    setNames((n) => ({ q: query, matches: n?.q === query ? n.matches : mergeDialMatches(local.current(q, 12), [], 12), busy: remote }));
    if (!remote) return;
    const t = window.setTimeout(() => {
      void search(q).then((matches) => {
        if (live) setNames({ q: query, matches, busy: false });
      });
    }, 200);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [query, search]);
  const [owner, setOwner] = useState<{ digits: string; who: Contact | null } | null>(null);
  useEffect(() => {
    if (digits.replace(/\D/g, '').length < 10) return;
    let live = true;
    const t = window.setTimeout(() => {
      // The last ten digits: a typed leading 1 is not on the number as most records store it.
      void search(digits.replace(/\D/g, '').slice(-10)).then((list) => {
        if (live) setOwner({ digits, who: whoseNumber(digits, list) });
      });
    }, 220);
    return () => {
      live = false;
      window.clearTimeout(t);
    };
  }, [digits, search]);
  // Part of a number (four to nine digits): the loaded contact whose phone has those digits, offered under the box.
  const [hint, setHint] = useState<{ digits: string; who: Contact | null } | null>(null);
  useEffect(() => {
    const d = digits.replace(/\D/g, '');
    if (d.length < 4 || d.length >= 10) return;
    const who = local.current(d, 6).find((c) => (c.phone ?? '').replace(/\D/g, '').includes(d)) ?? null;
    queueMicrotask(() => setHint({ digits, who }));
  }, [digits]);
  const recent = useCallback(() => mergeDialMatches(local.current('', 8), [], 8), []);
  return { names, owner: owner?.digits === digits ? owner.who : null, hint: hint?.digits === digits ? hint.who : null, recent };
}

/** Part of a number typed: whose number it could be, one tap to fill the rest in. */
export function DialHint({ c, onPick }: { c: Contact; onPick: () => void }) {
  return (
    <button type="button" className="dial-who dial-hint" onMouseDown={(e) => e.preventDefault()} onClick={onPick} title={`Dial ${c.name}`}>
      <DialKindBadge c={c} />
      <span className="dial-who-name">{c.name}</span>
      {c.phone && <span className="dial-who-sub">{formatPhone(c.phone)}</span>}
    </button>
  );
}

/** Who the number in the dial box belongs to, under it: the badge, the name, the property or company. */
function DialWho({ c }: { c: Contact }) {
  return (
    <div className="dial-who" role="status" aria-live="polite" title={[c.name, c.sub].filter(Boolean).join(' · ')}>
      <DialKindBadge c={c} />
      <span className="dial-who-name">{c.name}</span>
      {c.sub && <span className="dial-who-sub">{c.sub}</span>}
    </div>
  );
}

/**
 * The twelve round keys: digit over letters, soft grey. `variant="phone"` is
 * the full-screen phone's pad (PhoneScreen.tsx): iOS keys that take the digit
 * on touch-down, not on release, and a long press on 0 for +.
 */
export function Keys({
  onKey,
  variant = 'default',
  onLongPress,
  tones = false,
}: {
  onKey: (d: string) => void;
  big?: boolean;
  variant?: 'default' | 'phone';
  /** Phone only: a 500ms hold on 0 (the + under it). */
  onLongPress?: (d: string) => void;
  /** Phone only: the in-call tone pad, on the call screen's glass. */
  tones?: boolean;
}) {
  if (variant === 'phone') return <PhonePad onKey={onKey} onLongPress={onLongPress} tones={tones} />;
  return (
    <div data-dialpad className="mx-auto grid w-max grid-cols-3 gap-x-4 gap-y-3">
      {KEYS.map(([d, letters]) => (
        // Pressing a key leaves focus where it was (the number field), so Enter calls instead of pressing the key again.
        <button key={d} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => onKey(d)} className="ios-key" aria-label={letters ? `${d} ${letters}` : d}>
          <span style={{ font: '400 32px/1 var(--sans)' }}>{d}</span>
          <span style={{ font: '600 11px/1 var(--sans)', letterSpacing: '0.08em', color: 'var(--muted)', minHeight: 11 }}>{letters}</span>
        </button>
      ))}
    </div>
  );
}

const keyTestId = (d: string) => `phone-key-${d === '*' ? 'star' : d === '#' ? 'hash' : d}`;

/**
 * The phone's pad. A digit lands on pointerdown — the instant a finger
 * touches, like the Phone app — and the pressed colour is an attribute set in
 * the same handler, so there is no transition and no wait for a re-render.
 * A keyboard press (Enter/Space) arrives as a click with detail 0 and is taken
 * there, so nothing is typed twice.
 */
function PhonePad({ onKey, onLongPress, tones }: { onKey: (d: string) => void; onLongPress?: (d: string) => void; tones: boolean }) {
  const hold = useRef<number | null>(null);
  const clearHold = () => {
    if (hold.current !== null) window.clearTimeout(hold.current);
    hold.current = null;
  };
  useEffect(() => clearHold, []);
  const release = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.currentTarget.removeAttribute('data-down');
    clearHold();
  };
  return (
    <div data-dialpad className={tones ? 'phone-pad tones' : 'phone-pad'} data-testid={tones ? 'phone-tonepad' : 'phone-pad'}>
      {KEYS.map(([d, letters]) => (
        <button
          key={d}
          type="button"
          data-key={d}
          data-testid={keyTestId(d)}
          className={d === '*' || d === '#' ? 'phone-key glyph' : 'phone-key'}
          aria-label={letters ? `${d} ${letters}` : d === '*' ? 'star' : d === '#' ? 'pound' : d}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.currentTarget.setAttribute('data-down', '');
            try {
              e.currentTarget.setPointerCapture(e.pointerId);
            } catch {
              /* a synthetic event has no pointer to capture */
            }
            onKey(d);
            clearHold();
            if (d === '0' && onLongPress) {
              hold.current = window.setTimeout(() => {
                hold.current = null;
                onLongPress('0');
              }, 500);
            }
          }}
          onPointerUp={release}
          onPointerCancel={release}
          onLostPointerCapture={release}
          onClick={(e) => {
            if (e.detail === 0) onKey(d);
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <span className="phone-key-d">{d}</span>
          {!tones || letters ? <span className="phone-key-l">{d === '0' ? '+' : letters}</span> : null}
        </button>
      ))}
    </div>
  );
}

/**
 * The number as the keypad shows it: grouped as it is typed for a North
 * American number, anything else exactly as it came. Letters (a name search)
 * and an explicit + are left alone. Shared by the phone's display and the
 * in-call Add call / Transfer fields.
 */
export function formatDialed(value: string): string {
  if (/[A-Za-z]/.test(value)) return value;
  if (value.trim().startsWith('+')) return value;
  if (value.replace(/\D/g, '').length > 11) return value;
  return formatPhone(value);
}

/**
 * The phone's number display: no <input>, so the iOS keyboard never opens.
 * A tap on the empty display (or a hold on any number) offers Paste, read
 * from the clipboard inside that same tap as iOS requires.
 */
export function PhoneNumberDisplay({ digits, onPaste }: { digits: string; onPaste: (text: string) => void }) {
  const [bubble, setBubble] = useState(false);
  const hold = useRef<number | null>(null);
  const text = formatDialed(digits);
  const size = text.length <= 14 ? 36 : text.length <= 17 ? 30 : 24;
  useEffect(() => () => {
    if (hold.current !== null) window.clearTimeout(hold.current);
  }, []);
  useEffect(() => {
    if (!bubble) return;
    const t = window.setTimeout(() => setBubble(false), 4000);
    return () => window.clearTimeout(t);
  }, [bubble]);
  const stopHold = () => {
    if (hold.current !== null) window.clearTimeout(hold.current);
    hold.current = null;
  };
  return (
    <div className="relative flex w-full flex-col items-center">
      {bubble && (
        <button
          type="button"
          data-testid="phone-paste"
          onClick={() => {
            setBubble(false);
            void navigator.clipboard?.readText().then(onPaste, () => undefined);
          }}
          style={{
            position: 'absolute', bottom: '100%', marginBottom: 6, height: 32, padding: '0 14px', border: 0, borderRadius: 8,
            background: 'rgba(255,255,255,.18)', color: '#fff', font: '500 15px/1 var(--sans)',
          }}
        >
          Paste
        </button>
      )}
      <div
        role="status"
        aria-live="polite"
        aria-label={digits ? `Number ${text}` : 'No number entered'}
        data-testid="phone-number"
        onClick={() => {
          if (!digits) setBubble((b) => !b);
        }}
        onPointerDown={() => {
          stopHold();
          hold.current = window.setTimeout(() => setBubble(true), 600);
        }}
        onPointerUp={stopHold}
        onPointerCancel={stopHold}
        onPointerLeave={stopHold}
        className="w-full"
        style={{
          minHeight: 44, font: `400 ${size}px/1.1 var(--sans)`, letterSpacing: '0.5px', color: 'var(--on-dark, #fff)', textAlign: 'center',
          whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', padding: '0 24px',
          direction: size === 24 ? 'rtl' : undefined, WebkitUserSelect: 'none', userSelect: 'none',
        }}
      >
        <span dir="ltr">{text}</span>
      </div>
    </div>
  );
}

/** Talkr does not know this rep (or cannot be reached): what to do about it, instead of a dead keypad. */
export function TalkrNotSignedIn({ V }: { V: ClozrView }) {
  if (V.talkrStatus === 'ok' || V.talkrStatus === 'demo' || V.talkrStatus === 'loading') return null;
  return (
    <div className="px-5 pt-3">
      <Card className="flex items-center gap-3" style={{ padding: '11px 14px' }}>
        <span style={{ color: 'var(--amber)', display: 'inline-flex', flexShrink: 0 }}><Mark label="warning" /></span>
        <span className="min-w-0 flex-1" style={{ font: '500 12px/1.45 var(--sans)' }}>
          {V.callerIdLabel}. {V.talkrError ?? 'Settings → Phone shows how to link your Talkr sign-in.'}
        </span>
        <Button tone="ghost" onClick={V.goSettings}>
          Settings
        </Button>
      </Card>
    </div>
  );
}

/** The Phone app's keypad: display, round keys, then text · the round green call · backspace. */
/** Mounted dial boxes, newest last: the keyboard goes to the newest. */
const padOwners: object[] = [];

/**
 * `keyboard`: digits typed anywhere outside a field land in the box and Enter
 * calls. Only the Dialer screen asks for it: the slide-out dialer opens over
 * other screens, whose own keys (an outcome picker's 1-8 and Enter) must win.
 */
export function DialBlock({ V, digits, setDigits, error, big = false, keyboard = false, onText, variant = 'default', onRvm }: {
  V: ClozrView; onText?: (phone: string) => void; digits: string; setDigits: (d: string) => void; error: string | null; big?: boolean; keyboard?: boolean;
  /** 'console' is the Dialer screen's dark phone (DialerDesk.tsx): quick chips, big keys, Text / Call / Email, AI call and ringless voicemail. */
  variant?: 'default' | 'console';
  /** Console: open the ringless voicemail panel. */
  onRvm?: () => void;
}) {
  const { callState, deviceState } = useSoftphone();
  const ai = useAiCall(V.templatesWorkspaceId ?? null);
  const aiBusy = ai.busy;
  const aiNote = ai.note;
  const [query, setQuery] = useState('');
  // Who was picked from the name search, kept while the number is still theirs.
  const [picked, setPicked] = useState<Contact | null>(null);
  const { names, owner, hint, recent } = useDialLookup(V, query, digits);
  const who = picked && whoseNumber(digits, [picked]) ? picked : owner;
  // A seller or buyer row calls as that record (and the other number it is), not as a bare number.
  const dial = () => V.dialE164(toE164(digits), who?.name, who ? dialTarget(who) : null);
  // The Message key texts the number on the keypad, by the nearest route: the
  // caller's own (the dialer focuses the thread it already shows beside the
  // keypad), else the quick text for that number. It used to open the inbox
  // whatever was typed, and the rep had to find the person all over again
  // (2026-11-25). With no whole number there is nobody to text yet, and the
  // inbox is where one is picked.
  const textTo = digits.replace(/\D/g, '').replace(/^1/, '').length === 10 ? toE164(digits) : '';
  const textWho = textTo ? who?.name || formatPhone(textTo) : '';
  const text = () => {
    if (!textTo) return V.goInbox();
    if (onText) return onText(textTo);
    openReach('text', { name: who?.name ?? '', phone: textTo });
  };
  // A number set from outside the box (a Recent row) ends any name search, so the box shows what will be dialed.
  useEffect(() => {
    if (digits) setQuery('');
  }, [digits]);
  const dialDisabled = !digits || callState !== 'idle' || deviceState !== 'ready';

  // A keyboard types on the desk keypad wherever focus is, as on the phone:
  // digits land in the box and Enter calls. Fields, menus and other buttons keep their keys.
  const dialRef = useRef(dial);
  dialRef.current = dial;
  const canDialRef = useRef(false);
  canDialRef.current = !dialDisabled;
  const padRef = useRef({ digits, setDigits });
  padRef.current = { digits, setDigits };
  useEffect(() => {
    if (!keyboard) return;
    // Two dial boxes with the keyboard on can be mounted: only the newest one types.
    const token = {};
    padOwners.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (padOwners[padOwners.length - 1] !== token) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (t?.closest?.('[role="menu"],[role="dialog"],[role="listbox"]')) return;
      const onPad = !!t?.closest?.('[data-dialpad]');
      const free = !t || t === document.body || onPad;
      if (/^[0-9*#]$/.test(e.key)) {
        // A digit typed with focus on a button elsewhere (the menu, a tab) is
        // still a digit for the box; letting go of that focus means Enter calls.
        e.preventDefault();
        if (!free) (document.activeElement as HTMLElement | null)?.blur?.();
        setQuery('');
        padRef.current.setDigits(dialDigits(padRef.current.digits + e.key));
      } else if (e.key === 'Backspace' && free) {
        e.preventDefault();
        padRef.current.setDigits(padRef.current.digits.slice(0, -1));
      } else if (e.key === 'Enter' && free && canDialRef.current && !document.querySelector('[data-hotkey="enter"]')) {
        // The Dialer console's Call carries the Enter key (CallHotkeys); this is for a dial box without it.
        e.preventDefault();
        dialRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      padOwners.splice(padOwners.indexOf(token), 1);
    };
  }, [keyboard]);

  async function aiCall() {
    const to = toE164(digits);
    if (!to || aiBusy) return;
    await ai.start(to, aiTargetFrom(V.dialerRecordFor(to)));
  }

  if (variant === 'console') {
    const field = (
      <NumberField
        digits={digits} setDigits={setDigits} onDial={dial} big={false} query={query} setQuery={setQuery} lookup={names ?? undefined} recent={recent}
        onPick={(c) => { setPicked(c); setQuery(''); setDigits(dialDigits(c.phone ?? '')); }}
      />
    );
    const email = textTo ? (who?.email || V.dialerEmailFor(textTo)?.email || '') : '';
    const paste = () => void navigator.clipboard?.readText().then((t) => { setQuery(''); setDigits(dialDigits(t)); }).catch(() => V.showToast('The browser did not allow reading the clipboard. Press Ctrl V in the number box.'));
    const copy = () => void navigator.clipboard?.writeText(shown(digits)).then(() => V.showToast('Number copied'), () => undefined);
    return (
      <>
        {field}
        {who && !query && <DialWho c={who} />}
        {!who && !query && hint && <DialHint c={hint} onPick={() => { setPicked(hint); setDigits(dialDigits(hint.phone ?? '')); }} />}
        <div className="dcn-qk">
          <button type="button" onClick={paste}>Paste</button>
          <button type="button" onClick={copy} disabled={!digits}>Copy</button>
          <button type="button" aria-label="Delete last digit" disabled={!digits && !query} onClick={() => (query ? setQuery(query.slice(0, -1)) : setDigits(digits.slice(0, -1)))}>Delete</button>
          <button type="button" disabled={!digits && !query} onClick={() => { setDigits(''); setQuery(''); }}>Clear</button>
        </div>
        <div data-dialpad className="dcn-keys">
          {KEYS.map(([d, letters]) => (
            // Pressing a key leaves focus where it was (the number field), so Enter calls instead of pressing the key again.
            <button key={d} type="button" className="dcn-key" data-l={letters} aria-label={letters ? `${d} ${letters}` : d === '*' ? 'star' : d === '#' ? 'pound' : d}
              onMouseDown={(e) => e.preventDefault()} onClick={() => { setQuery(''); setDigits(dialDigits(digits + d)); }}>{d}</button>
          ))}
        </div>
        <div className="dcn-prow">
          {V.can.inbox && <button type="button" className="dcn-pbtn" onClick={text} title={textTo ? `Text ${textWho}` : 'Open the inbox to text'}>Text</button>}
          <button type="button" data-hotkey="enter" aria-keyshortcuts="Enter" className="dcn-pbtn call" disabled={dialDisabled} onClick={dial}>Call</button>
          <button type="button" className="dcn-pbtn" disabled={!email} title={email ? `Email ${email}` : 'No email on file for this number'}
            onClick={() => openReach('email', { name: who?.name ?? '', email, phone: textTo })}>Email</button>
        </div>
        <div className="dcn-prow">
          <button type="button" className="dcn-pbtn" disabled={!digits || callState !== 'idle' || aiBusy} onClick={() => void aiCall()} title="Have the AI agent place this call for you">{aiBusy ? 'Starting AI…' : 'Have AI call'}</button>
          {onRvm && <button type="button" className="dcn-pbtn" onClick={onRvm}>Ringless voicemail</button>}
        </div>
        {aiNote && <p className="dcn-note" role={ai.phase === 'error' ? 'alert' : 'status'} style={ai.phase === 'error' ? { color: 'var(--red)' } : undefined}>{aiNote}</p>}
        <SoftphoneRow V={V} error={error} />
      </>
    );
  }

  return (
    <>
      <NumberField
        digits={digits}
        setDigits={setDigits}
        onDial={dial}
        big={big}
        query={query}
        setQuery={setQuery}
        lookup={names ?? undefined}
        recent={recent}
        onPick={(c) => {
          setPicked(c);
          setQuery('');
          setDigits(dialDigits(c.phone ?? ''));
        }}
      />
      {who && !query && <DialWho c={who} />}
      {!who && !query && hint && <DialHint c={hint} onPick={() => { setPicked(hint); setDigits(dialDigits(hint.phone ?? '')); }} />}
      <Keys
        onKey={(d) => {
          setQuery('');
          setDigits(dialDigits(digits + d));
        }}
      />
      <div className="mx-auto grid w-max grid-cols-3 items-center justify-items-center gap-x-4">
        {/* Kept in the grid but hidden for a role without the inbox (TC), so the call button stays centred. */}
        <button
          type="button"
          onClick={text}
          disabled={!V.can.inbox}
          aria-label={textTo ? `Text ${textWho}` : 'Open the inbox to text'}
          title={textTo ? `Text ${textWho}` : 'Open the inbox to text'}
          className="inline-flex items-center justify-center"
          style={{ width: 76, height: 48, border: 'none', background: 'none', color: 'var(--accent)', cursor: 'pointer', visibility: V.can.inbox ? 'visible' : 'hidden' }}
        >
          <Icon name="msg" size={24} />
        </button>
        <button type="button" className="ios-round" style={{ background: 'var(--accent)' }} disabled={dialDisabled} onClick={dial} aria-label="Call" title="Call">
          <Icon name="phone" size={30} />
        </button>
        <button
          type="button"
          onClick={() => (query ? setQuery(query.slice(0, -1)) : setDigits(digits.slice(0, -1)))}
          aria-label="Backspace"
          title="Backspace"
          className="inline-flex items-center justify-center"
          style={{ width: 76, height: 48, border: 'none', background: 'none', color: 'var(--muted)', cursor: 'pointer', visibility: digits || query ? 'visible' : 'hidden' }}
        >
          <Icon name="backspace" size={26} />
        </button>
      </div>
      <div className="flex flex-col items-center gap-1.5">
        <Button
          tone="ghost"
          disabled={!digits || callState !== 'idle' || aiBusy}
          onClick={() => void aiCall()}
          style={{ padding: '8px 12px', font: '600 12px/1 var(--sans)', minHeight: 32 }}
          title="Have the AI agent place this call for you"
        >
          <Icon name="sparkle" size={13} />
          {aiBusy ? 'Starting AI…' : 'Have AI call'}
        </Button>
        {aiNote && <span role={ai.phase === 'error' ? 'alert' : 'status'} style={{ font: '500 11px/1.35 var(--sans)', color: ai.phase === 'error' ? 'var(--red)' : 'var(--muted)', textAlign: 'center', maxWidth: 280 }}>{aiNote}</span>}
      </div>
      <SoftphoneRow V={V} error={error} />
    </>
  );
}

/** Enable / reconnect, which headset is live, and any error — Talkr's row, CLOZR's status words. */
export function SoftphoneRow({ V, error }: { V: ClozrView; error?: string | null }) {
  const { deviceState, deviceError, deviceAction, initDevice, inputDevices, outputDevices, activeInputDeviceId, activeOutputDeviceId, openTalkrSettings } = useSoftphone();
  const micLabel = shortDeviceLabel(inputDevices.find((d) => d.deviceId === activeInputDeviceId)?.label ?? 'Default mic');
  const speakerLabel = shortDeviceLabel(outputDevices.find((d) => d.deviceId === activeOutputDeviceId)?.label ?? 'Default speaker');
  const live = V.talkrStatus !== 'demo';
  return (
    <>
      {live && deviceAction && (
        <Button tone="accent" onClick={() => deviceAction.run()}>
          {deviceAction.label}
        </Button>
      )}
      {live && !deviceAction && deviceState !== 'ready' && (
        <Button tone="accent" onClick={() => void initDevice()} disabled={deviceState === 'initializing' || V.talkrStatus !== 'ok'}>
          {deviceState === 'initializing' ? 'Connecting…' : deviceState === 'error' ? 'Retry softphone' : 'Enable softphone'}
        </Button>
      )}
      {live && (
        <p className="flex items-center gap-1.5 truncate" style={{ font: '500 10.5px/1.4 var(--sans)', color: V.softphoneReady ? 'var(--green)' : 'var(--muted-2)' }}>
          <span style={{ width: 6, height: 6, borderRadius: 999, background: V.softphoneReady ? 'var(--green)' : 'var(--line-hover)', flex: 'none' }} aria-hidden />
          {V.talkrStatus === 'ok' ? V.softphoneLabel : V.callerIdLabel}
        </p>
      )}
      {deviceState === 'ready' && live && (
        // Which headset is live, at a glance: the wrong one is the commonest "I can't hear them".
        <p className="truncate" style={{ font: '500 10.5px/1.4 var(--sans)', color: 'var(--muted-2)' }}>
          Audio: {micLabel} → {speakerLabel} ·{' '}
          <button type="button" onClick={() => openTalkrSettings('audio')} style={{ color: 'var(--muted)', background: 'none', border: 'none', padding: 0, font: 'inherit', cursor: 'pointer' }}>
            change
          </button>
        </p>
      )}
      {deviceError && <p style={{ font: '400 11px/1.4 var(--sans)', color: 'var(--red)' }}>{deviceError}</p>}
      {(error ?? V.talkrError) && <p style={{ font: '400 11px/1.4 var(--sans)', color: 'var(--red)' }}>{error ?? V.talkrError}</p>}
    </>
  );
}

/** The switches RecordingToggles reads: the view model, or Settings' slice of it. */
export type RecordingSwitches = Pick<ClozrView, 'rec' | 'ai' | 'recLocked' | 'toggleRec' | 'toggleAiRec'>;

/** CLOZR's two call switches, and the consent line that goes with them. */
export function RecordingToggles({ V }: { V: RecordingSwitches }) {
  const row = (label: string, on: boolean, flip: () => void, locked?: string) => (
    <div className="flex items-center justify-between gap-2 px-3 py-2" style={{ border: '1px solid var(--line)', borderRadius: 'var(--r-btn)', background: 'var(--panel)', boxShadow: 'var(--shadow-rest)' }}>
      <span style={{ font: '500 11.5px/1 var(--sans)' }}>{label}</span>
      <Toggle on={on} onChange={flip} label={label} disabled={!!locked} title={locked} />
    </div>
  );
  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid gap-1.5" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))" }}>
        {row('Record call', V.rec, V.toggleRec, V.recLocked ? 'Talkr records every call, dual-channel, with consent handled by the carrier flow' : undefined)}
        {row('AI transcription', V.ai, V.toggleAiRec)}
      </div>
      <p style={{ font: '400 10.5px/1.4 var(--sans)', color: 'var(--muted-2)' }}>
        Recording requires consent in one-party states; two-party states prompt automatically.
      </p>
    </div>
  );
}

/** Talkr's Recent rows: the call log when Talkr knows the rep, CLOZR's sample calls otherwise. */
/** Does a list row match the call lists' find box: any of its words, case and phone punctuation ignored. */
export function findMatch(find: string, ...hay: (string | null | undefined)[]): boolean {
  const q = find.trim().toLowerCase();
  if (!q) return true;
  const digits = q.replace(/\D/g, '');
  return hay.some((h) => !!h && (h.toLowerCase().includes(q) || (digits.length >= 3 && h.replace(/\D/g, '').includes(digits))));
}

/** The Recent rows, for RecentList and the console's Recent tab. */
export function useRecentRows(V: ClozrView) {
  const { recent, authed } = useSoftphone();
  return authed
    ? recent.map((c) => {
        const other = c.direction === 'outbound' ? c.to_number : c.from_number;
        return {
          id: c.id,
          // Talkr names a call only when it linked a contact; a CLOZR seller or buyer on the number is who it was.
          name: c.contact_name ?? V.dialerRecordFor(other)?.name ?? formatPhone(other),
          sub: `${c.direction} · ${c.status.replace(/_/g, ' ')}`,
          right: c.duration_seconds != null ? duration(c.duration_seconds) : '',
          // The same rule the inbox uses (lib/missed-calls): an inbound call
          // nobody answered. Talkr closes most of those as "completed" with no
          // talk time, so the old status === no_answer check left them off.
          missed: isMissed({ kind: 'call', id: c.id, direction: c.direction, status: c.status, at: c.created_at, duration_seconds: c.duration_seconds ?? null, from_number: c.from_number, to_number: c.to_number, has_recording: false, user_name: null }),
          inbound: c.direction === 'inbound',
          phone: other,
        };
      })
    : V.recentCalls.map((r, i) => ({
        id: String(i), name: r.name, sub: r.kind, right: r.time, missed: /missed/i.test(r.kind), inbound: /inbound/i.test(r.kind), phone: '',
      }));
}

export function RecentList({ V, big, onPick, find = '' }: { V: ClozrView; big: boolean; onPick: (e164: string) => void; find?: string }) {
  const rows = useRecentRows(V);
  const shown = rows.filter((c) => findMatch(find, c.name, c.phone));
  return (
    <>
      {rows.length === 0 && (
        <EmptyState compact icon="phone" title="No calls yet" hint="Your last few calls land here, one tap from redialling them." />
      )}
      {rows.length > 0 && shown.length === 0 && <EmptyState compact icon="search" title="No calls match" hint="Clear the find box to see every recent call." />}
      {shown.map((c) => (
        <button
          key={c.id}
          type="button"
          onClick={() => c.phone && onPick(c.phone)}
          className={`lift-row dial-row flex items-center gap-2.5 px-2 text-left ${big ? 'py-3' : 'py-2'}`}
          style={{ borderBottom: '1px solid var(--line-soft)', borderRadius: 8, cursor: 'pointer' }}
        >
          <span
            className={`inline-flex items-center justify-center ${big ? 'h-9 w-9' : 'h-6 w-6'}`}
            style={{ borderRadius: big ? 11 : 8, background: 'var(--panel-2)', color: c.missed ? 'var(--red)' : c.inbound ? 'var(--accent)' : 'var(--green)' }}
          >
            <Icon name="phone" size={big ? 15 : 12} />
          </span>
          <span className="mr-auto flex min-w-0 flex-col gap-1">
            <span className="truncate" style={{ font: big ? '600 14px/1 var(--sans)' : '600 12px/1 var(--sans)' }}>{c.name}</span>
            <span style={{ font: big ? '500 11.5px/1 var(--sans)' : '500 11px/1 var(--sans)', color: 'var(--muted)' }}>{c.sub}</span>
          </span>
          <span style={{ font: big ? '500 12px/1 var(--sans)' : '500 11px/1 var(--sans)', color: 'var(--muted-2)', fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{c.right}</span>
        </button>
      ))}
    </>
  );
}

/** The rep's remembered session choices (lib/dial-session.ts), kept current when the setup sheet saves them. */
function useDialPrefs(V: ClozrView) {
  const ws = V.floorWorkspaceId;
  const uid = V.floorMe;
  const [prefs, setPrefs] = useState(() => readPrefs(ws, uid));
  useEffect(() => {
    const on = () => setPrefs(readPrefs(ws, uid));
    const t = window.setTimeout(on, 0);
    window.addEventListener(DIAL_PREFS_CHANGED, on);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener(DIAL_PREFS_CHANGED, on);
    };
  }, [ws, uid]);
  return prefs;
}

/** CLOZR's priority call queue, as Talkr rows. `wide` is the full dialer's centre column. */
export function QueueList({ V, wide = false, find = '' }: { V: ClozrView; wide?: boolean; find?: string }) {
  // Mode and numbers per lead are set in the setup sheet that every start
  // opens (DialSessionSetup.tsx); the header says what the last one was.
  const prefs = useDialPrefs(V);
  const depthLabel = QUEUE_DEPTHS.find((d) => d.id === prefs.depth)?.label ?? '1';
  const running = !!V.talkrPhone.session.session;
  return (
    <>
      <div className="mb-1 flex flex-col gap-2 px-3 py-2.5" style={{ border: '1px solid var(--line)', borderRadius: 'var(--r-btn)', background: 'var(--band)' }}>
        <div className="flex items-center justify-between gap-2">
          <span className="flex flex-col gap-1">
            <span className="display" style={{ font: '700 18px/1 var(--sans)' }}>{V.callQueueCount}</span>
            <span style={{ font: '500 10.5px/1 var(--sans)', color: 'var(--muted)' }}>priority calls · est. {V.callQueueCount * 4} min</span>
          </span>
          <span className="flex flex-wrap items-center justify-end gap-1.5">
            {/* Dials this list in order, with Next in the session bar. Talkr's
                own campaigns are started from the box above, labelled as such. */}
            <Button
              tone="green"
              onClick={() => void V.startQueue()}
              disabled={V.callQueueCount === 0 || running}
              title={running ? 'A session is already running' : 'Pick the mode, numbers per lead, caller ID and voicemail, then dial'}
              style={{ padding: '8px 11px', font: '600 11.5px/1 var(--sans)' }}
            >
              Start session
            </Button>
          </span>
        </div>
        <span className="flex items-center justify-between gap-2">
          <span data-testid="queue-last-setup" style={{ font: '500 10.5px/1.3 var(--sans)', color: 'var(--muted)' }}>
            Last time: {dialModeLabel(prefs.mode, prefs.lines)} · {depthLabel} number{prefs.depth === 1 ? '' : 's'} per lead. The power dialer page picks the rest.
          </span>
          <span className="flex shrink-0 gap-1.5">
            {V.callQueueCount > 0 && (
              <Button tone="ghost" onClick={V.clearCallQueue} title={V.callQueueManual ? 'Take everyone off your call queue' : 'Take every suggestion off the queue for today'} style={{ padding: '8px 10px', font: '600 11.5px/1 var(--sans)' }}>
                Clear
              </Button>
            )}
            {V.queueHidden > 0 && (
              <Button tone="ghost" onClick={V.resetCallQueue} title={`Bring back the ${V.queueHidden} called or taken off today`} style={{ padding: '8px 10px', font: '600 11.5px/1 var(--sans)' }}>
                Reset
              </Button>
            )}
          </span>
        </span>
      </div>
      {!running && <DialerSetupFlag style={{ marginBottom: 4 }} />}
      {!V.callQueueManual && V.callQueue.length > 0 && (
        <div className="px-2 pb-1" style={{ font: '500 10.5px/1.3 var(--sans)', color: 'var(--muted)' }}>
          Suggested · select sellers or buyers and use Add to call queue to build your own.
        </div>
      )}
      {V.callQueue.length === 0 && <EmptyState compact icon="users" title="Queue is clear" hint="Select sellers or buyers and use Add to call queue." />}
      {V.callQueue.length > 0 && find.trim() && !V.callQueue.some((q) => findMatch(find, q.name, q.phone, q.reason, q.detail)) && (
        <EmptyState compact icon="search" title="Nobody on the queue matches" hint="Clear the find box to see the whole queue." />
      )}
      {V.callQueue.map((q, i) => !findMatch(find, q.name, q.phone, q.reason, q.detail) ? null : (
        <div key={`${q.name}-${i}`} className={`dial-row flex items-center px-2 ${wide ? 'gap-3 py-3' : 'gap-2.5 py-2'}`} style={{ borderBottom: '1px solid var(--line-soft)' }}>
          <span className="mr-auto flex min-w-0 flex-col gap-1">
            <span className="truncate" style={{ font: `600 14px/1.15 var(--sans)` }}>{q.name}</span>
            {/* The number never truncates: it is what you are about to dial. The reason gives way. */}
            <span className="flex min-w-0 items-center gap-1" style={{ font: '500 11.5px/1.2 var(--sans)', color: 'var(--muted)' }}>
              <span className="shrink-0">{toE164(q.phone) ? <PhoneText e164={toE164(q.phone)} size={16} /> : q.phone}</span>
              <span className="truncate" title={q.reason}>· {q.reason}</span>
            </span>
            {q.detail && (
              <span className="truncate" title={q.detail} style={{ font: '400 11.5px/1.2 var(--sans)', color: 'var(--muted)' }}>{q.detail}</span>
            )}
          </span>
          <Button tone="ghost" onClick={q.go} style={{ padding: '6px 10px', font: '600 11px/1 var(--sans)' }}>
            <Icon name="phone" size={12} />
            Call
          </Button>
          {q.remove && (
            <Button tone="ghost" onClick={q.remove} ariaLabel={`Take ${q.name} off the queue`} title="Take off the queue" style={{ padding: '6px 7px' }}>
              <Icon name="x" size={12} />
            </Button>
          )}
        </div>
      ))}
    </>
  );
}

/**
 * CLOZR's voicemail tab, as Talkr rows. `wide` is the full dialer's centre
 * column: caller, transcript and controls on one line instead of stacked, so a
 * wide screen reads as a list rather than a phone column stretched out.
 */
export function VoicemailList({ V, wide = false, find = '' }: { V: ClozrView; wide?: boolean; find?: string }) {
  const shown = V.voicemails.filter((v) => findMatch(find, v.name, v.text));
  return (
    <>
      {V.voicemails.length === 0 && <EmptyState compact icon="voicemail" title="No voicemails" hint="Voicemails left on your Talkr lines land here. Cleared ones stay under Inbox, Voicemail, Archived." />}
      {/* Clear takes a voicemail off this list and the badge; it stays in Inbox, Voicemail, Archived (inbox_item_state). */}
      {V.voicemails.some((v) => v.clear) && V.voicemails.length > 1 ? (
        <div className="flex items-center justify-between px-2 py-2" style={{ borderBottom: '1px solid var(--line-soft)' }}>
          <span style={{ font: `500 ${wide ? 12 : 11.5}px/1 var(--sans)`, color: 'var(--muted-2)' }}>{V.voicemails.length} voicemails</span>
          <Button tone="ghost" onClick={V.clearVoicemails} title="Clear every voicemail on this list" style={{ padding: '6px 10px', font: '600 11.5px/1 var(--sans)' }}>
            <Icon name="check" size={12} />
            Clear all
          </Button>
        </div>
      ) : null}
      {V.voicemails.length > 0 && shown.length === 0 && <EmptyState compact icon="search" title="No voicemails match" hint="Clear the find box to see every voicemail." />}
      {wide && shown.map((v, i) => (
        <div
          key={`${v.name}-${i}`}
          className="grid items-center gap-4 px-2 py-3 min-[1100px]:grid-cols-[180px_minmax(0,1fr)_auto]"
          style={{ borderBottom: '1px solid var(--line-soft)' }}
        >
          <span className="flex min-w-0 items-center gap-3">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center" style={{ borderRadius: 11, background: 'var(--panel-2)', color: 'var(--accent)' }}>
              <Icon name="voicemail" size={15} />
            </span>
            <span className="flex min-w-0 flex-col gap-1">
              <span className="truncate" style={{ font: '600 14px/1 var(--sans)' }}>{v.name}</span>
              <span style={{ font: '500 11.5px/1 var(--sans)', color: 'var(--muted-2)' }}>{v.time}</span>
            </span>
          </span>
          <span style={{ font: '400 13px/1.5 var(--sans)', color: 'var(--muted)' }}>{v.text}</span>
          <span className="flex flex-wrap items-center gap-2">
            <VoicemailPlay id={v.id} hasRecording={v.hasRecording} />
            <Button tone="ghost" onClick={v.callBack} style={{ padding: '7px 11px', font: '600 11.5px/1 var(--sans)' }}>
              <Icon name="phone" size={12} />
              Call back
            </Button>
            {v.clear ? (
              <Button tone="ghost" onClick={v.clear} title="Clear this voicemail" style={{ padding: '7px 11px', font: '600 11.5px/1 var(--sans)' }}>
                <Icon name="check" size={12} />
                Clear
              </Button>
            ) : null}
          </span>
        </div>
      ))}
      {!wide && shown.map((v, i) => (
        <div key={`${v.name}-${i}`} className="flex flex-col gap-1.5 px-2 py-2.5" style={{ borderBottom: '1px solid var(--line-soft)' }}>
          <div className="flex items-center justify-between gap-2">
            <span className="truncate" style={{ font: '600 12px/1 var(--sans)' }}>{v.name}</span>
            <span style={{ font: '500 11px/1 var(--sans)', color: 'var(--muted-2)' }}>{v.time}</span>
          </div>
          <span style={{ font: '400 11.5px/1.45 var(--sans)', color: 'var(--muted)' }}>{v.text}</span>
          <div className="flex flex-wrap gap-1.5">
            <VoicemailPlay id={v.id} hasRecording={v.hasRecording} />
            <Button tone="ghost" onClick={v.callBack} style={{ padding: '6px 9px', font: '600 10.5px/1 var(--sans)' }}>
              <Icon name="phone" size={11} />
              Call back
            </Button>
            {v.clear ? (
              <Button tone="ghost" onClick={v.clear} title="Clear this voicemail" style={{ padding: '6px 9px', font: '600 10.5px/1 var(--sans)' }}>
                <Icon name="check" size={11} />
                Clear
              </Button>
            ) : null}
          </div>
        </div>
      ))}
    </>
  );
}

/**
 * A call with no softphone leg yet (the demo, or the moment before Talkr
 * connects). Name, clock, mute and end — not a dial pad.
 */
export function ScriptedCall({ V }: { V: ClozrView }) {
  const name = V.callTarget?.name || 'Call';
  const phone = V.callTarget?.phone || '';
  return (
    <section aria-label="Active call" className="flex flex-col items-center gap-2 px-4 py-6 text-center">
      <span style={{ font: '600 22px/1.2 var(--sans)' }}>{name}</span>
      {phone && phone !== name && <span style={{ font: '400 14px/1.2 var(--sans)', color: 'var(--muted)' }}>{phone}</span>}
      <span style={{ font: '500 13px/1.3 var(--sans)', color: 'var(--muted)', fontVariantNumeric: 'tabular-nums' }}>
        {V.callState === 'wrap' ? 'Call ended' : V.listeningLabel}
      </span>
      {V.callState === 'live' && (
        <div className="mt-3 flex gap-2">
          <Button tone="ghost" onClick={V.toggleMute}>{V.muted ? 'Unmute' : 'Mute'}</Button>
          <Button tone="red" onClick={V.endCall}>End</Button>
        </div>
      )}
    </section>
  );
}

/** Talkr's call-notes card, plus CLOZR's disposition chips and the record note. */
export function NotesCard({ V }: { V: ClozrView }) {
  const { notes, setNotes, callState } = useSoftphone();
  return (
    <Card className="flex flex-col gap-2.5">
      <Eyebrow>Call notes</Eyebrow>
      <textarea
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
        placeholder="Asking price, timeline, condition…"
        data-hotkey="r"
        aria-keyshortcuts="R"
        aria-label="Call notes"
        className="min-h-24 resize-none outline-none"
        style={{ border: '1px solid var(--line)', borderRadius: 'var(--r-btn)', padding: '10px 12px', font: '400 12.5px/1.5 var(--sans)' }}
      />
      <div className="flex flex-wrap gap-1.5">
        {['motivated', 'callback after 5pm local', 'decision maker'].map((tag) => (
          <Button key={tag} tone="ghost" style={{ padding: '7px 10px', font: '600 11px/1 var(--sans)' }} onClick={() => setNotes((n) => `${n} [${tag}]`.trim())}>
            + {tag}
          </Button>
        ))}
      </div>
      {callState !== 'idle' && (
        <div className="flex flex-col gap-1.5 pt-1" style={{ borderTop: '1px solid var(--line-soft)' }}>
          {/* A seller's call is logged once, by its outcome in the wrap-up; the chips are for everyone else. */}
          {!V.outcomeTarget && <Eyebrow className="pt-1.5">Disposition</Eyebrow>}
          <div className="flex flex-wrap gap-1.5">
            {!V.outcomeTarget && V.dispositions.map((d) => (
              <Button key={d.label} tone="ghost" onClick={d.go} style={{ padding: '7px 10px', font: '600 11px/1 var(--sans)' }}>
                {d.label}
              </Button>
            ))}
            <Button tone="quiet" onClick={V.addCallNote} style={{ padding: '7px 10px', font: '600 11px/1 var(--sans)' }}>
              <Icon name="plus" size={12} />
              Add note to record
            </Button>
          </div>
        </div>
      )}
      <CallSuggestions V={V} />
      <p style={{ font: '400 10.5px/1.4 var(--sans)', color: 'var(--muted-2)' }}>
        Saved to the record as a call note when the call ends.
      </p>
    </Card>
  );
}

/**
 * What the call said the record should change: tasks, notes, a stage, an
 * appointment, read from the transcript once the call ends (the same engine the
 * text thread's Suggested updates use). Sellers only: record-suggest reads and
 * writes the seller record.
 */
function CallSuggestions({ V }: { V: ClozrView }) {
  const me = useSession().user?.id ?? null;
  const target = V.outcomeTarget;
  const workspaceId = V.liveIds?.workspaceId ?? null;
  const sellerId = target ? dbId(target.pid) : null;
  const ended = V.callState === 'wrap';
  const transcript = V.transcript.map((l) => `${l.who}: ${l.text}`).join('\n');
  const key = `${sellerId}:${V.transcript.length}`;
  const [res, setRes] = useState<{ key: string; error: string | null; items: Suggestion[] | null }>({ key: '', error: null, items: null });
  useEffect(() => {
    if (!ended || !workspaceId || !sellerId || !transcript.trim()) return;
    let alive = true;
    suggestForCall(workspaceId, sellerId, transcript).then((r) => {
      if (alive) setRes(r.ok ? { key, error: null, items: r.suggestions } : { key, error: r.message, items: null });
    });
    return () => { alive = false; };
  }, [ended, workspaceId, sellerId, transcript, key]);
  if (!ended || !workspaceId || !sellerId || !transcript.trim()) return null;
  const state = res.key === key ? { loading: false, ...res } : { loading: true, error: null, items: null };
  if (state.items && !state.items.length) return null;
  return (
    <div className="flex flex-col gap-1.5 pt-1" style={{ borderTop: '1px solid var(--line-soft)' }}>
      <Eyebrow className="pt-1.5">Suggested updates</Eyebrow>
      <SuggestionList workspaceId={workspaceId} sellerId={sellerId} me={me} canWrite={V.liveIds?.canWrite ?? false} state={state} onToast={V.showToast} onChanged={V.reloadCrm} />
    </div>
  );
}

/** CLOZR's live transcript and seller intelligence, in Talkr cards. */
/** `part`: the transcript alone or the intelligence alone, for a page that puts other cards between them. */
export function LiveCallCard({ V, part = 'both' }: { V: ClozrView; part?: 'both' | 'transcript' | 'intel' }) {
  const listening = V.listeningLabel.startsWith('●') && V.listeningLabel !== '● connecting';
  const tail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tail.current?.scrollTo({ top: tail.current.scrollHeight });
  }, [V.transcript.length]);
  return (
    <>
      {part !== 'intel' && <Card className="flex flex-col gap-2.5" padded={false}>
        <div className="flex items-center justify-between px-4 pt-3.5">
          <Eyebrow>Live transcript</Eyebrow>
          <span style={{ font: '600 11px/1 var(--sans)', color: listening ? 'var(--green)' : 'var(--muted-2)' }}>
            {V.listeningLabel}
          </span>
        </div>
        <div ref={tail} className="flex max-h-64 flex-col gap-2.5 overflow-auto px-4 pb-4">
          {V.transcript.length === 0 && (
            <p className="flex items-center gap-2" style={{ font: '400 13.5px/1.5 var(--sans)', color: 'var(--muted)' }}>
              {listening ? <ThinkingOrb state="listening" size={20} aria-hidden /> : null}
              The conversation appears here as it happens.
            </p>
          )}
          {V.transcript.map((l, i) => (
            <div key={i}>
              <span style={{ font: '600 13px/1 var(--sans)', color: l.color === '#0A8560' ? 'var(--accent)' : 'var(--text)' }}>
                {l.who}
              </span>
              <p style={{ font: '400 14px/1.5 var(--sans)', marginTop: 4 }}>{l.text}</p>
            </div>
          ))}
        </div>
      </Card>}
      {part !== 'transcript' && <Card className="flex flex-col gap-2.5">
        <div className="flex items-center gap-2">
          <span style={{ width: 6, height: 6, background: 'var(--accent)', animation: 'bluepulse 2.4s ease-in-out infinite' }} aria-hidden />
          <Eyebrow>Seller intelligence</Eyebrow>
        </div>
        <div className="flex flex-col">
          {V.liveIntel.map((f) => (
            <div key={f.k} className="grid gap-2 py-1.5" style={{ gridTemplateColumns: '112px 1fr', borderBottom: '1px solid var(--line-soft)' }}>
              <span style={{ font: '500 11.5px/1.35 var(--sans)', color: 'var(--muted)' }}>{f.k}</span>
              <span style={{ font: '600 12px/1.35 var(--sans)' }}>{f.v}</span>
            </div>
          ))}
        </div>
        <div className="relative overflow-hidden p-3.5" style={{ borderRadius: 'var(--r-md)', background: 'var(--ink-fill, var(--ink))', color: 'var(--on-dark, #fff)' }}>
          <div className="relative flex flex-col gap-1.5">
            <Eyebrow>Suggested response</Eyebrow>
            <span style={{ font: '500 13px/1.5 var(--sans)' }}>{V.suggestedResponse}</span>
          </div>
        </div>
        <div className="flex flex-col gap-1">
          <Eyebrow>Next best question</Eyebrow>
          <span style={{ font: '600 12.5px/1.45 var(--sans)' }}>{V.nextBestQuestion}</span>
        </div>
        <div className="flex flex-col gap-1">
          <Eyebrow>AI coaching</Eyebrow>
          <span style={{ font: '400 12px/1.5 var(--sans)', color: 'var(--muted)' }}>{V.aiCoaching}</span>
        </div>
      </Card>}
    </>
  );
}

/** What the wrap-up spot takes; the hosts still pass their layout bits. */
type WrapUpProps = {
  V: ClozrView;
  stickyFooter?: boolean;
  mobile?: boolean;
  onNext?: () => void;
  onOpenRecord?: () => void;
};

/**
 * Where the post-call picker was. There is nothing to pick any more: the call
 * logs itself (components/talkr/AutoWrapUp, mounted in the shell) and this
 * card says so for the second or two that takes.
 */
export function WrapUpCard({ V, onOpenRecord }: WrapUpProps) {
  return (
    <Card className="flex flex-col gap-2" data-testid="wrap-auto">
      <div className="flex items-start gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span style={{ font: '700 15px/1.2 var(--sans)', letterSpacing: '-0.01em' }}>Call ended · {V.callTarget.name}</span>
          <span role="status" style={{ font: '500 11.5px/1.4 var(--sans)', color: 'var(--muted)' }}>{V.wrapStatusLine} · logging how it went</span>
        </div>
        {V.callRecord && (
          <Button tone="ghost" onClick={onOpenRecord ?? V.callRecord.open} style={{ padding: '7px 10px', font: '600 11.5px/1 var(--sans)' }}>
            Open record
            <Icon name="chevron-right" size={12} />
          </Button>
        )}
      </div>
      <p style={{ font: '400 12.5px/1.55 var(--sans)' }}>{V.summaryText}</p>
    </Card>
  );
}

type WrapEdits = Parameters<ClozrView['acceptWrap']>[0];

/**
 * What the call summary drew from the call, for the rep to correct before it
 * is written: the desk and phone wrap-ups (`talkr`, inside a Talkr panel) and
 * Today's "From this call" (`plain`, in CLOZR's own styles).
 */
export function WrapFieldsCard({
  V,
  edits,
  setEdits,
  mobile = false,
  variant = 'talkr',
}: {
  V: ClozrView;
  edits: WrapEdits;
  setEdits: (next: (prev: WrapEdits) => WrapEdits) => void;
  mobile?: boolean;
  variant?: 'talkr' | 'plain';
}) {
  const plain = variant === 'plain';
  const rows = V.wrapFields.map((f) => (
    <label key={f.key} className="grid gap-2 py-1.5" style={{ gridTemplateColumns: plain ? '132px 1fr' : '120px 1fr', borderBottom: plain ? '1px solid var(--divider-2, #f0f0f1)' : '1px solid var(--line-soft)' }}>
      <span style={plain ? { fontSize: 13, fontWeight: 500, lineHeight: 1.45, color: 'var(--muted, #52525b)' } : { font: '500 11.5px/1.35 var(--sans)', color: 'var(--muted)' }}>{f.k}</span>
      {/* A one-row textarea that grows with its text, so a long value
          wraps the way the plain text did instead of scrolling out of sight. */}
      <textarea
        className="dc24 w-full min-w-0"
        // field-sizing grows it in Chromium; elsewhere, size it from the text.
        rows={Math.max(1, Math.ceil(String(edits[f.key] ?? f.v ?? '').length / 42))}
        value={edits[f.key] ?? f.v}
        onChange={(e) => setEdits((prev) => ({ ...prev, [f.key]: e.target.value }))}
        placeholder="—"
        style={{
          ...(plain ? { fontSize: 13, fontWeight: 500, lineHeight: 1.45, fontFamily: 'inherit' } : { font: mobile ? '500 16px/1.35 var(--sans)' : '500 12px/1.35 var(--sans)' }),
          outline: 0, borderRadius: 5, border: 0, background: 'transparent', padding: 0, color: 'inherit', resize: 'none', fieldSizing: 'content',
        }}
      />
    </label>
  ));
  if (plain) {
    return (
      <div style={{ background: 'var(--surface, #ffffff)', border: '1px solid var(--divider, #e4e4e7)', borderRadius: 10, padding: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
        <h3 style={{ margin: '0 0 4px', fontSize: 12, fontWeight: 600, color: 'var(--muted, #52525b)' }}>From this call</h3>
        {rows}
      </div>
    );
  }
  return (
    <Card className="flex flex-col gap-1">
      <Eyebrow className="pb-1">Updated CRM fields</Eyebrow>
      {rows}
    </Card>
  );
}

/** Play a voicemail in the same smart player the inbox's Calls tab uses. */
function VoicemailPlay({ id, hasRecording }: { id: string | null; hasRecording: boolean }) {
  const [open, setOpen] = useState(false);
  if (!id || !hasRecording) return <span style={{ font: '400 11px/1.4 var(--sans)', color: 'var(--muted)', alignSelf: 'center' }}>No recording</span>;
  if (open) return <div style={{ flexBasis: '100%', width: '100%', minWidth: 0, order: 9 }}><TalkrCallRecording talkrCallId={id} autoPlay /></div>;
  return (
    <Button tone="ghost" onClick={() => setOpen(true)} style={{ padding: '6px 9px', font: '600 10.5px/1 var(--sans)' }}>
      <Icon name="play" size={11} />
      Play
    </Button>
  );
}
