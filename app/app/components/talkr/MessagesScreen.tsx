'use client';

/**
 * SMS inbox (design 1c): conversation list, thread, templates and attachments.
 * The thread is iMessage-accurate — bubbles with tails, delivery receipts,
 * typing dots — because that is the vocabulary every seller already reads.
 *
 * The list is not just a list of numbers any more. Every row carries who the
 * person is (seller, buyer, title, vendor), how hot they are, what the contact
 * status is, their tags and the rep who owns them, in the same colours the
 * Contacts table uses — a rep should be able to tell a hot seller from a title
 * company without opening the thread. The filter bar above it is URL-backed,
 * so a view survives a refresh and can be handed to a teammate.
 *
 * The composer picks which org number the text goes out from, renders merge
 * fields before anything leaves (docs/sms.md §6 merge grammar), counts segments
 * the way a carrier does — an emoji makes it UCS-2 at 70 characters — and can
 * insert emoji without pulling in a picker dependency.
 *
 * Endpoints, SSE stream, suppression and quiet-hours refusals are unchanged.
 *
 * CLOZR port of A:\talkr\apps\web\app\(app)\messages\page.tsx. Verbatim,
 * except the seams: the filters and the open thread live in component state
 * instead of the URL (CLOZR is one shell that does not route per screen),
 * `authed` / `placeCall` come in as props instead of from Talkr's softphone
 * context, and Talkr's `next/link` contact links are plain anchors into the
 * Talkr web app.
 */

import { type MsgFocus, flashMessage, pickSmsFocus } from '@/lib/msg-focus';
import { lineText, useLineNames } from '@/lib/line-names';
import { isAiLine } from '@/lib/caller-spin';
import { fromLine, recordSentText, sentTextRow } from '@/lib/sms-record';
import { UserAvatar } from '@/components/UserAvatar';
import { everyWhileVisible } from '@/lib/visible-timer';
import { useSession } from '@/lib/session';
import { talkrTemplatesFor } from '@/lib/message-templates';
import { replyLine, textsAsSelf } from '@/lib/thread-line';
import { type InboxState, pinnedFirst, smsFolderItem, smsKey, smsLastInboundAt, useLastInboundTexts } from '@/lib/inbox-state';
import { type Folder, folderCounts, inFolder, matchesInboxName, matchesInboxSearch } from '@/lib/inbox-folders';
import type { Scheduled, ScheduledRow } from '@/lib/use-scheduled';
import { ScheduledBubble, SendLater } from '@/app/components/inbox/SendLater';
import { slopFindings, slopReport } from '@/supabase/functions/_shared/no-ai-slop';
import { draftFor, keepDraft } from '@/lib/compose-drafts';
import { Fragment, memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ApiError,
  api,
  CONTACT_STATUSES,
  CONTACT_TYPES,
  CONVERSATION_SORTS,
  TEMPERATURES,
  type ContactDto,
  type ContactStatus,
  type ContactType,
  type ConversationDto,
  type ConversationListDto,
  type ConversationListQuery,
  type ConversationSort,
  type MeDto,
  type MessageDto,
  type MessagePreviewInput,
  type MessageTemplateDto,
  type TeamMemberDto,
  type Temperature,
  talkrWebUrl,
} from '@/lib/talkr-web/api';
import { TopBar } from './TopBar';
import { type DeskBar, InboxBar } from './InboxBar';
import { type ActiveChip, BarInput, FilterGroup, SegCounts } from '@/components/ds/FilterBar';
import { Icon } from './Icon';
import { Button, Eyebrow, FIELD, Select } from './ui';
import { AddContactButton, useIsKnownNumber } from './AddContact';
import { NotHere, NotHereLink, ThreadName } from '@/app/components/inbox/Elsewhere';
import { Bubble, SmsReceiptLine, TimeSeparator, TypingBubble, needsStamp } from './Bubble';
import { MmsImage, type PendingAttachment, PendingAttachments, blobToBase64, shrinkImage } from './MmsAttachments';
import { GifButton } from './GifPicker';
import { MMS_ACCEPT, MMS_MAX_BYTES, MMS_MAX_FILES, kindFromType } from '@/lib/mms';
import { SmsSuggestions } from '@/app/components/record/SmsSuggestions';
import type { Recipient } from '@/lib/sms';
import {
  FilterChip,
  STATUS_LABEL,
  StatusMark,
  TEMP_LABEL,
  TYPE_LABEL,
  TagChip,
  TempDot,
  TemperatureBadge,
  TypeBadge,
  firstNonGsmChar,
  smsSegments,
} from './contacts';
import {
  MESSAGE_MERGE_FIELDS,
  MergeChips,
  MergePreview,
  TemplateManager,
  canManageTemplates,
  hasMergeFields,
  isActive,
  useMessagePreview,
} from './MessageTemplates';
import { MergeFieldHelp, MergeTextArea } from './MergeField';
import { EmojiButton, insertAtCaret } from './EmojiPicker';
import { formatPhone, toE164, tzTime, zoneForNumber } from '@/lib/talkr-web/time';
import { type TalkrEvent, eventFacts, messageFromEvent, onTalkrEvent, useTalkrEvents, withEventMessage } from '@/lib/talkr-events';
import { type InboxScope, loadOwnerConversations, scopeKey, viewingOther, withUnread } from '@/app/components/inbox/ownerInbox';
import { useLinkViews } from '@/app/components/inbox/receipts';
import { UNASSIGNED, eventTouches, linesFor } from '@/lib/inbox-owner';
import { TalkrMark } from '@/app/components/brand/TalkrMark';
import { smsPending, smsReceipt } from '@/lib/sms-receipt';
import { carrierCheck, carrierReport } from '@/lib/carrier-safe';
import { type BlastTag, blastedAbout } from '@/lib/inbox-blast-tags';
import { useBlastTags } from '@/lib/use-blast-tags';
import { BlastChip, ProspectChip } from '@/app/components/inbox/BlastChips';

// A phone screen: the composer is one line there (iMessage), however wide the pane.
const PHONE_MQ = '(max-width: 767px)';
const onPhoneChange = (cb: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia(PHONE_MQ);
  mq.addEventListener('change', cb);
  return () => mq.removeEventListener('change', cb);
};
const isPhoneNow = () => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_MQ).matches;

// What the carrier reported (lib/sms-receipt), drawn as iPhone does under the
// last text sent. Plain SMS has no read receipts: "Read" shows only when Talkr
// reports status `read` (iMessage, RCS).

/** Still on its way: the bubble is drawn faded until the carrier takes it. */
const PENDING_STATUSES = new Set(['queued', 'sending']);

/** Nothing reached the handset: the one thing a row must never hide. */
const FAILED_STATUSES = new Set(['failed', 'undelivered']);

/** One screen of threads; "Load more" widens the window rather than paging. */
const PAGE_SIZE = 40;

/**
 * The inbox row's second line: what was last said. An MMS with no text still
 * has to say something, or the row reads as an empty conversation.
 */
function preview(last: ConversationDto['last_message']): string {
  if (!last) return 'No messages yet';
  const body = last.body.trim();
  if (body) return body;
  if (last.media_count > 0) {
    return last.media_count === 1 ? 'Photo' : `${last.media_count} photos`;
  }
  return '';
}

// MMS attachments (limits, shrink, upload, the preview row and the photo in a
// bubble) are shared with the dialer's text card: lib/mms and ./MmsAttachments.

/** Same number, one key: "+15125550134", "15125550134" and "(512) 555-0134" all match. */
function numberKey(n: string): string {
  return n.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
}

/**
 * Who is the number in the "To" field of a brand-new thread? There is no
 * conversation row to read a name off yet, so it is looked up — and when
 * nobody owns it, saving it is one click away.
 */
function NewNumberIdentity({ number }: { number: string }) {
  const [settled, setSettled] = useState(number);
  useEffect(() => {
    const t = setTimeout(() => setSettled(number), 400);
    return () => clearTimeout(t);
  }, [number]);
  const { contact, loading, remember } = useIsKnownNumber(settled);

  if (settled.replace(/\D/g, '').length < 10 || loading) return null;
  if (contact) {
    return (
      <a
        href={talkrWebUrl(`/contacts/${contact.id}`)}
        target="_blank"
        rel="noreferrer"
        className="shrink-0 truncate"
        style={{ font: '600 11.5px/1 var(--sans)', color: 'var(--accent)' }}
      >
        {contact.display_name}
      </a>
    );
  }
  return (
    <AddContactButton phone={settled} labelClassName="max-sm:sr-only" onCreated={(c) => remember(c)} />
  );
}

// Built once: toLocaleTimeString with options builds a formatter on every call, and a list is 200 rows.
const ROW_TIME = new Intl.DateTimeFormat([], { hour: 'numeric', minute: '2-digit' });
const ROW_DAY = new Intl.DateTimeFormat([], { month: 'short', day: 'numeric' });
function timeShort(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Invalid Date';
  const today = new Date().toDateString() === d.toDateString();
  return (today ? ROW_TIME : ROW_DAY).format(d);
}

/** The composer grows with its text in CSS (field-sizing) where the browser can; elsewhere it is measured in script. */
const FIELD_SIZING = typeof CSS !== 'undefined' && CSS.supports('field-sizing', 'content');

/* ── URL filters ──────────────────────────────────────────────────────────── */

/** The contact type segments over the dialer's conversation list. */
const TYPE_PLURAL: Record<ContactType, string> = { seller: 'Sellers', buyer: 'Buyers', title: 'Title', company: 'Companies', vendor: 'Vendors', other: 'Other' };

const SORT_LABEL: Record<ConversationSort, string> = {
  recent: 'Newest first',
  oldest: 'Oldest first',
  unread: 'Unread first',
  temperature: 'Hottest first',
};

type RangePreset = 'all' | 'today' | '7d' | '30d' | 'custom';

interface Filters {
  q: string;
  type: ContactType | null;
  temp: Temperature | null;
  status: ContactStatus | null;
  tag: string;
  /** CLOZR only: matched record's address or Talkr's lead city/state. Never sent to Talkr. */
  address: string;
  user: string;
  unread: boolean;
  /**
   * YYYY-MM-DD, inclusive, in the rep's own day. The end of the range rides in
   * the URL as `until`, not `to`: `?to=<E.164>` is how Contacts' "Text" action
   * has always addressed a new thread, and a date filter must not eat it.
   */
  from: string;
  to: string;
  sort: ConversationSort;
  /** Org line (Talkr number_id): only threads on that sending number. */
  line: string;
}

function pick<T extends string>(list: readonly T[], value: string | null): T | null {
  return list.find((x) => x === value) ?? null;
}

function readFilters(p: URLSearchParams): Filters {
  return {
    q: p.get('q')?.trim() ?? '',
    type: pick(CONTACT_TYPES, p.get('type')),
    temp: pick(TEMPERATURES, p.get('temp')),
    status: pick(CONTACT_STATUSES, p.get('status')),
    tag: p.get('tag')?.trim() ?? '',
    address: p.get('address')?.trim() ?? '',
    user: p.get('user')?.trim() ?? '',
    unread: p.get('unread') === 'true',
    from: p.get('from')?.trim() ?? '',
    to: p.get('until')?.trim() ?? '',
    sort: pick(CONVERSATION_SORTS, p.get('sort')) ?? 'recent',
    line: p.get('line')?.trim() ?? '',
  };
}

function toQuery(f: Filters): ConversationListQuery {
  return {
    q: f.q || undefined,
    type: f.type ?? undefined,
    temperature: f.temp ?? undefined,
    status: f.status ?? undefined,
    tag: f.tag || undefined,
    user_id: f.user || undefined,
    unread: f.unread || undefined,
    from: f.from || undefined,
    to: f.to || undefined,
    number_id: f.line || undefined,
    sort: f.sort,
  };
}

/** How many filters are on — the count on the "Filters" toggle. Sort is not one. */
function filterCount(f: Filters): number {
  return [f.q, f.type, f.temp, f.status, f.tag, f.address, f.user, f.line || null, f.unread || null, f.from || f.to ? 'range' : null].filter(
    Boolean,
  ).length;
}

/** YYYY-MM-DD, `back` days ago, in the rep's own zone (not UTC). */
function dayString(back = 0): string {
  const d = new Date();
  d.setDate(d.getDate() - back);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const RANGES: Array<{ value: RangePreset; label: string; back: number | null }> = [
  { value: 'all', label: 'Any time', back: null },
  { value: 'today', label: 'Today', back: 0 },
  { value: '7d', label: 'Last 7 days', back: 6 },
  { value: '30d', label: 'Last 30 days', back: 29 },
];

function presetFor(f: Filters): RangePreset {
  if (!f.from && !f.to) return 'all';
  const today = dayString(0);
  for (const r of RANGES) {
    if (r.back === null) continue;
    if (f.from === dayString(r.back) && f.to === today) return r.value;
  }
  return 'custom';
}

/* ── Page ─────────────────────────────────────────────────────────────────── */

export interface MessagesScreenProps {
  /** Talkr knows this rep — in CLOZR, the phone's status is `ok`. */
  authed: boolean;
  /** The title bar's heading level: 2 when the inbox is drawn inside another screen. */
  titleLevel?: 1 | 2;
  /** Dial an E.164 number; CLOZR routes it through its floating dialer. */
  placeCall: (e164: string) => void;
  /** The header's "New call" button; CLOZR opens the dialer. */
  onNewCall?: () => void;
  /**
   * Open this E.164 on mount — what `?to=` did on talkr.example.com when a
   * Contacts "Text" action landed here. Its thread when one exists, otherwise
   * a fresh composer addressed to it.
   */
  to?: string | null;
  /** CLOZR: with `to`, the text a reply notification is about: scrolled to and flashed once it is in the thread (lib/msg-focus). */
  focus?: MsgFocus | null;
  /** CLOZR: the seller or buyer record behind an E.164, when there is one. */
  recordFor?: (e164: string) => ClozrRecord | null;
  /** CLOZR: this rep's pins and clears (lib/inbox-state, migration 154). */
  inbox?: InboxState;
  /** CLOZR: bumped by the Inbox's "New text": open a blank composer (a known number then opens its thread). */
  startNew?: number;
  /** CLOZR: the thread to open on mount when no `to` is given — the one open when the rep last left the Inbox. */
  conversation?: string | null;
  /** CLOZR: told which thread is open (and its number) whenever that changes, so the Inbox can remember it. */
  onOpen?: (id: string | null, theirNumber: string | null) => void;
  /** CLOZR: the open thread's texts each time they are read, for the All tab's suggested label beside this thread. */
  onThread?: (messages: MessageDto[]) => void;
  /**
   * CLOZR: the rep opened a thread to read it (a click, a hand-off from the
   * bell). Landing on the newest thread or coming back to the last one is not
   * reading it, so it stays unread here, on Talkr and in the bell.
   */
  onRead?: (theirNumber: string) => void;
  /**
   * CLOZR: whose inbox the list is (app/components/inbox/ownerInbox): the
   * rep's own threads by default, or one teammate's. Null: Talkr's own list.
   */
  scope?: InboxScope | null;
  /** CLOZR: the workspace, for "Viewed" on a text whose CLOZR link was opened. Null on sample data. */
  receiptsWorkspace?: number | null;
  /** CLOZR: beside the header's title: whose inbox this is. */
  titleSlot?: ReactNode;
  /** CLOZR: rendered in the header bar — the inbox's channel tabs and buttons. */
  headerSlot?: ReactNode;
  /** CLOZR: a signed-in workspace, for the record suggestions under a seller's thread. Null in the demo. */
  live?: { workspaceId: number; canWrite: boolean; me: string | null; toast: (msg: string) => void; reload: () => void } | null;
  /** CLOZR: a teammate's name and photo by their Talkr user id, for the sender line over each outbound run. */
  senders?: (talkrUserId: string) => { name: string; avatar: string | null } | null;
  /** CLOZR: the organization a text goes out as ("Acme Homes"), on the sender line. */
  orgName?: string | null;
  /** CLOZR: its own template picker, opened from the composer's tray; `insert` replaces the draft with the rendered text. */
  /**
   * The other party is typing: the left-side dots. Nothing sets it today —
   * SMS carries no typing signal.
   * ponytail: always false until RCS typing events exist; wire them here.
   */
  typing?: boolean;
  /** CLOZR: the workspace's scheduled texts (lib/use-scheduled): Send later in the composer, pending bubbles in the thread. */
  scheduled?: Scheduled | null;
  /** CLOZR: the Inbox's folder rail on this tab (lib/inbox-folders): the folder in force, the rail to draw beside the threads, and the counts back up. */
  folder?: Folder;
  rail?: React.ReactNode;
  /** CLOZR: the dialer's inbox pane: one command bar, folder chips and a Filters panel in place of the title bar, the tabs and the rail (InboxBar). */
  desk?: DeskBar | null;
  /** One pane at a time (list, or the open thread) whatever the viewport: the inbox beside the dialer is half a column wide. */
  onePane?: boolean;
  /** One pane, but the composer starts as one line and grows (the Dialer console). */
  oneLine?: boolean;
  /** The dialer: only the thread for `to` (no header, no list, no way back to one). Pass with `onePane`. */
  threadOnly?: boolean;
  railOne?: boolean;
  onFolderCounts?: (counts: Record<Folder, number>) => void;
  /**
   * CLOZR: deal blast labels on each row (lib/use-blast-tags) and the Deal
   * blasted filter: `deal` narrows the list (and the rail's counts) to people
   * that deal's blast reached.
   */
  blast?: { workspace: number | null; demo: boolean; deal: number | null; dealName: string | null; onClear: () => void } | null;
  clozrTemplates?: (ctx: { record: ClozrRecord | null; name: string | null; phone: string | null; insert: (text: string) => void; close: () => void }) => ReactNode;
}

export interface ClozrRecord {
  kind: 'seller' | 'buyer';
  name: string;
  address: string;
  stage: string;
  open: () => void;
  /** The database id, when the resolver knows it. */
  id?: number;
  /** Merge-field values for this person (lib/sms fieldsFor). */
  recipient?: Recipient;
  /** Lead score 0–100 (lib/heat.ts bands), null when nothing has scored them. */
  score?: number | null;
  /** The assigned rep's name. */
  rep?: string | null;
}

export function MessagesScreen({ authed, placeCall, onNewCall, to: initialTo = null, focus = null, recordFor, headerSlot, live = null, typing = false, scheduled = null, clozrTemplates, inbox, startNew = 0, conversation: initialConversation = null, onOpen, onThread, onRead, scope = null, receiptsWorkspace = null, titleSlot, senders, orgName = null, folder = 'all', rail = null, desk = null, railOne = false, onePane = false, oneLine = false, threadOnly = false, onFolderCounts, titleLevel = 1, blast = null }: MessagesScreenProps) {
  // On talkr.example.com the filters and the open thread ride in the URL so a
  // view survives a refresh and can be handed to a teammate. CLOZR is one
  // shell that does not route per screen, so the same query string lives in
  // state here and everything below reads and writes it exactly as before.
  // CLOZR: coming back to the Inbox reopens the thread that was open (a `to` wins).
  const [paramsString, setParamsString] = useState(() => (!initialTo && initialConversation ? new URLSearchParams({ conversation: initialConversation }).toString() : ''));
  const searchParams = useMemo(() => new URLSearchParams(paramsString), [paramsString]);

  const filters = useMemo(() => readFilters(new URLSearchParams(paramsString)), [paramsString]);
  // Serialized so that selecting a thread (which also lives in the URL) does
  // not look like a new query and re-fetch the whole list.
  const queryKey = useMemo(() => JSON.stringify(toQuery(filters)), [filters]);
  const query = useMemo(() => JSON.parse(queryKey) as ConversationListQuery, [queryKey]);

  const [conversations, setConversations] = useState<ConversationDto[]>([]);
  const recentForSearch = useRef<ConversationDto[]>([]);
  const conversationRead = useRef(0);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState<ConversationListDto['counts'] | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState<string | null>(null);
  const [pages, setPages] = useState(1);
  const [messages, setMessages] = useState<MessageDto[]>([]);
  const [templates, setTemplates] = useState<MessageTemplateDto[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(true);
  const [templateId, setTemplateId] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newNumber, setNewNumber] = useState('');
  const [now, setNow] = useState<number | null>(null);
  const [me, setMe] = useState<MeDto | null>(null);
  // Whose each line is, for the From picker (lib/line-names).
  useLineNames();
  const [team, setTeam] = useState<TeamMemberDto[]>([]);
  const [fromId, setFromId] = useState('');
  // A phone shows the list or the thread, never both; a desk shows both and
  // ignores this. Opening a thread flips it, the back arrow flips it back.
  const [listOpenState, setListOpen] = useState(!threadOnly);
  const listOpen = listOpenState && !threadOnly;
  // Templates stay hidden until picked from the "+" tray: then a third column
  // on a wide screen, a sheet above the composer below that.
  const [templatesOpen, setTemplatesOpen] = useState(false);
  // The composer's "+" tray (attach, emoji, merge fields, templates) and CLOZR's picker above it.
  const [trayOpen, setTrayOpen] = useState(false);
  const [clozrPickerOpen, setClozrPickerOpen] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(() => filterCount(filters) > 0);
  // "Custom…" is a mode, not a range: a hand-picked week can happen to be the
  // last seven days, and the two date fields must not vanish when it does.
  const [customRange, setCustomRange] = useState(false);
  const [attachments, setAttachments] = useState<PendingAttachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerRef = useRef<HTMLTextAreaElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  // Numbers saved as contacts from this page, by number. The conversation list
  // is re-fetched on every inbound event and the server may not have re-linked
  // the thread yet, so the name we just gave a number is kept here as well.
  const [namedNumbers, setNamedNumbers] = useState<Record<string, string>>({});

  const selectedId = searchParams.get('conversation');
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  // CLOZR: a draft per thread (lib/compose-drafts). One shared box sent what
  // was typed to Kara — or a template merged with Kara's fields — to Ronald
  // the moment his thread was opened. Each thread now shows its own, empty
  // when it has none, and keeps it while the rep is elsewhere. `key` lets a
  // send that finishes after the rep moved on clear the thread it went to.
  const draftKeyRef = useRef('');
  draftKeyRef.current = 'sms:' + (selectedId ?? 'new');
  const [, bumpDraft] = useState(0);
  const draft = draftFor(draftKeyRef.current).text;
  const setDraft = useCallback((text: string, key?: string) => {
    keepDraft(key ?? draftKeyRef.current, { text });
    bumpDraft((n) => n + 1);
  }, []);
  // The open thread, cached: a filter (or marking it read under `unread=true`)
  // can drop its row from the list while the rep is still reading it.
  const [openThread, setOpenThread] = useState<ConversationDto | null>(null);

  const queryRef = useRef(query);
  queryRef.current = query;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const scopeId = scopeKey(scope);
  const otherInbox = viewingOther(scope);
  const pagesRef = useRef(pages);
  pagesRef.current = pages;

  useEffect(() => {
    setNow(Date.now());
    return everyWhileVisible(() => setNow(Date.now()), 30_000);
  }, []);

  // ── URL state ───────────────────────────────────────────────────────────
  const setParams = useCallback(
    (patch: Record<string, string | null>) => {
      const next = new URLSearchParams(paramsString);
      for (const [k, v] of Object.entries(patch)) {
        if (v) next.set(k, v);
        else next.delete(k);
      }
      setParamsString(next.toString());
    },
    [paramsString],
  );

  const openConversation = useCallback(
    (id: string | null) => {
      // `?to=` is a one-shot address from Contacts' "Text" action; the moment a
      // thread is open it is spent, and leaving it in the URL only confuses a
      // link that gets shared.
      setParams({ conversation: id, to: null });
      setListOpen(false);
      setError(null);
      // A template or CLOZR's picker was chosen for the thread being left.
      setTemplateId('');
      setClozrPickerOpen(false);
    },
    [setParams],
  );

  // Search is typed locally and pushed to the URL 300 ms after the last key.
  // The URL only flows back into the field when it changed elsewhere (back
  // button), so a slow router never clobbers what the rep is still typing.
  const [qInput, setQInput] = useState(filters.q);
  const pushedQ = useRef(filters.q);
  useEffect(() => {
    if (filters.q !== pushedQ.current) {
      pushedQ.current = filters.q;
      setQInput(filters.q);
    }
  }, [filters.q]);
  useEffect(() => {
    const value = qInput.trim();
    if (value === pushedQ.current) return;
    const t = setTimeout(() => {
      pushedQ.current = value;
      setParams({ q: value || null });
    }, 300);
    return () => clearTimeout(t);
  }, [qInput, setParams]);

  // ── Data ────────────────────────────────────────────────────────────────
  /**
   * One loader for both paths. A background refresh (SSE, a send, a read
   * receipt) is `silent`: it keeps the spinner off, keeps whatever the rep has
   * scrolled to, and — because it reads the filters from a ref — never fights
   * the filter state it was queued behind.
   */
  const loadConversations = useCallback((silent = false) => {
    const el = listRef.current;
    const scroll = el?.scrollTop ?? 0;
    // CLOZR: one inbox at a time. Until Talkr says who the rep is, nothing is
    // listed rather than the whole office's threads.
    const owned = scopeRef.current;
    if (owned && owned.owner === 'me' && !owned.me) return Promise.resolve();
    if (!silent) setLoading(true);
    const limit = PAGE_SIZE * pagesRef.current;
    const activeQuery = queryRef.current;
    const read = ++conversationRead.current;
    return (owned ? loadOwnerConversations(owned, activeQuery, limit) : api.listConversations({ ...activeQuery, limit }))
      .then((r) => {
        if (read !== conversationRead.current) return;
        if (!activeQuery.q) recentForSearch.current = r.conversations;
        setConversations(r.conversations);
        setTotal(r.total);
        setCounts(r.counts);
        setListError(null);
        if (silent && el) requestAnimationFrame(() => { el.scrollTop = scroll; });
      })
      .catch((e: unknown) => {
        if (!silent && read === conversationRead.current) setListError(e instanceof Error ? e.message : 'Could not load conversations');
      })
      .finally(() => {
        if (read === conversationRead.current) setLoading(false);
      });
  }, []);

  const reloadTemplates = useCallback(() => {
    setTemplatesLoading(true);
    // Managers need the retired ones too; a rep only ever sees the live list.
    api
      .listMessageTemplates({ include_inactive: canManageTemplates(me?.role) })
      .then((r) => setTemplates(r.templates))
      .catch(() => undefined)
      .finally(() => setTemplatesLoading(false));
  }, [me?.role]);

  const refreshThread = useCallback((id: string) => {
    api
      .listConversationMessages(id)
      .then((r) => setMessages(r.messages))
      .catch(() => setMessages([]));
  }, []);

  /** The name a thread shows: the server's, else one saved here a moment ago. */
  const contactNameFor = useCallback(
    (c: ConversationDto): string | null => c.contact_name ?? namedNumbers[numberKey(c.their_number)] ?? null,
    [namedNumbers],
  );

  /** A number just became somebody: name it everywhere it appears, immediately. */
  const rememberContact = useCallback(
    (number: string, contact: ContactDto) => {
      setNamedNumbers((prev) => ({ ...prev, [numberKey(number)]: contact.display_name }));
      void loadConversations(true);
    },
    [loadConversations],
  );

  useEffect(() => {
    if (!authed) return;
    void loadConversations(false);
  }, [authed, query, pages, loadConversations, scopeId]);

  useEffect(() => {
    if (!authed) return;
    api.getMe().then(setMe).catch(() => undefined);
    api.listTeam().then((r) => setTeam(r.members)).catch(() => setTeam([]));
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    reloadTemplates();
  }, [authed, reloadTemplates]);

  // A new filter view starts at the first page again.
  useEffect(() => setPages(1), [query]);

  // Live updates: the softphone's one stream (lib/talkr-events, docs/sms.md
  // §7), not a socket of this page's own. A burst is one silent re-read.
  const onMessageEvents = useCallback((events: TalkrEvent[]) => {
    // CLOZR: a teammate's text does not re-read this inbox; one that names
    // its owner, one of their lines or a thread on screen does.
    const owned = scopeRef.current;
    const onScreen = new Set(conversationsRef.current.map((c) => c.id));
    const touches = !owned || events.some((e) => eventTouches(eventFacts(e), owned.owner, owned.me, linesFor(owned.owner, owned.me, owned.lines), onScreen, e.type));
    if (touches) void loadConversations(true);
    const current = selectedIdRef.current;
    // A delivery receipt (message.updated) can name only the message, not the
    // thread: one that names no other thread re-reads the open one, so
    // "Sending…" moves on to Sent, Delivered or Read.
    if (current && events.some((e) => {
      const id = eventFacts(e).conversationId;
      return id ? id === current : e.type === 'message.updated';
    })) refreshThread(current);
  }, [loadConversations, refreshThread]);
  useTalkrEvents(authed, ['message.received', 'message.updated', 'conversation.updated'], onMessageEvents);

  // CLOZR: a reply on the open thread draws the moment the stream carries it,
  // without waiting for the re-read above (which then replaces it).
  useEffect(() => {
    if (!authed) return;
    return onTalkrEvent((e) => {
      if (e.type !== 'message.received') return;
      const m = messageFromEvent(e);
      const open = selectedIdRef.current;
      if (!m || m.conversation_id !== open) return;
      setMessages((list) => withEventMessage(list, m, open, (x): MessageDto => ({
        ...x, error_code: null, failure_class: 'none', is_auto_reply: false, delivered_at: null, failed_at: null,
      })) as MessageDto[]);
    });
  }, [authed]);

  // A text still on its way is re-read a few times on its own, so its receipt
  // lands even when the stream drops or the event never names the thread.
  // Backs off (4s, 8s, 16s…) and stops after about two minutes.
  const pendingTries = useRef({ id: '', n: 0, len: 0 });
  const awaitingReceipt = !!selectedId && messages.some((m) => m.direction === 'outbound' && PENDING_STATUSES.has(m.status));
  useEffect(() => {
    if (!awaitingReceipt || !selectedId) return;
    const tries = pendingTries.current;
    // A new thread, or a new text in this one, starts the count again.
    if (tries.id !== selectedId || tries.len !== messages.length) { tries.id = selectedId; tries.n = 0; tries.len = messages.length; }
    if (tries.n >= 5) return;
    const t = window.setTimeout(() => { tries.n += 1; refreshThread(selectedId); }, 4000 * 2 ** tries.n);
    return () => window.clearTimeout(t);
  }, [awaitingReceipt, selectedId, messages, refreshThread]);

  // Read means the rep opened it on purpose. Clears Talkr's count, this
  // list's dot and (through onRead) the bell.
  const onReadRef = useRef(onRead);
  onReadRef.current = onRead;
  const seenThread = inbox?.seen;
  const readThread = useCallback((c: ConversationDto) => {
    // CLOZR: looking through a teammate's inbox leaves their unread as it is,
    // on Talkr and in their bell.
    if (viewingOther(scopeRef.current)) return;
    onReadRef.current?.(c.their_number);
    seenThread?.(smsKey(c.their_number));
    recentForSearch.current = recentForSearch.current.map((x) => x.id === c.id ? { ...x, unread_count: 0 } : x);
    if (!c.unread_count) return;
    setConversations((cs) => cs.map((x) => (x.id === c.id ? { ...x, unread_count: 0 } : x)));
    void api.markConversationRead(c.id).then(() => loadConversations(true)).catch(() => undefined);
  }, [loadConversations, seenThread]);

  // The design never shows an empty centre pane — landing on the inbox opens
  // the newest thread. Only on first load, so hitting "New" still clears it.
  const autoSelected = useRef(false);

  // Arriving with ?to=<E.164> (Contacts' "Text" action) opens that number:
  // its thread when one exists, otherwise a fresh composer addressed to it.
  const [pendingTo, setPendingTo] = useState<string | null>(null);
  useEffect(() => {
    const to = initialTo?.trim();
    if (!to) return;
    autoSelected.current = true;
    setPendingTo(to);
    setNewNumber(to);
    setListOpen(false);
  }, [initialTo]);
  useEffect(() => {
    if (!pendingTo || conversations.length === 0) return;
    const existing = conversations.find((c) => c.their_number === pendingTo);
    if (existing) {
      openConversation(existing.id);
      readThread(existing);
      setNewNumber('');
    } else {
      setParams({ to: null });
    }
    setPendingTo(null);
  }, [pendingTo, conversations, openConversation, setParams, readThread]);

  useEffect(() => {
    if (!startNew) return;
    autoSelected.current = true;
    openConversation(null);
    setMessages([]);
    setDraft('', 'sms:new');
    setTemplateId('');
    setListOpen(false);
  }, [startNew, openConversation, setDraft]);

  // A new text to a number that already has a thread (on this page or not,
  // cleared or not) opens that thread, so the history is right there.
  useEffect(() => {
    if (selectedId || !authed) return;
    const e164 = toE164(newNumber);
    if (!e164 || e164.replace(/\D/g, '').length < 11) return;
    const here = conversations.find((c) => c.their_number === e164);
    if (here) { openConversation(here.id); setNewNumber(''); return; }
    let live = true;
    const t = setTimeout(() => {
      // Only this inbox's threads: an org-wide lookup jumped a TC into another
      // rep's thread with the same number and wiped what she typed (2026-11-18).
      const owned = scopeRef.current;
      const q = { q: e164.slice(-10) };
      void (owned ? loadOwnerConversations(owned, q, 10) : api.listConversations({ ...q, limit: 10 })).then((r) => {
        const hit = r.conversations.find((c) => c.their_number === e164);
        if (live && hit) { openConversation(hit.id); setNewNumber(''); }
      }).catch(() => undefined);
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [newNumber, selectedId, authed, conversations, openConversation]);

  useEffect(() => {
    if (autoSelected.current || selectedId || conversations.length === 0 || filterCount(filters) > 0) return;
    autoSelected.current = true;
    openConversation(conversations[0]!.id);
    setListOpen(true);
  }, [conversations, selectedId, filters, openConversation]);

  useEffect(() => {
    if (selectedId) autoSelected.current = true;
  }, [selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setMessages([]);
      setOpenThread(null);
      return;
    }
    refreshThread(selectedId);
  }, [selectedId, refreshThread]);

  // Keep the open thread's header alive even when its row leaves the filtered
  // list. A deep link (/messages?conversation=…) into a filtered view has
  // nothing to read it off, so that one case asks the server unfiltered.
  useEffect(() => {
    if (!selectedId) return;
    const found = conversations.find((c) => c.id === selectedId);
    if (found) {
      setOpenThread(found);
      return;
    }
    if (openThread?.id === selectedId) return;
    let cancelled = false;
    api
      .listConversations({ limit: 200 })
      .then((r) => {
        const match = r.conversations.find((c) => c.id === selectedId) ?? null;
        if (!cancelled && match) setOpenThread(match);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [selectedId, conversations, openThread?.id]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages.length]);

  const phone = useSyncExternalStore(onPhoneChange, isPhoneNow, () => false);
  // Three lines one pane wide on a desk (beside the dialer); one line on a phone.
  const tallBox = onePane && !phone && !oneLine;
  // The composer grows with the draft (a template is three lines) and stops at
  // five, so a long one scrolls instead of eating the thread.
  // Measuring it laid the whole thread out twice on every key, so it runs only without field-sizing.
  useEffect(() => {
    const el = composerRef.current;
    if (!el || FIELD_SIZING) return;
    el.style.height = 'auto';
    // Measured while hidden (a thread still loading) it reads 0; leave it to rows then.
    if (el.scrollHeight) el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [draft, tallBox]);

  const selected = openThread && openThread.id === selectedId ? openThread : null;
  // A reply notification's text: once it is in the open thread, to the middle and a brief flash.
  // After the scroll to the bottom above; once per focus.
  const focused = useRef<MsgFocus | null>(null);
  const focusThread = selected?.their_number === initialTo ? selected?.id : null;
  useEffect(() => {
    if (!focus || focused.current === focus || !focusThread) return;
    const hit = pickSmsFocus(messages, focus);
    if (!hit) return;
    focused.current = focus;
    requestAnimationFrame(() => flashMessage(hit.id));
  }, [focus, focusThread, messages]);
  const selectedName = selected ? contactNameFor(selected) : null;
  const selectedNumber = selected?.their_number ?? null;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  useEffect(() => { onOpenRef.current?.(selectedId, selectedNumber); }, [selectedId, selectedNumber]);
  const onThreadRef = useRef(onThread);
  onThreadRef.current = onThread;
  useEffect(() => { onThreadRef.current?.(messages); }, [messages]);
  const selectedTemplate = templates.find((t) => t.id === templateId) ?? null;
  const theirZone = selected ? zoneForNumber(selected.their_number) : null;
  const canManage = canManageTemplates(me?.role);
  // Talkr's templates are acquisitions seller scripts: a TC or dispositions member is not offered them.
  const talkrScripts = talkrTemplatesFor(useSession().workspace?.role);
  const pickerTemplates = useMemo(
    () => (!talkrScripts ? [] : canManage ? templates : templates.filter(isActive)),
    [templates, canManage, talkrScripts],
  );

  // The from-number follows the thread: whichever org line is already carrying
  // it, or the rep's default on a brand-new one. The TC is the exception and
  // texts on her own line (lib/thread-line). A manual pick stands until they
  // open a different thread.
  const ourNumber = selected?.our_number ?? null;
  const sessionWs = useSession().workspace;
  const asSelf = textsAsSelf(sessionWs?.role);
  // The TC (Casey) asked for no AI reply or record suggestions on her threads.
  const aiSuggest = sessionWs?.role !== 'tc';
  useEffect(() => {
    if (!me) return;
    setFromId(replyLine(me, ourNumber, asSelf) ?? '');
  }, [me, selectedId, ourNumber, asSelf]);

  const fromNumber = me?.org_numbers.find((n) => n.id === fromId) ?? null;

  // The sender line over an outbound run: the teammate Talkr says sent it
  // (created_by), named from CLOZR's roster when the Inbox hands one over,
  // else Talkr's team list; a text nobody typed is the auto-reply's or Talkr's.
  const senderOf = useCallback((m: MessageDto): { name: string; avatar: string | null } | null => {
    if (m.direction !== 'outbound') return null;
    const id = m.created_by ?? null;
    const face = id ? senders?.(id) ?? null : null;
    const member = id ? team.find((t) => t.id === id) ?? null : null;
    const name = face?.name ?? member?.display_name ?? (id ? 'Teammate' : m.is_auto_reply ? 'Auto-reply' : 'Talkr');
    return { name, avatar: face?.avatar ?? null };
  }, [senders, team]);
  const lineLabel = useCallback((e164: string | null): string | null => {
    if (!e164) return null;
    const line = me?.org_numbers.find((n) => n.phone_e164 === e164) ?? null;
    return line?.label ? `${formatPhone(e164)} ${line.label}` : formatPhone(e164);
  }, [me]);

  // ── Composer ────────────────────────────────────────────────────────────
  // A template chosen and left untouched goes by id, so its use count moves;
  // edit a character and it becomes an ordinary body.
  const templateIntact = selectedTemplate !== null && selectedTemplate.body === draft;
  const previewInput = useMemo<MessagePreviewInput>(() => {
    const target = selectedId
      ? { conversation_id: selectedId }
      : newNumber.replace(/\D/g, '').length >= 10
        ? { to_number: toE164(newNumber) }
        : {};
    return templateIntact && selectedTemplate
      ? { template_id: selectedTemplate.id, ...target }
      : { body: draft, ...target };
  }, [draft, newNumber, selectedId, selectedTemplate, templateIntact]);
  // Only ask when there is something to render: plain prose needs no round trip.
  const previewState = useMessagePreview(previewInput, hasMergeFields(draft));
  const outgoing = previewState.preview?.body ?? draft;
  const seg = smsSegments(outgoing);
  // A GSM message of this length would have fitted in one part, so the extra
  // part is the emoji's doing (or a smart dash's) — worth saying, because it
  // doubles what the carrier charges for the same sentence.
  const split = seg.encoding === 'ucs2' && seg.segments > 1 && seg.chars <= 160;
  const culprit = seg.encoding === 'ucs2' ? firstNonGsmChar(outgoing) : null;
  const culpritLabel = culprit === null ? '' : /\p{Extended_Pictographic}/u.test(culprit) ? 'an emoji' : `“${culprit}”`;

  /**
   * What the `/` picker and the "?" guide show beside each field: the real
   * seller, not a stand-in. The server's own render is the answer wherever it
   * has one — it is the same map the send will use — and until it replies (it
   * is only asked once a body has braces in it) the row and the session fill
   * in what they already know. A field the server returns empty keeps the
   * page's value rather than blanking it, because `rep_name` and `org_name`
   * do not depend on who is being written to.
   */
  const composerValues = useMemo<Record<string, string>>(() => {
    const out: Record<string, string> = {};
    const put = (field: string, value: string | null | undefined) => {
      const v = value?.trim();
      if (v) out[field] = v;
    };
    put('first_name', selectedName?.split(/\s+/)[0]);
    put('name', selectedName);
    put('contact_name', selectedName);
    put('city', selected?.lead_city);
    put('state', selected?.lead_state);
    put('phone', selected ? formatPhone(selected.their_number) : null);
    put('company', me?.org?.name);
    put('org_name', me?.org?.name);
    put('rep_name', me?.display_name);
    put('rep_first_name', me?.display_name?.split(/\s+/)[0]);
    for (const [field, value] of Object.entries(previewState.preview?.merge_fields ?? {})) put(field, value);
    return out;
  }, [selectedName, selected, me, previewState.preview]);

  const insertIntoDraft = (text: string) => {
    const next = insertAtCaret(composerRef.current, draft, text);
    setDraft(next);
    if (selectedTemplate && next !== selectedTemplate.body) setTemplateId('');
  };

  /**
   * CLOZR: the text just sent, on the seller's or buyer's record, with who
   * sent it and the line it left from (lib/sms-record). The browser mirror
   * (lib/talkr-sync) used to be the only way an Inbox send reached the
   * record: it credited the line's owner, not the person who typed, and never
   * matched a buyer at all.
   */
  function recordOnClozr(m: MessageDto, theirNumber: string | null) {
    if (!live?.workspaceId || !live.me) return;
    const to = m.to_number ?? (theirNumber ? toE164(theirNumber) : null);
    if (!to) return;
    const rec = recordFor?.(to) ?? null;
    void recordSentText(sentTextRow({
      workspaceId: live.workspaceId,
      sellerId: rec?.kind === 'seller' ? rec.id ?? null : null,
      buyerId: rec?.kind === 'buyer' ? rec.id ?? null : null,
      to, body: m.body, mediaUrls: m.media_urls, msg: m, repId: live.me,
      fromPhone: fromLine(m, fromId || null, me?.org_numbers, selected?.our_number ?? null),
    }));
  }

  async function send() {
    if (sending) return;
    setError(null);
    setSending(true);
    const sentFrom = draftKeyRef.current;
    try {
      const input = selectedId ? { conversation_id: selectedId } : { to_number: newNumber.trim() };
      // A rep's own words go as typed; only what a carrier would block is stopped (lib/carrier-safe).
      if (!(templateIntact && selectedTemplate)) {
        const carrier = carrierCheck(draft, { mode: 'reply' });
        if (carrier.blocked) { setError(`Not sent: a carrier would block it. ${carrierReport(carrier)}.`); return; }
      }
      const mediaUrls = attachments.map((a) => a.url);
      const result = await api.sendMessage({
        ...input,
        ...(templateIntact && selectedTemplate
          ? { template_id: selectedTemplate.id, lead_id: selected?.lead_id ?? undefined }
          : { body: draft }),
        ...(mediaUrls.length > 0 ? { media_urls: mediaUrls } : {}),
        ...(fromId ? { from_phone_number_id: fromId } : {}),
      });
      recordOnClozr(result.message, selected?.their_number ?? newNumber.trim());
      setDraft('', sentFrom);
      setTemplateId('');
      setNewNumber('');
      clearAttachments();
      openConversation(result.conversation_id);
      refreshThread(result.conversation_id);
      void loadConversations(true);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'suppressed') {
        setError('This number has opted out of SMS. Sending is blocked.');
      } else if (err instanceof ApiError && err.code === 'quiet_hours') {
        setError('Outside your organization’s texting window (quiet hours).');
      } else if (err instanceof ApiError && err.code === 'invalid_caller_id') {
        setError('That number can’t send for this org any more. Pick another line above.');
      } else {
        setError((err as Error).message);
      }
    } finally {
      setSending(false);
    }
  }

  // Send later: the draft is written to scheduled_messages and the tick sends
  // it (supabase/functions/scheduled-send). Editing a pending row pulls its
  // words back into the composer; Move it rewrites the row instead of adding one.
  const [editingRow, setEditingRow] = useState<ScheduledRow | null>(null);
  const threadNumber = selected?.their_number ?? (newNumber.trim() ? toE164(newNumber.trim()) : null);
  const pendingRows = scheduled && threadNumber ? scheduled.byThread.get(smsKey(threadNumber)) ?? [] : [];
  async function sendLater(at: Date): Promise<string | null> {
    if (!scheduled) return 'Scheduling needs a signed-in workspace.';
    if (!live?.canWrite) return 'Scheduled in the demo only: nothing is written.';
    const to = threadNumber;
    if (!to) return 'Pick a conversation or enter a number first.';
    if (templateIntact && selectedTemplate) return 'Type the text out to schedule it; Talkr templates send now only.';
    const body = draft.trim();
    if (!body) return 'Write the text first.';
    const slop = slopFindings(body);
    if (slop.length) return `Reword it before scheduling: ${slopReport(slop)}.`;
    const carrier = carrierCheck(body, { mode: 'reply' });
    if (carrier.blocked) return `A carrier would block it. ${carrierReport(carrier)}.`;
    const rec = recordFor?.(to) ?? null;
    const err = editingRow
      ? await scheduled.move(editingRow.id, at, body)
      : await scheduled.schedule({
          phone: to, body, sendAt: at, fromPhoneNumberId: fromId || null, media: attachments.map((a) => a.url),
          sellerId: rec?.kind === 'seller' ? rec.id ?? null : null, buyerId: rec?.kind === 'buyer' ? rec.id ?? null : null,
        });
    if (err) return err;
    setDraft('', draftKeyRef.current);
    setTemplateId('');
    setEditingRow(null);
    clearAttachments();
    live.toast(editingRow ? 'Moved' : 'Scheduled');
    return null;
  }
  const editScheduled = (row: ScheduledRow) => { setEditingRow(row); setDraft(row.body, draftKeyRef.current); composerRef.current?.focus(); };
  const cancelScheduled = async (row: ScheduledRow) => {
    const e = await scheduled?.cancel(row.id);
    if (e) setError(e); else live?.toast(row.status === 'error' ? 'Dismissed' : 'Cancelled');
  };

  /** A text the carrier refused, sent again as it was. */
  async function retry(m: MessageDto) {
    if (!selectedId || sending) return;
    setError(null);
    setSending(true);
    try {
      const again = await api.sendMessage({
        conversation_id: selectedId,
        body: m.body,
        ...(m.media_urls.length > 0 ? { media_urls: m.media_urls } : {}),
        ...(fromId ? { from_phone_number_id: fromId } : {}),
      });
      recordOnClozr(again.message, selected?.their_number ?? null);
      refreshThread(selectedId);
      void loadConversations(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function addFiles(files: FileList) {
    setError(null);
    setUploading(true);
    try {
      for (const file of Array.from(files).slice(0, Math.max(0, MMS_MAX_FILES - attachments.length))) {
        const kind = kindFromType(file.type);
        let blob: Blob = file;
        if (kind === 'image') {
          try {
            blob = await shrinkImage(file);
          } catch {
            throw new Error(`Couldn't read ${file.name}. Use a JPEG or PNG (HEIC is not supported here).`);
          }
        }
        if (blob.size > MMS_MAX_BYTES) {
          throw new Error(`${file.name} is over 3 MB. Carriers reject larger MMS attachments.`);
        }
        const uploaded = await api.uploadMedia({
          content_type: blob.type || file.type,
          data_base64: await blobToBase64(blob),
          filename: file.name,
        });
        setAttachments((cur) => [
          ...cur,
          {
            url: uploaded.url,
            previewUrl: kind === 'image' ? URL.createObjectURL(blob) : null,
            name: file.name,
            kind,
          },
        ]);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setUploading(false);
    }
  }

  function removeAttachment(url: string) {
    setAttachments((cur) => {
      const gone = cur.find((a) => a.url === url);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      return cur.filter((a) => a.url !== url);
    });
  }

  function clearAttachments() {
    setAttachments((cur) => {
      for (const a of cur) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
      return [];
    });
  }

  // CLOZR: "Viewed 2:14 PM" on a text whose CLOZR link was opened (SMS has no read receipts).
  const outBodies = useMemo(() => messages.filter((m) => m.direction === 'outbound').map((m) => m.body), [messages]);
  const linkViews = useLinkViews(outBodies, receiptsWorkspace);

  const searchConversations = useMemo(() => {
    if (!inbox || !filters.q) return conversations;
    return withUnread(conversations, recentForSearch.current.filter((c) => {
      const record = recordFor?.(c.their_number);
      return matchesInboxName(filters.q, c.contact_name, record?.name)
        || matchesInboxSearch(filters.q, c.contact_name, record?.name, record?.address, c.their_number, formatPhone(c.their_number), c.last_message?.body);
    }));
  }, [inbox, filters.q, conversations, recordFor]);
  // ponytail: filters the loaded page only; move server-side when Talkr's API takes an address param.
  const needle = filters.address.toLowerCase();
  const blastNumbers = useMemo(() => (blast ? searchConversations.map((c) => c.their_number) : []), [blast, searchConversations]);
  const blastEmails = useMemo(() => (blast && recordFor ? searchConversations.map((c) => recordFor(c.their_number)?.recipient?.email ?? null) : []), [blast, recordFor, searchConversations]);
  const blastTag = useBlastTags(blast?.workspace ?? null, blastNumbers, blastEmails, !!blast?.demo);
  const blastOn = !!blast;
  const tagFor = useCallback((c: ConversationDto): BlastTag | null => (blastOn ? blastTag(c.their_number, recordFor?.(c.their_number)?.recipient?.email ?? null) : null), [blastOn, blastTag, recordFor]);
  const dealId = blast?.deal ?? null;
  // Memoised: a new array each render would send new counts up to the rail every render.
  const matched = useMemo(() => {
    const byAddress = needle
      ? searchConversations.filter((c) =>
          [recordFor?.(c.their_number)?.address, c.lead_city, c.lead_state].some((v) => v?.toLowerCase().includes(needle)),
        )
      : searchConversations;
    // Deal blasted: only the threads that deal's blast reached, before the folders and their counts.
    return dealId == null ? byAddress : byAddress.filter((c) => blastedAbout(tagFor(c), dealId));
  }, [needle, searchConversations, recordFor, dealId, tagFor]);
  // CLOZR: the rail's folder (lib/inbox-folders) on this tab: a cleared thread
  // stays off the list until a newer message (and is what Archived holds);
  // pinned ones lead. The counts go up to the rail.
  const inboxState = inbox?.state, pendingByThread = scheduled?.byThread;
  const inbound = useLastInboundTexts(inbox ? receiptsWorkspace : null, matched);
  const folderItems = useMemo(() => matched.map((c) => {
    const key = smsKey(c.their_number);
    const lastInboundAt = smsLastInboundAt(c, inbound);
    return smsFolderItem(c, lastInboundAt, inboxState?.get(key), pendingByThread?.has(key));
  }), [matched, inboxState, pendingByThread, inbound]);
  const railCounts = useMemo(() => folderCounts(folderItems, 'sms'), [folderItems]);
  useEffect(() => { onFolderCounts?.(railCounts); }, [railCounts, onFolderCounts]);
  const shown = useMemo(() => (inbox
    ? pinnedFirst(matched.filter((_, i) => inFolder(folderItems[i]!, folder)), (c) => smsKey(c.their_number), inbox.state)
    : matched), [inbox, matched, folderItems, folder]);
  // The list and the thread are built only when what they show changes. Each key in the
  // composer redraws this screen, and it used to redraw every row and every bubble with it
  // (about 150 ms a key on a 200-thread inbox). Their handlers go through refs so they stay current.
  const openRowRef = useRef<(c: ConversationDto) => void>(() => undefined);
  openRowRef.current = (c) => { openConversation(c.id); readThread(c); };
  const openRow = useCallback((c: ConversationDto) => openRowRef.current(c), []);
  const rowList = useMemo(() => shown.map((c) => (
    <ConversationRow
      key={c.id}
      c={c}
      unread={inbox ? smsFolderItem(c, '', inbox.state.get(smsKey(c.their_number))).unread : undefined}
      record={recordFor ? recordFor(c.their_number) : undefined}
      blast={tagFor(c)}
      now={now}
      name={contactNameFor(c)}
      active={c.id === selectedId}
      onOpen={openRow}
      onNamed={rememberContact}
    />
  )), [shown, inbox, recordFor, tagFor, now, contactNameFor, selectedId, openRow, rememberContact]);
  const retryRef = useRef<(m: MessageDto) => void>(() => undefined);
  retryRef.current = (m) => void retry(m);
  // `now` (a 30 s tick) is read so a text stuck on "Sending" still turns stale on its own.
  const bubbles = useMemo(() => {
    const lastOutbound = messages.map((m) => m.direction).lastIndexOf('outbound');
    return messages.map((m, i) => {
      const mine = m.direction === 'outbound';
      const at = m.sent_at ?? m.created_at;
      const prev = messages[i - 1];
      const next = messages[i + 1];
      // A run ends where the side changes or a stamp would break it; only its last bubble has a tail.
      const tail = !next || next.direction !== m.direction || needsStamp(at, next.sent_at ?? next.created_at);
      const last = mine && i === lastOutbound;
      const pending = mine && smsPending(m.status, at, now ?? undefined);
      const failed = mine && FAILED_STATUSES.has(m.status);
      // The CLOZR link inside it was opened: its own quiet line under the receipt (SMS has no read receipts).
      const view = mine ? linkViews.label(m.body) : null;
      const stamp = needsStamp(prev ? prev.sent_at ?? prev.created_at : null, at);
      // Who sent this run and from which line: over the first bubble of
      // every outbound run, and again when the sender or the line changes
      // inside one, so a thread two reps worked reads as two voices.
      const sender = mine ? senderOf(m) : null;
      const senderLine = mine ? m.from_number ?? ourNumber : null;
      const showSender = !!sender && (stamp || !prev || prev.direction !== 'outbound'
        || (prev.created_by ?? null) !== (m.created_by ?? null) || (prev.from_number ?? null) !== (m.from_number ?? null));
      return (
        <Fragment key={m.id}>
          {stamp && <TimeSeparator at={at} />}
          {showSender && sender && (
            <div className="flex items-center gap-1.5 self-end" style={{ margin: '2px 2px 4px 0', font: '500 11.5px/1 var(--sans)', color: 'var(--muted-2)' }} title={`Sent by ${sender.name}`}>
              <span>{[sender.name, lineLabel(senderLine), orgName].filter(Boolean).join(' · ')}</span>
              <UserAvatar name={sender.name} src={sender.avatar} size={18} />
            </div>
          )}
          <Bubble
            msgId={m.id}
            mine={mine}
            tail={tail}
            faded={pending}
            receipt={
              mine && (last || failed || view) ? (
                <>
                  {(last || failed) && <SmsReceiptLine receipt={smsReceipt(m.status, at, m.read_at, now ?? undefined)} onRetry={failed ? () => retryRef.current(m) : undefined} retrying={sending} />}
                  {view && <span style={{ fontWeight: 400 }} title={linkViews.title(m.body) || undefined}>{view}</span>}
                </>
              ) : undefined
            }
          >
            {m.media_urls.length > 0 && (
              <span className="mb-2 flex flex-col gap-1.5">
                {m.media_urls.map((url) => (
                  <MmsImage key={url} url={url} mine={mine} />
                ))}
              </span>
            )}
            {m.body}
          </Bubble>
        </Fragment>
      );
    });
  }, [messages, now, linkViews, senderOf, lineLabel, ourNumber, orgName, sending]);
  if (!authed) {
    // Talkr's page says "Not signed in — open Account"; in CLOZR the sign-in
    // is the rep's own, and what can be missing is Talkr recognising it.
    return (
      <p className="p-6" style={{ font: '400 13px/1.5 var(--sans)', color: 'var(--muted)' }}>
        Talkr isn’t connected to this sign-in yet — check the dialer, or Settings → Integrations.
      </p>
    );
  }

  const destinationOk = Boolean(selectedId || newNumber.trim());
  const canSend = !uploading && destinationOk && (draft.trim().length > 0 || attachments.length > 0);
  const active = filterCount(filters);
  const rangePreset: RangePreset = customRange && (filters.from || filters.to) ? 'custom' : presetFor(filters);
  const unreadTotal = counts?.unread ?? conversations.reduce((sum, c) => sum + c.unread_count, 0);
  // "All" carries the real row count only while no type is chosen: the type
  // buckets leave out threads with no contact behind them, so summing them
  // would quietly disagree with the list underneath.
  const allCount = filters.type ? undefined : total;
  const selectedPinned = !!(inbox && selected && inbox.state.get(smsKey(selected.their_number))?.pinned_at);
  const selectedRecord = selected && recordFor ? recordFor(selected.their_number) : null;
  const clearFilters = () => {
    setQInput('');
    pushedQ.current = '';
    setParams({ q: null, type: null, temp: null, status: null, tag: null, address: null, user: null, line: null, unread: null, from: null, until: null, sort: null });
  };

  const putInDraft = (body: string, id: string | null) => {
    if (id) setTemplateId(id);
    setDraft(body);
    setTemplatesOpen(false);
    requestAnimationFrame(() => composerRef.current?.focus());
  };
  const templatePanel = (
    <>
    <TemplateManager
      templates={pickerTemplates}
      loading={templatesLoading}
      canManage={canManage}
      reload={reloadTemplates}
      selectedId={templateId || null}
      target={selectedId ? { conversation_id: selectedId } : undefined}
      onUse={(t) => putInDraft(t.body, t.id)}
    />
    </>
  );

  // The dialer's inbox pane (desk): the panel's filters as labelled groups,
  // each one that is on a removable chip. Contact type is the segment control
  // over the results and the search sits in the bar, so neither is a chip.
  const rangeLabel = rangePreset === 'custom' ? [filters.from, filters.to].filter(Boolean).join(' to ') : RANGES.find((r) => r.value === rangePreset)?.label ?? '';
  const repName = team.find((m) => m.id === filters.user)?.display_name ?? 'One rep';
  const lineName = me?.org_numbers.find((n) => n.id === filters.line);
  const deskChips: ActiveChip[] = desk ? [
    ...(filters.unread ? [{ key: 'unread', label: 'Unread only', name: 'the unread filter', onRemove: () => setParams({ unread: null }) }] : []),
    ...(filters.temp ? [{ key: 'temp', label: TEMP_LABEL[filters.temp], name: 'the temperature filter', onRemove: () => setParams({ temp: null }) }] : []),
    ...(filters.status ? [{ key: 'status', label: STATUS_LABEL[filters.status], name: 'the status filter', onRemove: () => setParams({ status: null }) }] : []),
    ...(filters.tag ? [{ key: 'tag', label: `Tag: ${filters.tag}`, name: 'the tag filter', onRemove: () => setParams({ tag: null }) }] : []),
    ...(filters.address ? [{ key: 'address', label: `Address: ${filters.address}`, name: 'the address filter', onRemove: () => setParams({ address: null }) }] : []),
    ...(filters.user ? [{ key: 'user', label: repName, name: 'the rep filter', onRemove: () => setParams({ user: null }) }] : []),
    ...(filters.line ? [{ key: 'line', label: lineName && me ? lineText(lineName, me.id) : 'One line', name: 'the line filter', onRemove: () => setParams({ line: null }) }] : []),
    ...(filters.from || filters.to ? [{ key: 'range', label: rangeLabel, name: 'the date range', onRemove: () => { setCustomRange(false); setParams({ from: null, until: null }); } }] : []),
  ] : [];
  const clearPanel = () => {
    setCustomRange(false);
    setParams({ temp: null, status: null, tag: null, address: null, user: null, line: null, unread: null, from: null, until: null });
  };
  const typeSegs = [
    { key: 'all' as const, label: 'All', count: allCount ?? null },
    ...CONTACT_TYPES.filter((t) => filters.type === t || (counts?.by_type[t] ?? 0) > 0 || (!counts && (t === 'seller' || t === 'buyer')))
      .map((t) => ({ key: t, label: TYPE_PLURAL[t], count: counts ? counts.by_type[t] ?? 0 : null })),
  ];
  const deskGroups = desk ? (
    <>
      <FilterGroup label="Temperature">
        {TEMPERATURES.map((t) => (
          <button key={t} type="button" className="ds-fb-chip" aria-pressed={filters.temp === t} onClick={() => setParams({ temp: filters.temp === t ? null : t })}>
            <TempDot temperature={t} />{TEMP_LABEL[t]}
            {counts?.by_temperature[t] ? <span className="ds-fb-chip__n">{counts.by_temperature[t]}</span> : null}
          </button>
        ))}
      </FilterGroup>
      <FilterGroup label="Read">
        <button type="button" className="ds-fb-chip" aria-pressed={filters.unread} onClick={() => setParams({ unread: filters.unread ? null : 'true' })}>
          Unread only
          {counts?.unread ? <span className="ds-fb-chip__n">{counts.unread}</span> : null}
        </button>
      </FilterGroup>
      <FilterGroup label="Status">
        <select value={filters.status ?? ''} onChange={(e) => setParams({ status: e.target.value || null })} aria-label="Contact status" className="tk-fsel">
          <option value="">Any status</option>
          {CONTACT_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
      </FilterGroup>
      <FilterGroup label="Date">
        <select
          value={rangePreset}
          onChange={(e) => {
            const value = e.target.value as RangePreset;
            setCustomRange(value === 'custom');
            if (value === 'custom') {
              if (!filters.from && !filters.to) setParams({ from: dayString(6), until: dayString(0) });
              return;
            }
            const range = RANGES.find((r) => r.value === value);
            setParams({ from: range && range.back !== null ? dayString(range.back) : null, until: range && range.back !== null ? dayString(0) : null });
          }}
          aria-label="Date range"
          className="tk-fsel"
        >
          {RANGES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          <option value="custom">Custom…</option>
        </select>
        {rangePreset === 'custom' && (
          <span className="tk-fdates">
            <input type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => setParams({ from: e.target.value || null })} aria-label="From date" />
            <span>to</span>
            <input type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => setParams({ until: e.target.value || null })} aria-label="To date" />
          </span>
        )}
      </FilterGroup>
      <FilterGroup label="Tag"><TagFilter value={filters.tag} onChange={(tag) => setParams({ tag: tag || null })} /></FilterGroup>
      <FilterGroup label="Address"><TagFilter label="Address" value={filters.address} onChange={(address) => setParams({ address: address || null })} /></FilterGroup>
      {team.length > 0 && !scope && (
        <FilterGroup label="Rep">
          <select value={filters.user} onChange={(e) => setParams({ user: e.target.value || null })} aria-label="Rep" className="tk-fsel">
            <option value="">Any rep</option>
            {team.map((m) => <option key={m.id} value={m.id}>{m.display_name}</option>)}
          </select>
        </FilterGroup>
      )}
      {me && me.org_numbers.length > 0 && (
        <FilterGroup label="Sending line">
          <select value={filters.line} onChange={(e) => setParams({ line: e.target.value || null })} aria-label="Sending line" className="tk-fsel">
            <option value="">All lines</option>
            {me.org_numbers.map((n) => <option key={n.id} value={n.id}>{lineText(n, me.id)}</option>)}
          </select>
        </FilterGroup>
      )}
    </>
  ) : null;

  return (
    <>
      {!threadOnly && desk ? (
        <>
        {/* The Inbox screen keeps its title bar (presence, clock, New call); beside the dialer the dialer's own bar has those. */}
        {titleLevel === 1 ? (
          <TopBar
            title="Messages"
            subtitle={`${scope ? `${scope.title} · ` : ''}${total.toLocaleString()} conversation${total === 1 ? '' : 's'}${active ? ' matching' : ''}${unreadTotal ? ` · ${unreadTotal} unread` : ''}`}
            onNewCall={onNewCall}
          >
            {headerSlot}
          </TopBar>
        ) : <h2 className="ds-sr">Messages</h2>}
        <div className="tk-ibar-wrap">
          <InboxBar
            bar={desk}
            counts={railCounts}
            search={<BarInput label="Search conversations" value={qInput} onChange={setQInput} placeholder="Search name or number…" />}
            groups={deskGroups}
            chips={deskChips}
            extraCount={deskChips.length}
            onClearExtra={clearPanel}
          />
        </div>
        </>
      ) : null}
      {!threadOnly && !desk && <TopBar
        level={titleLevel}
        title="Messages"
        subtitle={`${scope ? `${scope.title} · ` : ''}${total.toLocaleString()} conversation${total === 1 ? '' : 's'}${active ? ' matching' : ''}${unreadTotal ? ` · ${unreadTotal} unread` : ''}`}
        onNewCall={onNewCall}
        titleSlot={titleSlot}
      >
        {headerSlot}
      </TopBar>}

      <div className={rail ? 'ax-desk' : 'contents'} data-one={(rail && railOne) || undefined}>
      {rail}
      <div className={`${rail ? 'ax-tabcell ' : ''}grid min-h-0 flex-1 grid-cols-1 ${onePane ? '' : 'md:grid-cols-[320px_1fr] xl:grid-cols-[340px_1fr]'}${!onePane && templatesOpen ? ' xl:grid-cols-[340px_1fr_320px]' : ''}`}>
        {/* ── Threads ───────────────────────────────────────────────────── */}
        <div
          className={`msg-list ${listOpen ? 'flex' : 'hidden'} min-h-0 flex-col ${onePane ? '' : 'md:flex md:border-r md:border-[var(--line)]'}`}
          style={{ background: 'var(--panel)' }}
        >
          {desk ? (
          <div className="tk-results">
            <SegCounts label="Contact type" value={filters.type ?? 'all'} items={typeSegs} onChange={(k) => setParams({ type: k === 'all' ? null : k })} />
            <label className="tk-sort">
              <span>Sort</span>
              <select value={filters.sort} onChange={(e) => setParams({ sort: e.target.value === 'recent' ? null : e.target.value })}>
                {CONVERSATION_SORTS.map((s) => <option key={s} value={s}>{SORT_LABEL[s]}</option>)}
              </select>
            </label>
            <span className="ds-sr" role="status">{`${shown.length} of ${total.toLocaleString()} conversations shown${unreadTotal ? `, ${unreadTotal} unread` : ''}`}</span>
            {otherInbox && scope && (
              <p className="inbox-owner-note tk-results-note" role="note">
                <Icon name="user" size={13} />
                <span>{scope.owner === UNASSIGNED
                  ? 'Texts on shared lines nobody owns. A reply goes out on the thread’s line.'
                  : `${scope.title}. Opening a thread leaves it unread for them; a reply goes out on the thread’s line.`}</span>
              </p>
            )}
          </div>
          ) : (
          <div className="flex flex-col gap-2 px-3 py-3" style={{ borderBottom: '1px solid var(--line)' }}>
            <div className="flex items-center gap-2">
              <Eyebrow className="mr-auto">Conversations</Eyebrow>
              {/* In CLOZR the header's New text is the one way to start a text. */}
              {!headerSlot && <Button
                tone="ghost"
                style={{ padding: '6px 10px', font: '600 11px/1 var(--sans)' }}
                onClick={() => {
                  openConversation(null);
                  setMessages([]);
                  setDraft('', 'sms:new');
                  setTemplateId('');
                }}
              >
                New
              </Button>}
            </div>

            {dealId != null && blast && (
              <p className="inbox-owner-note" role="status" data-testid="inbox-blast-note">
                <Icon name="msg" size={13} />
                <span>Only people the {blast.dealName ?? 'deal'} blast reached, from the threads loaded here.{' '}
                  <button type="button" onClick={blast.onClear} style={{ color: 'var(--accent)', fontWeight: 600, cursor: 'pointer' }}>Show every thread</button></span>
              </p>
            )}

            {otherInbox && scope && (
              <p className="inbox-owner-note" role="note">
                <Icon name="user" size={13} />
                <span>{scope.owner === UNASSIGNED
                  ? 'Texts on shared lines nobody owns. A reply goes out on the thread’s line.'
                  : `${scope.title}. Opening a thread leaves it unread for them; a reply goes out on the thread’s line.`}</span>
              </p>
            )}

            {/* Search + the filter toggle: everything else folds away, because
                this column is 340px on a desk and the whole screen on a phone. */}
            <div className="search-pill flex items-center gap-2">
              <Icon name="search" size={14} style={{ color: 'var(--muted-2)', flexShrink: 0 }} />
              <input
                value={qInput}
                onChange={(e) => setQInput(e.target.value)}
                placeholder="Search"
                aria-label="Search conversations"
                className="min-w-0 flex-1 bg-transparent outline-none"
                style={{ font: '400 13px/1 var(--sans)', padding: '7px 0' }}
              />
              {qInput && (
                <button type="button" aria-label="Clear search" onClick={() => setQInput('')} style={{ color: 'var(--muted-2)', cursor: 'pointer' }}>
                  <Icon name="x" size={13} />
                </button>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <FilterChip active={filtersOpen} onClick={() => setFiltersOpen((v) => !v)} count={active || undefined}>
                <Icon name="filter" size={11} />
                Filters
              </FilterChip>
              <FilterChip active={filters.unread} onClick={() => setParams({ unread: filters.unread ? null : 'true' })} count={counts?.unread}>
                Unread
              </FilterChip>
              {active > 0 && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className="inline-flex items-center gap-1"
                  style={{ font: '600 11.5px/1 var(--sans)', color: 'var(--accent)', cursor: 'pointer', padding: '6px 4px' }}
                >
                  <Icon name="x" size={11} strokeWidth={2.5} />
                  Clear all
                </button>
              )}
            </div>

            {filtersOpen && (
              <div className="flex flex-col gap-2 pt-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <FilterChip active={!filters.type} onClick={() => setParams({ type: null })} count={allCount}>
                    All
                  </FilterChip>
                  {CONTACT_TYPES.map((t) => (
                    <FilterChip
                      key={t}
                      active={filters.type === t}
                      onClick={() => setParams({ type: filters.type === t ? null : t })}
                      count={counts ? (counts.by_type[t] ?? 0) : undefined}
                    >
                      {TYPE_LABEL[t]}
                    </FilterChip>
                  ))}
                </div>

                <div className="grid gap-1.5" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))' }}>
                  <span className="inline-flex min-w-0 items-center gap-2" style={{ ...FIELD, padding: '0 0 0 10px' }}>
                    {filters.temp ? (
                      <TempDot temperature={filters.temp} />
                    ) : (
                      <span style={{ width: 8, height: 8, borderRadius: '50%', border: '1.5px solid var(--muted-2)', display: 'inline-block', flexShrink: 0 }} aria-hidden />
                    )}
                    <select
                      value={filters.temp ?? ''}
                      onChange={(e) => setParams({ temp: e.target.value || null })}
                      aria-label="Temperature"
                      className="min-w-0 flex-1"
                      style={{ border: 'none', background: 'transparent', padding: '8px 6px 8px 0', font: '500 12px/1 var(--sans)', color: 'var(--text)', outline: 'none' }}
                    >
                      <option value="">Any temperature</option>
                      {TEMPERATURES.map((t) => (
                        <option key={t} value={t}>
                          {TEMP_LABEL[t]}
                          {counts?.by_temperature[t] ? ` (${counts.by_temperature[t]})` : ''}
                        </option>
                      ))}
                    </select>
                  </span>

                  <Select
                    value={filters.status ?? ''}
                    onChange={(e) => setParams({ status: e.target.value || null })}
                    aria-label="Contact status"
                    style={{ padding: '8px 10px', font: '500 12px/1 var(--sans)' }}
                  >
                    <option value="">Any status</option>
                    {CONTACT_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {STATUS_LABEL[s]}
                      </option>
                    ))}
                  </Select>

                  <TagFilter value={filters.tag} onChange={(tag) => setParams({ tag: tag || null })} />
                  <TagFilter label="Address" value={filters.address} onChange={(address) => setParams({ address: address || null })} />

                  {team.length > 0 && !scope && (
                    <Select
                      value={filters.user}
                      onChange={(e) => setParams({ user: e.target.value || null })}
                      aria-label="Rep"
                      style={{ padding: '8px 10px', font: '500 12px/1 var(--sans)' }}
                    >
                      <option value="">Any rep</option>
                      {team.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.display_name}
                        </option>
                      ))}
                    </Select>
                  )}

                  {me && me.org_numbers.length > 0 && (
                    <Select
                      value={filters.line}
                      onChange={(e) => setParams({ line: e.target.value || null })}
                      aria-label="Sending line"
                      style={{ padding: '8px 10px', font: '500 12px/1 var(--sans)' }}
                    >
                      <option value="">All lines</option>
                      {me.org_numbers.map((n) => (
                        <option key={n.id} value={n.id}>
                          {lineText(n, me.id)}
                        </option>
                      ))}
                    </Select>
                  )}

                  <Select
                    value={rangePreset}
                    onChange={(e) => {
                      const value = e.target.value as RangePreset;
                      setCustomRange(value === 'custom');
                      if (value === 'custom') {
                        if (!filters.from && !filters.to) setParams({ from: dayString(6), until: dayString(0) });
                        return;
                      }
                      const range = RANGES.find((r) => r.value === value);
                      setParams({
                        from: range && range.back !== null ? dayString(range.back) : null,
                        until: range && range.back !== null ? dayString(0) : null,
                      });
                    }}
                    aria-label="Date range"
                    style={{ padding: '8px 10px', font: '500 12px/1 var(--sans)' }}
                  >
                    {RANGES.map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                    <option value="custom">Custom…</option>
                  </Select>

                  <Select
                    value={filters.sort}
                    onChange={(e) => setParams({ sort: e.target.value === 'recent' ? null : e.target.value })}
                    aria-label="Sort"
                    style={{ padding: '8px 10px', font: '500 12px/1 var(--sans)' }}
                  >
                    {CONVERSATION_SORTS.map((s) => (
                      <option key={s} value={s}>
                        {SORT_LABEL[s]}
                      </option>
                    ))}
                  </Select>
                </div>

                {rangePreset === 'custom' && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      type="date"
                      value={filters.from}
                      max={filters.to || undefined}
                      onChange={(e) => setParams({ from: e.target.value || null })}
                      aria-label="From date"
                      style={{ ...FIELD, padding: '7px 9px', font: '500 11.5px/1 var(--sans)' }}
                    />
                    <span style={{ font: '500 11.5px/1 var(--sans)', color: 'var(--muted-2)' }}>to</span>
                    <input
                      type="date"
                      value={filters.to}
                      min={filters.from || undefined}
                      onChange={(e) => setParams({ until: e.target.value || null })}
                      aria-label="To date"
                      style={{ ...FIELD, padding: '7px 9px', font: '500 11.5px/1 var(--sans)' }}
                    />
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          <div ref={listRef} className="min-h-0 flex-1 overflow-auto">
            {listError && (
              <p className="p-4" style={{ font: '400 12px/1.5 var(--sans)', color: 'var(--red)' }}>
                {listError}
              </p>
            )}

            {loading && conversations.length === 0 && (
              <p className="p-4" style={{ font: '400 12px/1.5 var(--sans)', color: 'var(--muted-2)' }}>
                Loading conversations…
              </p>
            )}

            {!loading && shown.length === 0 && (
              <div className="flex flex-col items-start gap-2 p-4">
                <p style={{ font: '400 12px/1.5 var(--sans)', color: 'var(--muted)' }}>
                  {active ? 'No conversations match these filters.' : 'No conversations yet.'}
                </p>
                {active > 0 && (
                  <Button tone="ghost" style={{ padding: '7px 10px', font: '600 11.5px/1 var(--sans)' }} onClick={clearFilters}>
                    Clear all filters
                  </Button>
                )}
              </div>
            )}

            {rowList}

            {conversations.length > 0 && conversations.length < total && (
              <div className="p-3">
                <Button
                  tone="ghost"
                  className="w-full"
                  style={{ padding: '8px 10px', font: '600 11.5px/1 var(--sans)' }}
                  onClick={() => setPages((p) => p + 1)}
                  disabled={loading}
                >
                  {loading ? 'Loading…' : `Load ${Math.min(PAGE_SIZE, total - conversations.length)} more`}
                </Button>
              </div>
            )}
          </div>
        </div>

        {/* ── Thread ────────────────────────────────────────────────────── */}
        {/* One scroller: the glass header and composer are sticky inside it, so
            the thread scrolls under both the way it does on an iPhone. */}
        <div className={`msg-thread ${listOpen ? 'hidden' : 'flex'} min-h-0 flex-col ${onePane ? '' : 'md:flex'}`} style={{ background: 'var(--thread, var(--panel))' }}>
          <div className="flex min-h-0 flex-1 flex-col overflow-auto">
          <div className="glass-bar sticky top-0 z-10 flex flex-col gap-1.5 px-3 pb-2 pt-2 md:px-5">
            {/* The dialer names the person and has its own call button: only the From line here. */}
            <div className={`${threadOnly ? 'hidden' : 'flex'} items-center gap-2`}>
              <button
                type="button"
                aria-label="Back to conversations"
                onClick={() => setListOpen(true)}
                className={`-ml-1 ${threadOnly ? 'hidden' : 'inline-flex'} h-8 w-8 shrink-0 items-center justify-center ${onePane ? '' : 'md:hidden'}`}
                style={{ color: 'var(--accent)', cursor: 'pointer' }}
              >
                <Icon name="chevron-left" size={22} strokeWidth={2.4} />
              </button>
              {selected ? (
                <>
                  <span className={`hidden h-9 w-9 shrink-0 ${onePane ? '' : 'md:block'}`} aria-hidden />
                  <div className="flex min-w-0 flex-1 flex-col items-center gap-0.5">
                    <button
                      type="button"
                      onClick={selectedRecord?.open}
                      disabled={!selectedRecord}
                      title={selectedRecord ? 'Go to record' : recordFor ? 'Not in CLOZR' : undefined}
                      className="inline-flex max-w-full items-center gap-0.5"
                      style={{ font: '500 12.5px/1.2 var(--sans)', color: 'var(--text)', cursor: selectedRecord ? 'pointer' : 'default' }}
                    >
                      <span className="truncate"><ThreadName name={selectedName ?? selectedRecord?.name} phone={selected.their_number} /></span>
                      {selectedRecord && <Icon name="chevron-right" size={11} style={{ color: 'var(--muted-2)' }} />}
                    </button>
                    <div className="flex max-w-full flex-wrap items-center justify-center gap-x-2 gap-y-0.5">
                      {selected.contact_type && <TypeBadge type={selected.contact_type} />}
                      {selected.temperature && (
                        <TemperatureBadge temperature={selected.temperature} score={selected.temperature_score ?? 0} />
                      )}
                      <span className="truncate" style={{ font: '400 11.5px/1.2 var(--sans)', color: 'var(--muted-2)' }}>
                        {formatPhone(selected.their_number)}
                        {theirZone && now !== null ? ` · ${tzTime(theirZone, now)} local` : ''}
                        {selected.assigned_user_name ? <> · {selected.assigned_user_name}</> : ''}
                        {!selectedRecord && recordFor ? <> · <NotHereLink phone={selected.their_number} /></> : ''}
                      </span>
                    </div>
                  </div>
                  {/* Unnamed, or named in Talkr but not a CLOZR record: one press adds them (it saves to CLOZR too). */}
                  {(!selectedName || (!selectedRecord && recordFor)) && (
                    <AddContactButton
                      phone={selected.their_number}
                      nameHint={selectedName}
                      typeHint={selected.contact_type}
                      label="Add to CLOZR"
                      labelClassName="max-sm:sr-only"
                      onCreated={(contact) => rememberContact(selected.their_number, contact)}
                    />
                  )}
                  {inbox && (
                    <>
                      <Button tone="ghost" style={{ padding: '7px 10px', font: '600 11.5px/1 var(--sans)' }} title={selectedPinned ? 'Unpin' : 'Keep this thread at the top'}
                        onClick={() => inbox.pin(smsKey(selected.their_number), !selectedPinned)}>
                        {selectedPinned ? 'Unpin' : 'Pin'}
                      </Button>
                      <Button tone="ghost" style={{ padding: '7px 10px', font: '600 11.5px/1 var(--sans)' }} title="Take it off the list until a new text comes in"
                        onClick={() => { inbox.clear(smsKey(selected.their_number)); openConversation(null); setListOpen(true); }}>
                        Clear
                      </Button>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label="Call"
                    onClick={() => placeCall(selected.their_number)}
                    className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full"
                    style={{ color: 'var(--accent)', cursor: 'pointer' }}
                  >
                    <Icon name="phone" size={19} />
                  </button>
                </>
              ) : (
                <div className="flex flex-1 items-center gap-2">
                  <Eyebrow>To</Eyebrow>
                  <input
                    value={newNumber}
                    onChange={(e) => setNewNumber(e.target.value)}
                    readOnly={threadOnly}
                    placeholder="+15125550134"
                    inputMode="tel"
                    autoComplete="tel"
                    aria-label="New message recipient"
                    className="min-w-0 flex-1 bg-transparent outline-none"
                    style={{ font: '600 15px/1 var(--sans)' }}
                  />
                  <NewNumberIdentity number={newNumber} />
                </div>
              )}
            </div>

            {/* Which of the org's lines the seller sees. It defaults to the one
                already carrying the thread, because switching mid-conversation
                starts a second thread on the seller's phone. */}
            {me && me.org_numbers.length > 0 && (
              <div className="msg-from flex flex-wrap items-center justify-center gap-x-2 gap-y-1">
                <Eyebrow>From</Eyebrow>
                <select
                  value={fromId}
                  onChange={(e) => setFromId(e.target.value)}
                  aria-label="Send from"
                  className="min-w-0 outline-none"
                  style={{
                    border: '1px solid var(--line)',
                    borderRadius: 14,
                    padding: '4px 8px',
                    font: '500 11.5px/1 var(--sans)',
                    background: 'var(--glass-field, rgba(255,255,255,.6))',
                    maxWidth: '100%',
                  }}
                >
                  {me.org_numbers.filter((n) => !isAiLine(n)).map((n) => (
                    <option key={n.id} value={n.id}>
                      {lineText(n, me.id)}
                      {ourNumber === n.phone_e164 ? ' · this thread' : ''}
                    </option>
                  ))}
                </select>
                {fromNumber && ourNumber && fromNumber.phone_e164 !== ourNumber && (
                  <span className="basis-full text-center" style={{ font: '400 11.5px/1.4 var(--sans)', color: 'var(--amber)' }}>
                    {`Changing this changes the number the seller sees — the reply lands in a new thread from ${formatPhone(fromNumber.phone_e164)}.`}
                  </span>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-1 flex-col px-3 pb-2 pt-3 md:px-6">
            {selected && messages.length === 0 && (
              <p className="self-center" style={{ font: '400 11.5px/1 var(--sans)', color: 'var(--muted-2)' }}>
                No messages in this thread yet.
              </p>
            )}
            {!selected && (
              <p className="self-center" style={{ font: '400 12px/1.6 var(--sans)', color: 'var(--muted)' }}>
                Pick a conversation, or enter a number above to start a new one.
              </p>
            )}

            {bubbles}
            {pendingRows.map((r) => (
              <ScheduledBubble key={`sched:${r.id}`} row={r} onEdit={() => editScheduled(r)} onCancel={() => void cancelScheduled(r)} />
            ))}
            {/* No typing signal exists on SMS: the dots hold the outbound side
                only while a send of ours is in flight. */}
            {typing && <TypingBubble inbound />}
            {sending && <TypingBubble />}
            <div ref={bottomRef} />
          </div>

          <div className="glass-bar sticky bottom-0 z-10">
          {error && (
            <p className="px-6 pt-2" style={{ font: '400 11.5px/1.4 var(--sans)', color: 'var(--red)' }}>
              {error}
            </p>
          )}

          {templatesOpen && (
            <div
              className={`flex max-h-64 flex-col overflow-auto px-3 py-3 ${onePane ? '' : 'xl:hidden'}`}
              style={{ borderTop: '1px solid var(--line)', background: 'var(--bg)' }}
            >
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setTemplatesOpen(false)}
                  style={{ font: '600 11.5px/1 var(--sans)', color: 'var(--accent)', cursor: 'pointer' }}
                >
                  Close
                </button>
              </div>
              {templatePanel}
            </div>
          )}

          {clozrPickerOpen && clozrTemplates?.({
            record: selectedRecord,
            name: selectedName,
            phone: selected?.their_number ?? (newNumber ? toE164(newNumber) : null),
            insert: (text) => {
              setTemplateId('');
              setDraft(text);
              setClozrPickerOpen(false);
              requestAnimationFrame(() => composerRef.current?.focus());
            },
            close: () => setClozrPickerOpen(false),
          })}

          {aiSuggest && live && selectedRecord?.kind === 'seller' && selectedRecord.id && messages.length > 0 && (
            <SmsSuggestions
              workspaceId={live.workspaceId}
              sellerId={selectedRecord.id}
              messages={messages.slice(-20).map((m) => ({ direction: m.direction, body: m.body, at: m.sent_at ?? m.created_at }))}
              me={live.me}
              canWrite={live.canWrite}
              onToast={live.toast}
              onChanged={live.reload}
            />
          )}

          <div>
            <PendingAttachments
              attachments={attachments}
              uploading={uploading}
              onRemove={removeAttachment}
              className="flex flex-wrap items-center gap-2.5 px-3 pt-3 md:px-6"
            />

            {/* What the seller will read, when it differs from what is typed. */}
            {(hasMergeFields(draft) || (previewState.preview?.unknown_fields.length ?? 0) > 0) && (
              <div className="px-3 pt-3 md:px-6">
                <MergePreview state={previewState} raw={draft} />
              </div>
            )}

            {trayOpen && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1 px-3 pt-2 md:px-6">
                <MergeChips onInsert={insertIntoDraft} />
                <MergeFieldHelp fields={MESSAGE_MERGE_FIELDS} values={composerValues} />
              </div>
            )}

            {seg.chars > 0 && (
              <div className="flex px-3 pt-2 md:px-6">
                <span
                  className="ml-auto"
                  style={{ font: '500 11.5px/1.4 var(--sans)', color: split || seg.segments > 3 ? 'var(--amber)' : 'var(--muted-2)' }}
                >
                  {seg.chars} chars · {seg.segments} segment{seg.segments === 1 ? '' : 's'}
                  {split
                    ? ` · ${culpritLabel} makes it UCS-2 — 70 per segment instead of 160`
                    : seg.encoding === 'ucs2'
                      ? ` · UCS-2 (${culpritLabel}) — 70 per segment`
                      : ''}
                </span>
              </div>
            )}

            <input
              ref={fileInputRef}
              type="file"
              accept={MMS_ACCEPT}
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) void addFiles(e.target.files);
                e.target.value = '';
              }}
            />

            {/* Behind the "+": merge fields, CLOZR's templates and Talkr's. Attach, GIF and emoji sit beside it, one tap each. */}
            {trayOpen && (
              <div className="flex flex-wrap items-center gap-2 px-3 pt-2 md:px-6">
                {clozrTemplates && (
                  <button type="button" className="tray-btn" aria-pressed={clozrPickerOpen} onClick={() => setClozrPickerOpen((v) => !v)}>
                    <Icon name="template" size={15} /> Templates
                  </button>
                )}
                {talkrScripts ? (
                  <button type="button" className="tray-btn" aria-pressed={templatesOpen} onClick={() => setTemplatesOpen((v) => !v)}>
                    <TalkrMark size={15} /> Talkr templates
                  </button>
                ) : null}
              </div>
            )}

            {/* flex-wrap so the GIF grid (flex-basis 100%, order 99) takes its own row under the composer. */}
            <div className="flex flex-wrap items-end gap-2 px-3 pb-3 pt-2 md:gap-2.5 md:px-6 md:pb-4">
              <button
                type="button"
                aria-label={trayOpen ? 'Hide templates' : 'Templates'}
                aria-expanded={trayOpen}
                onClick={() => setTrayOpen((v) => !v)}
                className="plus-btn"
              >
                <Icon name="plus" size={18} strokeWidth={2.4} style={{ transform: trayOpen ? 'rotate(45deg)' : 'none', transition: 'transform .15s ease' }} />
              </button>
              <button
                type="button"
                aria-label="Attach photo or file"
                title="Attach photo, video or file (MMS)"
                disabled={uploading || attachments.length >= MMS_MAX_FILES}
                onClick={() => fileInputRef.current?.click()}
                className="plus-btn disabled:cursor-not-allowed disabled:opacity-50"
                aria-pressed={attachments.length > 0}
              >
                <Icon name="paperclip" size={17} />
              </button>
              <GifButton
                className="plus-btn disabled:cursor-not-allowed disabled:opacity-50"
                disabled={attachments.length >= MMS_MAX_FILES}
                onPick={(g) => setAttachments((cur) => cur.some((a) => a.url === g.url) ? cur : [...cur, { url: g.url, previewUrl: g.preview, name: 'GIF', kind: 'image' }])}
              />
              {/* The phone's own keyboard has emoji; the button would only squeeze the box. */}
              {phone ? null : <EmojiButton onPick={insertIntoDraft} />}

              <div className="composer-pill flex flex-1 items-end gap-2">
                {/* MergeTextArea, not a bare textarea: `/` at a word boundary
                    opens the field picker, and while that list is open it keeps
                    Enter and Tab — so Enter still sends, except when the rep is
                    choosing a field, which is exactly the moment it must not.
                    The chips and the emoji picker keep inserting through
                    composerRef, which it fills. */}
                <div className="min-w-0 flex-1">
                  <MergeTextArea
                    textareaRef={composerRef}
                    value={draft}
                    rows={tallBox ? 3 : 1}
                    onChange={(next) => {
                      setDraft(next);
                      if (selectedTemplate && next !== selectedTemplate.body) setTemplateId('');
                    }}
                    values={composerValues}
                    fields={MESSAGE_MERGE_FIELDS}
                    onKeyDown={(e) => {
                      // Enter sends, Shift+Enter breaks the line — a text is one
                      // paragraph nine times in ten.
                      if (e.key === 'Enter' && !e.shiftKey && canSend) {
                        e.preventDefault();
                        void send();
                      }
                    }}
                    placeholder={attachments.length > 0 ? 'Add a caption (optional)' : 'Text Message · SMS'}
                    aria-label="Message"
                    // The pill draws the border; the field inside it is only text.
                    style={{
                      border: 'none',
                      borderRadius: 0,
                      background: 'transparent',
                      font: '400 16px/1.3 var(--sans)',
                      lineHeight: 1.3,
                      // One pane wide (beside the dialer) the single line was a slot; three lines read like a message box.
                      minHeight: tallBox ? 72 : undefined,
                      resize: 'none',
                      // Grows with the text and stops at five lines, in CSS where the browser can (FIELD_SIZING).
                      // Empty it stays at its rows: sized to content, a placeholder that wraps on a phone made it two lines tall.
                      fieldSizing: draft ? 'content' : 'fixed',
                      maxHeight: 120,
                      padding: '5px 0',
                    }}
                  />
                </div>
                {selectedTemplate && (
                  <button
                    type="button"
                    onClick={() => {
                      setTemplateId('');
                      setDraft('');
                    }}
                    aria-label="Clear template"
                    style={{ color: 'var(--muted-2)', cursor: 'pointer', paddingBottom: 6 }}
                  >
                    <Icon name="x" size={15} />
                  </button>
                )}
                <button
                  type="button"
                  aria-label="Send"
                  disabled={!canSend || sending}
                  onClick={() => void send()}
                  className="send-btn"
                >
                  <Icon name="send" size={15} strokeWidth={2.6} />
                </button>
              </div>
              {scheduled && (
                <SendLater key={editingRow?.id ?? 'new'} disabled={!canSend || sending} editing={!!editingRow} initial={editingRow ? new Date(editingRow.send_at) : null}
                  onPick={sendLater} onCancelEdit={() => { setEditingRow(null); setDraft('', draftKeyRef.current); }} />
              )}
            </div>
          </div>
          </div>
          </div>
        </div>

        {/* ── Templates: a third column on a wide screen, only once picked ── */}
        {templatesOpen && !onePane && (
          <div
            className="msg-side hidden min-h-0 flex-col gap-4 overflow-auto p-4 xl:flex xl:border-l xl:border-[var(--line)]"
            style={{ background: 'var(--panel)' }}
          >
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setTemplatesOpen(false)}
                style={{ font: '600 11.5px/1 var(--sans)', color: 'var(--accent)', cursor: 'pointer' }}
              >
                Close
              </button>
            </div>
            {templatePanel}
          </div>
        )}
      </div>
      </div>
    </>
  );
}

/* ── Row ──────────────────────────────────────────────────────────────────── */

/**
 * An iOS Messages row: the unread dot, the name bold with the time and a
 * chevron at the right, two lines of preview, and a hairline under the text.
 * Talkr's vocabulary (type, heat, status, tags, rep) and the CLOZR record
 * ride underneath in small type.
 */
const ConversationRow = memo(function ConversationRow({
  c,
  unread = c.unread_count > 0,
  record,
  blast = null,
  now,
  name,
  active,
  onOpen,
  onNamed,
}: {
  c: ConversationDto;
  unread?: boolean;
  /** undefined outside CLOZR; null when no CLOZR record has this number. */
  record?: ClozrRecord | null;
  /** CLOZR: the deal blasts that reached them (lib/inbox-blast-tags). */
  blast?: BlastTag | null;
  now: number | null;
  name: string | null;
  active: boolean;
  /** Both take the row's own thread or number, so one function serves every row and a row redraws only when it changes. */
  onOpen: (c: ConversationDto) => void;
  onNamed: (number: string, contact: ContactDto) => void;
}) {
  const zone = zoneForNumber(c.their_number);
  const status = pick(CONTACT_STATUSES, c.contact_status);
  const failed = c.last_message !== null && FAILED_STATUSES.has(c.last_message.status);
  const place = [c.lead_city, c.lead_state].filter(Boolean).join(', ');
  const recordText = record
    ? [!c.contact_type && (record.kind === 'seller' ? 'Seller' : 'Buyer'), record.name !== (name ?? record.name) && record.name, record.address].filter(Boolean).join(' · ')
    : '';
  const meta = [c.assigned_user_name, place, zone && now !== null ? `${tzTime(zone, now)} local` : c.lead_status].filter(Boolean).join(' · ');

  return (
    // The row is a button, so the Add-contact affordance is a sibling rather
    // than a nested button.
    <div className="ios-row group flex items-stretch" data-active={active || undefined} style={{ background: active ? 'var(--accent-soft)' : 'var(--panel)' }}>
      <button
        type="button"
        onClick={() => onOpen(c)}
        className="msg-row-btn flex min-w-0 flex-1 items-start gap-2 py-2 pl-1.5 pr-2 text-left"
        style={{ background: 'transparent', cursor: 'pointer' }}
      >
        <span
          aria-label={unread ? `${Math.max(1, c.unread_count)} unread` : undefined}
          style={{ width: 10, height: 10, borderRadius: '50%', background: unread ? 'var(--accent)' : 'transparent', flexShrink: 0, alignSelf: 'center' }}
        />
        <span className="ios-row-body flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-1.5">
            <span className="mr-auto truncate" style={{ font: '600 15px/1.25 var(--sans)', color: 'var(--text)' }}>
              {/* Talkr's contact name, else the CLOZR record's: most threads have no Talkr contact. */}
              <ThreadName name={name ?? record?.name} phone={c.their_number} />
            </span>
            <span style={{ font: '400 12.5px/1 var(--sans)', color: 'var(--muted-2)', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{timeShort(c.last_message_at)}</span>
            <Icon name="chevron-right" size={13} style={{ color: '#c7c7cc' }} />
          </span>

          {/* One line: the whole text is the thread a click away (and in the title). */}
          <span className="truncate" title={preview(c.last_message)} style={{ font: '400 13.5px/1.3 var(--sans)', color: 'var(--muted-2)' }}>
            {c.last_message?.direction === 'outbound' && 'You: '}
            {preview(c.last_message)}
          </span>

          {/* Who this is, at a glance: the Contacts vocabulary, same colours, and any deal blast that reached them. */}
          {(c.contact_type || c.temperature || status || failed || blast) && (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-0.5">
              {c.contact_type && <TypeBadge type={c.contact_type} />}
              {c.temperature &&
                (c.temperature_score !== null ? (
                  <TemperatureBadge temperature={c.temperature} score={c.temperature_score} />
                ) : (
                  <span className="inline-flex items-center gap-1.5">
                    <TempDot temperature={c.temperature} />
                    <span style={{ font: '700 11px/1 var(--sans)' }}>{TEMP_LABEL[c.temperature]}</span>
                  </span>
                ))}
              {status && <StatusMark status={status} />}
              {failed && (
                <span className="inline-flex items-center gap-1" style={{ font: '700 11px/1 var(--sans)', color: 'var(--red)' }}>
                  <Icon name="x" size={10} strokeWidth={2.6} />
                  Not delivered
                </span>
              )}
              {blast ? <><ProspectChip tag={blast} /><BlastChip tag={blast} /></> : null}
            </span>
          )}

          {/* One meta line: the record's address (the badge and the name above already say who), tags, owner, where and their time. */}
          {(recordText || record === null || c.tags.length > 0 || meta) && (
            <span className="flex min-w-0 items-center gap-1" style={{ font: '400 11.5px/1.3 var(--sans)', color: 'var(--muted-2)' }}>
              {record === null ? <span className="shrink-0"><NotHere phone={c.their_number} /></span> : null}
              {recordText ? (
                <span className="truncate" title={recordText} style={{ fontWeight: 600, color: record?.kind === 'seller' ? '#15803d' : '#1d4ed8', flexShrink: 1 }}>{recordText}</span>
              ) : null}
              {c.tags.slice(0, 2).map((t) => (
                <TagChip key={t}>{t}</TagChip>
              ))}
              {c.tags.length > 2 && <span className="shrink-0">+{c.tags.length - 2}</span>}
              {meta ? <span className="truncate" title={meta}>{recordText || record === null ? `· ${meta}` : meta}</span> : null}
            </span>
          )}
        </span>
      </button>

      {!name && (
        // Always there on a phone; on a desk it appears on hover or when it
        // takes focus from the keyboard.
        <span className="flex shrink-0 items-center pr-3 transition-opacity md:opacity-0 md:focus-within:opacity-100 md:group-hover:opacity-100">
          <AddContactButton size="icon" phone={c.their_number} onCreated={(contact) => onNamed(c.their_number, contact)} />
        </span>
      )}
    </div>
  );
});

/** Tag (or address) filter: typed, committed on Enter or blur, cleared with the ×. */
function TagFilter({ value, onChange, label = 'Tag' }: { value: string; onChange: (tag: string) => void; label?: string }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <span className="inline-flex min-w-0 items-center" style={{ ...FIELD, padding: '0 6px 0 10px' }}>
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => {
          if (draft.trim() !== value) onChange(draft.trim());
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        placeholder={label}
        aria-label={`Filter by ${label.toLowerCase()}`}
        className="min-w-0 flex-1 bg-transparent outline-none"
        style={{ font: '500 12px/1 var(--sans)', padding: '8px 0' }}
      />
      {value && (
        <button type="button" aria-label={`Clear ${label.toLowerCase()} filter`} onClick={() => onChange('')} style={{ color: 'var(--muted-2)', cursor: 'pointer' }}>
          <Icon name="x" size={13} />
        </button>
      )}
    </span>
  );
}
