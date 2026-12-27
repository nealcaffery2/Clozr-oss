// Signr's read of a contract: which of the five stages it has reached, who it
// is waiting on and for how long, and which view it belongs in. Pure, so the
// list, the timeline and the demo all agree.
import type { ContractRow } from '@/lib/contracts';

export type Signer = {
  contract_id: number; role: string; label: string | null; name: string | null; email: string | null; status: string;
  signed_at: string | null; viewed_at: string | null; view_seconds: number | null; recipient_type?: string | null; last_delivery_status?: string | null;
};

export const STAGES = ['Drafted', 'Sent', 'Opened', 'Signing', 'Signed'] as const;
export type View = 'needs' | 'drafts' | 'waiting' | 'soon' | 'done' | 'closed' | 'all';
export const VIEWS: { id: View; label: string }[] = [
  { id: 'needs', label: 'Needs you' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'waiting', label: 'Waiting on others' },
  { id: 'soon', label: 'Expiring soon' },
  { id: 'done', label: 'Signed' },
  { id: 'closed', label: 'Voided, declined, expired' },
  { id: 'all', label: 'All documents' },
];
export const SHORT_KIND: Record<string, string> = {
  psa: 'PSA', assignment: 'ASG', amendment: 'AMD', termination: 'TRM', option: 'OPT', novation: 'NOV', jv: 'JV', disclosure: 'DSC', addendum: 'ADD', offer: 'OFR', other: 'DOC',
};

/** Not sent yet (or sent back to fix): every draft stays listed under Drafts, newest edit first. */
export const isDraft = (c: Pick<ContractRow, 'status'>) => c.status === 'draft' || c.status === 'uploaded';

/** Out for signature and the signing links stop within three days: the amber warning and the Expiring soon view. */
export const expiringSoon = (c: Pick<ContractRow, 'status' | 'expires_at'>, now: number) => ['sent', 'viewed'].includes(c.status) && !!c.expires_at && Date.parse(c.expires_at) - now < 3 * 864e5;

const DEAD = ['voided', 'declined', 'rejected', 'expired'];
const OUT = ['sent', 'viewed'];
/** Signers that hold a contract up: CC, viewers and approvers never do. */
export const holds = (s: Signer) => !['cc', 'viewer', 'approver'].includes(s.recipient_type ?? '') && s.status !== 'delegated';

export type Read = {
  /** 0..4, the last stage reached. */
  stage: number;
  dead: boolean;
  signed: number; total: number;
  /** Who has it now, in a few words: "Maria Delgado", "you", "nobody". */
  on: string;
  /** Since when they have had it (ms epoch), null when nothing is waiting. */
  since: number | null;
  view: Exclude<View, 'all' | 'soon'>;
  /** The first signer still to sign. */
  next: Signer | null;
  bounced: boolean;
};

const t = (s: string | null | undefined) => (s ? Date.parse(s) : NaN);

export function readContract(c: ContractRow, signers: Signer[]): Read {
  const mine = signers.filter((s) => s.contract_id === c.id && holds(s));
  const signed = mine.filter((s) => s.status === 'signed').length;
  const total = mine.length;
  const next = mine.find((s) => s.status !== 'signed' && s.status !== 'declined') ?? null;
  // Acme Homes often signs as it sends: those signatures do not mean the other side has opened or signed.
  const sentAt = t(c.sent_at);
  const presigned = (s: Signer) => s.status === 'signed' && (Number.isNaN(sentAt) || t(s.signed_at) <= sentAt + 5 * 60e3);
  const them = mine.filter((s) => !presigned(s));
  const opened = them.some((s) => s.viewed_at || s.status === 'signed');
  const dead = DEAD.includes(c.status);
  const done = c.status === 'completed';
  const stage = done ? 4 : them.some((s) => s.status === 'signed') ? 3 : opened && c.sent_at ? 2 : c.sent_at ? 1 : 0;
  const bounced = mine.some((s) => ['bounced', 'failed', 'complained'].includes(s.last_delivery_status ?? ''));
  const lastSign = Math.max(...mine.map((s) => t(s.signed_at)).filter((x) => !Number.isNaN(x)), -Infinity);
  const ours = !c.sent_at || ['awaiting_approval', 'error'].includes(c.status) || bounced;
  const view: Read['view'] = done ? 'done' : dead ? 'closed' : ours ? 'needs' : OUT.includes(c.status) || c.sent_at ? 'waiting' : 'needs';
  const on = done || dead ? 'nobody' : view === 'needs' ? 'you' : next?.name || next?.label || 'the signers';
  const since = done || dead ? null
    : view === 'needs' ? t(c.updated_at) || t(c.created_at)
    : Math.max(t(c.sent_at) || 0, Number.isFinite(lastSign) ? lastSign : 0) || null;
  return { stage, dead, signed, total, on, since, view, next, bounced };
}

/** "6d", "4h", "12m": the waiting counter. */
export function age(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** What the row says under the counter. */
export function waitWord(c: ContractRow, r: Read) {
  if (r.view === 'done') return 'signed';
  if (r.dead) return c.status === 'expired' ? 'expired' : c.status === 'voided' ? 'voided' : 'declined';
  if (r.bounced) return 'link bounced';
  if (c.status === 'awaiting_approval') return 'to approve';
  if (!c.sent_at) return 'draft';
  if (r.stage === 1) return 'not opened';
  return `on ${r.on.split(' ')[0]}`;
}

export const fmtDay = (s: string | null | undefined) => (s ? new Date(s).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '');
export const fmtWhen = (s: string | null | undefined) => (s ? new Date(s).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');

/** One line on the activity timeline. */
export type Moment = { id: string; at: string; what: string; who?: string | null; detail?: string | null; tone: 'ink' | 'done' | 'warn' | 'bad' | 'plain' };

type TimelineRaw = {
  events?: { id: number; event: string; created_at: string; actor_type?: string | null; signer_id?: number | null; payload?: unknown; user_agent?: string | null }[];
  deliveries?: { id: number; channel: string; status: string; to_address: string | null; created_at: string; error?: string | null }[];
  recipients?: { id: number; name: string | null; label: string | null }[];
};
const EVENT_WORD: Record<string, [string, Moment['tone']]> = {
  sent: ['Sent', 'plain'], viewed: ['Opened', 'plain'], consented: ['Agreed to sign electronically', 'plain'], signed: ['Signed', 'ink'], declined: ['Declined', 'bad'],
  voided: ['Voided', 'bad'], reminded: ['Reminder sent', 'plain'], expired: ['Expired', 'warn'], expiry_extended: ['Deadline extended', 'plain'], delegated: ['Handed to someone else', 'plain'],
  recipient_added: ['Recipient added', 'plain'], recipient_updated: ['Recipient changed', 'plain'], delivery_failed: ['Delivery failed', 'bad'], downloaded: ['Downloaded', 'plain'],
  code_sent: ['Access code sent', 'plain'], access_denied: ['Wrong access code', 'warn'], filled: ['Fields filled in', 'plain'], filed: ['Filed', 'plain'], renamed: ['Renamed', 'plain'],
  completed: ['Fully signed', 'done'], created: ['Created', 'plain'], approved: ['Approved', 'ink'], rejected: ['Rejected', 'bad'], extracted: ['Terms read off the PDF', 'plain'],
};
const device = (ua: string | null | undefined) => (!ua ? null : /iphone/i.test(ua) ? 'iPhone' : /android/i.test(ua) ? 'Android' : /ipad/i.test(ua) ? 'iPad' : /mac/i.test(ua) ? 'Mac' : /windows/i.test(ua) ? 'Windows' : null);

/** docs-plus `timeline` as the lines Signr draws, newest first. */
export function moments(raw: TimelineRaw, hasOfflineSigners = false): Moment[] {
  const who = new Map((raw.recipients ?? []).map((r) => [r.id, r.name || r.label]));
  // Live watch's page turns and field focus are stored, but would flood the activity list.
  const out: Moment[] = (raw.events ?? []).filter((e) => e.event !== 'page' && e.event !== 'field').map((e) => {
    const [what, tone] = EVENT_WORD[e.event] ?? [e.event.replace(/_/g, ' '), 'plain' as const];
    return { id: `e${e.id}`, at: e.created_at, what: e.event === 'completed' && hasOfflineSigners ? 'Signed in Signr' : what, tone, who: e.signer_id ? who.get(e.signer_id) ?? null : e.actor_type === 'system' ? 'Signr' : null, detail: device(e.user_agent) };
  });
  for (const d of raw.deliveries ?? []) {
    if (!['bounced', 'failed', 'complained'].includes(d.status)) continue;
    out.push({ id: `d${d.id}`, at: d.created_at, what: `${d.channel === 'sms' ? 'Text' : 'Email'} ${d.status}`, who: d.to_address, detail: d.error ?? null, tone: 'bad' });
  }
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

/** The moments a contract's own columns already tell, for the demo and as a fallback. */
export function momentsFromRow(c: ContractRow, signers: Signer[]): Moment[] {
  const out: Moment[] = [{ id: 'c', at: c.created_at, what: 'Drafted', tone: 'plain' }];
  if (c.sent_at) out.push({ id: 's', at: c.sent_at, what: 'Sent', tone: 'plain' });
  for (const s of signers.filter((x) => x.contract_id === c.id)) {
    if (s.viewed_at) out.push({ id: `v${s.role}`, at: s.viewed_at, what: 'Opened', who: s.name, detail: s.view_seconds ? `${Math.max(1, Math.round(s.view_seconds / 60))} min reading` : null, tone: 'plain' });
    if (s.signed_at) out.push({ id: `g${s.role}`, at: s.signed_at, what: 'Signed', who: s.name, tone: 'ink' });
    if (['bounced', 'failed', 'complained'].includes(s.last_delivery_status ?? '') && c.sent_at) out.push({ id: `b${s.role}`, at: c.sent_at, what: `Link ${s.last_delivery_status}`, who: s.name, detail: s.email, tone: 'bad' });
  }
  if (c.completed_at) out.push({ id: 'done', at: c.completed_at, what: c.has_offline_signers ? 'Signed in Signr' : 'Fully signed', tone: 'done' });
  if (DEAD.includes(c.status)) out.push({ id: 'dead', at: c.updated_at, what: c.status === 'expired' ? 'Expired' : c.status === 'voided' ? 'Voided' : 'Declined', tone: 'bad' });
  return out.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
