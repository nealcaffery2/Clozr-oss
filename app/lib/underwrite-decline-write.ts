// Writes an underwrite decline notice: a draft on the deal, a Gmail send, or
// a skip. The decision is planDeclineNotice. Sending uses the signed-in
// member's Gmail (lib/google.ts sendEmail), the same path as the composer.

import { sendEmail, type SendEmailInput } from './google';
import { loadSettings, saveSettings } from './integrations';
import { logActivity } from './crm-write';
import { supabase } from './supabase';
import {
  DECLINE_DRAFTS_EVENT, dealForSellerDecline, declineResultLine, declineSettingsValue, isPortalDeal, parseDeclineSettings, planDeclineNotice, rankSubmitters,
  type DeclinePlan, type DeclineSettings, type NoticeStatus, type PartyBits, type PriorNotice, type VendorBits,
} from './underwrite-decline';

export type DeclineCapture = { reason: string; note: string; privateNote?: string };

export type DeclineQueueResult = {
  off: boolean;
  drafted: number;
  sent: number;
  skipped: { code: string; detail: string }[];
  line: string | null;
};

type DealRow = {
  id: number;
  seller_id: number | null;
  lead_source: string | null;
  source: string | null;
  property_id: number | null;
  lead_stage: string | null;
  archived_at: string | null;
  submitted_at: string | null;
};

const empty = (off: boolean): DeclineQueueResult => ({ off, drafted: 0, sent: 0, skipped: [], line: null });

function finish(r: Omit<DeclineQueueResult, 'line'>): DeclineQueueResult {
  const line = declineResultLine(r);
  if (typeof window !== 'undefined' && !r.off && (r.drafted || r.sent)) {
    window.dispatchEvent(new CustomEvent(DECLINE_DRAFTS_EVENT));
  }
  return { ...r, line };
}

const addrOf = (
  prop: { line1: string | null; city: string | null; state: string | null; zip: string | null } | undefined,
  fallback: string | null,
) => {
  if (prop?.line1) {
    const city = [prop.city, prop.state].filter(Boolean).join(', ');
    const tail = [city, prop.zip].filter(Boolean).join(' ');
    return tail ? `${prop.line1}, ${tail}` : prop.line1;
  }
  return (fallback ?? '').trim() || 'the property';
};

async function loadDeals(workspaceId: number, dealIds: number[], sellerIds: number[]): Promise<DealRow[]> {
  if (!supabase) return [];
  const byId = new Map<number, DealRow>();
  if (dealIds.length) {
    const { data } = await supabase.from('deals')
      .select('id,seller_id,lead_source,source,property_id,lead_stage,archived_at,submitted_at')
      .eq('workspace_id', workspaceId).in('id', dealIds);
    for (const row of (data ?? []) as DealRow[]) byId.set(row.id, row);
  }
  if (sellerIds.length) {
    const { data } = await supabase.from('deals')
      .select('id,seller_id,lead_source,source,property_id,lead_stage,archived_at,submitted_at')
      .eq('workspace_id', workspaceId).in('seller_id', sellerIds).order('submitted_at', { ascending: false });
    const grouped = new Map<number, DealRow[]>();
    for (const row of (data ?? []) as DealRow[]) {
      if (row.seller_id == null || byId.has(row.id)) continue;
      const list = grouped.get(row.seller_id) ?? [];
      list.push(row);
      grouped.set(row.seller_id, list);
    }
    for (const rows of grouped.values()) {
      const pick = dealForSellerDecline(rows);
      if (pick) byId.set(pick.id, pick);
    }
  }
  return [...byId.values()];
}

/**
 * After a move to Underwrite Declined. Flag off logs the reason on the deal
 * and sends nothing. On, it drafts or sends one notice per deal.
 */
export async function queueUnderwriteDeclines(input: {
  workspaceId: number;
  userId: string | null;
  reason: string;
  note?: string | null;
  /** Team only. Saved on the deal, never emailed. */
  privateNote?: string | null;
  dealIds?: number[];
  sellerIds?: number[];
}): Promise<DeclineQueueResult> {
  if (!supabase) return empty(true);
  const settings = parseDeclineSettings((await loadSettings(input.workspaceId)).underwrite_decline);
  const dealIds = [...new Set((input.dealIds ?? []).filter((n) => Number.isFinite(n)))];
  const sellerIds = [...new Set((input.sellerIds ?? []).filter((n) => Number.isFinite(n)))];
  const deals = await loadDeals(input.workspaceId, dealIds, sellerIds);
  if (!deals.length) {
    if (deliveryModeOff(settings)) return empty(true);
    return finish({ off: false, drafted: 0, sent: 0, skipped: [{ code: 'no_submitter', detail: 'No deal to attach the notice to.' }] });
  }
  const ids = deals.map((d) => d.id);
  // The record shows these (UnderwriteDeclineCard), whatever the email setting says.
  await saveDeclineOnDeals(input.workspaceId, ids, {
    reason: input.reason, note: input.note ?? '', privateNote: input.privateNote ?? '', by: input.userId,
  });
  const propIds = [...new Set(deals.map((d) => d.property_id).filter((n): n is number => n != null))];
  const sellerIdList = [...new Set(deals.map((d) => d.seller_id).filter((n): n is number => n != null))];
  const [propQ, partyQ, sellerQ, priorQ] = await Promise.all([
    propIds.length
      ? supabase.from('properties').select('id,line1,city,state,zip').in('id', propIds)
      : Promise.resolve({ data: [] as { id: number; line1: string | null; city: string | null; state: string | null; zip: string | null }[] }),
    supabase.from('deal_parties').select('deal_id,role,email,name,company,vendor_id').in('deal_id', ids),
    sellerIdList.length
      ? supabase.from('sellers').select('id,name,email,source,tags,property_address').in('id', sellerIdList)
      : Promise.resolve({ data: [] as SellerBits[] }),
    supabase.from('underwrite_decline_notices').select('deal_id,submitter_email,status').in('deal_id', ids),
  ]);
  const props = new Map((propQ.data ?? []).map((p) => [p.id, p] as const));
  const parties = (partyQ.data ?? []) as { deal_id: number; role: string; email: string | null; name: string | null; company: string | null; vendor_id: number | null }[];
  const vendorIds = [...new Set(parties.map((p) => p.vendor_id).filter((n): n is number => n != null))];
  const vendorQ = vendorIds.length
    ? await supabase.from('vendors').select('id,business_name,contact_name,email').in('id', vendorIds)
    : { data: [] as { id: number; business_name: string; contact_name: string | null; email: string | null }[] };
  const vendors: VendorBits[] = (vendorQ.data ?? []).map((v) => ({
    id: v.id, email: v.email, name: v.contact_name, company: v.business_name,
  }));
  const sellers = new Map(((sellerQ.data ?? []) as SellerBits[]).map((s) => [s.id, s] as const));
  const priorByDeal = new Map<number, PriorNotice[]>();
  for (const row of (priorQ.data ?? []) as { deal_id: number; submitter_email: string; status: NoticeStatus }[]) {
    const list = priorByDeal.get(row.deal_id) ?? [];
    list.push({ email: row.submitter_email, status: row.status });
    priorByDeal.set(row.deal_id, list);
  }

  const result = { off: deliveryModeOff(settings), drafted: 0, sent: 0, skipped: [] as { code: string; detail: string }[] };
  for (const deal of deals) {
    const seller = deal.seller_id != null ? sellers.get(deal.seller_id) : undefined;
    const address = addrOf(deal.property_id != null ? props.get(deal.property_id) : undefined, seller?.property_address ?? null);
    const dealParties: PartyBits[] = parties.filter((p) => p.deal_id === deal.id).map((p) => ({
      role: p.role, email: p.email, name: p.name, company: p.company, vendorId: p.vendor_id,
    }));
    const portal = isPortalDeal({
      source: deal.source,
      leadSource: deal.lead_source,
      company: dealParties.find((p) => p.role === 'wholesaler')?.company,
      sellerSource: seller?.source,
      sellerName: seller?.name,
      tags: seller?.tags,
    });
    const submitters = rankSubmitters({
      parties: dealParties,
      vendors,
      seller: seller ? { email: seller.email, name: seller.name } : null,
    });
    if (result.off) {
      await logActivity(input.workspaceId, 'deal', deal.id, 'stage', 'Underwrite declined', reasonBody(input.reason, input.note), input.userId);
      continue;
    }
    const plan = planDeclineNotice({
      settings,
      reason: input.reason,
      note: input.note,
      address,
      portal,
      submitters,
      prior: priorByDeal.get(deal.id) ?? [],
    });
    const outcome = await applyPlan({
      workspaceId: input.workspaceId,
      userId: input.userId,
      deal,
      plan,
      reason: input.reason.trim(),
      note: (input.note ?? '').trim(),
    });
    if (outcome === 'drafted') result.drafted += 1;
    else if (outcome === 'sent') result.sent += 1;
    else if (outcome === 'skipped') {
      result.skipped.push(plan.action === 'skip'
        ? { code: plan.code, detail: plan.detail }
        : { code: 'duplicate', detail: 'This deal already has a decline notice for that address.' });
    }
  }
  return finish(result);
}

function deliveryModeOff(s: DeclineSettings) {
  return !s.enabled;
}

function reasonBody(reason: string, note?: string | null): string | undefined {
  return [reason.trim(), (note ?? '').trim()].filter(Boolean).join('\n\n') || undefined;
}

async function applyPlan(input: {
  workspaceId: number;
  userId: string | null;
  deal: DealRow;
  plan: DeclinePlan;
  reason: string;
  note: string;
}): Promise<'drafted' | 'sent' | 'skipped' | 'none'> {
  const { plan, deal } = input;
  if (plan.action === 'none') {
    if (plan.code === 'no_reason') return 'none';
    await logActivity(input.workspaceId, 'deal', deal.id, 'stage', 'Underwrite declined', reasonBody(input.reason, input.note), input.userId);
    return 'none';
  }
  if (plan.action === 'skip') {
    await insertNotice({
      workspaceId: input.workspaceId, userId: input.userId, deal, plan, reason: input.reason, note: input.note, status: 'skipped',
    });
    await logActivity(
      input.workspaceId, 'deal', deal.id, 'email', 'Decline notice not sent',
      `${plan.detail}${plan.email ? ` (${plan.email})` : ''}\n\n${input.reason}`, input.userId,
    );
    return 'skipped';
  }
  const id = await insertNotice({
    workspaceId: input.workspaceId, userId: input.userId, deal, plan, reason: input.reason, note: input.note, status: 'draft',
  });
  if (id == null) {
    await logActivity(input.workspaceId, 'deal', deal.id, 'email', 'Decline notice already on this deal', plan.email, input.userId);
    return 'skipped';
  }
  if (plan.action === 'draft') {
    await logActivity(
      input.workspaceId, 'deal', deal.id, 'email', `Decline notice drafted for ${plan.email}`,
      `${plan.subject}\n\n${plan.text}`, input.userId,
    );
    return 'drafted';
  }
  const sent = await deliverNotice({
    workspaceId: input.workspaceId, noticeId: id, dealId: deal.id, sellerId: deal.seller_id,
    to: plan.email, subject: plan.subject, text: plan.text, html: plan.html, userId: input.userId,
  });
  return sent ? 'sent' : 'drafted';
}

async function insertNotice(input: {
  workspaceId: number;
  userId: string | null;
  deal: DealRow;
  plan: DeclinePlan;
  reason: string;
  note: string;
  status: 'draft' | 'skipped';
}): Promise<number | null> {
  if (!supabase || (input.plan.action !== 'draft' && input.plan.action !== 'send' && input.plan.action !== 'skip')) return null;
  const email = input.plan.action === 'skip'
    ? (input.plan.email ?? `skipped+${input.deal.id}@decline.invalid`)
    : input.plan.email;
  const subject = input.plan.action === 'skip' ? 'Decline notice not sent' : input.plan.subject;
  const text = input.plan.action === 'skip' ? input.plan.detail : input.plan.text;
  const html = input.plan.action === 'skip' ? `<p>${input.plan.detail}</p>` : input.plan.html;
  const { data, error } = await supabase.from('underwrite_decline_notices').insert({
    workspace_id: input.workspaceId,
    deal_id: input.deal.id,
    seller_id: input.deal.seller_id,
    submitter_email: email,
    submitter_name: input.plan.action === 'skip' ? null : input.plan.name || null,
    submitter_company: input.plan.action === 'skip' ? null : input.plan.company || null,
    reason: input.reason,
    note: input.note || null,
    subject,
    body_text: text,
    body_html: html,
    status: input.status,
    skip_reason: input.plan.action === 'skip' ? input.plan.code : null,
    mode: input.plan.action === 'send' ? 'send' : 'draft',
    created_by: input.userId,
  }).select('id').maybeSingle();
  if (error) {
    if (error.code === '23505') return null;
    return null;
  }
  return data?.id ?? null;
}

async function deliverNotice(input: {
  workspaceId: number;
  noticeId: number;
  dealId: number;
  sellerId: number | null;
  to: string;
  subject: string;
  text: string;
  html: string;
  userId: string | null;
}): Promise<boolean> {
  if (!supabase) return false;
  const sent = await sendEmail(input.workspaceId, {
    to: input.to,
    subject: input.subject,
    body_text: input.text,
    body_html: input.html,
    deal_id: input.dealId,
    seller_id: input.sellerId,
    track: false,
    kind: 'one_to_one',
    signature: false,
  } as SendEmailInput);
  if (!sent.ok || sent.data.ok === false) {
    const message = sent.ok ? (sent.data.message || 'Gmail did not send it.') : sent.message;
    await supabase.from('underwrite_decline_notices').update({
      error: message, updated_at: new Date().toISOString(),
    }).eq('id', input.noticeId);
    await logActivity(input.workspaceId, 'deal', input.dealId, 'email', `Decline notice saved for review (${input.to})`, message, input.userId);
    return false;
  }
  await supabase.from('underwrite_decline_notices').update({
    status: 'sent',
    sent_at: new Date().toISOString(),
    sent_communication_id: sent.data.communication_id ?? null,
    error: null,
    updated_at: new Date().toISOString(),
  }).eq('id', input.noticeId).eq('status', 'draft');
  await logActivity(input.workspaceId, 'deal', input.dealId, 'email', `Decline notice sent to ${input.to}`, input.subject, input.userId);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DECLINE_DRAFTS_EVENT));
  return true;
}

export type DeclineDraft = {
  id: number;
  dealId: number;
  to: string;
  name: string;
  subject: string;
  text: string;
  reason: string;
};

export async function loadDeclineDrafts(workspaceId: number, q: { dealId?: number | null; sellerId?: number | null }): Promise<DeclineDraft[]> {
  if (!supabase) return [];
  const filters: string[] = [];
  if (q.dealId != null) filters.push(`deal_id.eq.${q.dealId}`);
  if (q.sellerId != null) filters.push(`seller_id.eq.${q.sellerId}`);
  if (!filters.length) return [];
  const { data } = await supabase.from('underwrite_decline_notices')
    .select('id,deal_id,submitter_email,submitter_name,subject,body_text,reason')
    .eq('workspace_id', workspaceId).eq('status', 'draft').or(filters.join(','))
    .order('created_at', { ascending: false }).limit(8);
  return (data ?? []).map((r) => ({
    id: r.id, dealId: r.deal_id, to: r.submitter_email, name: r.submitter_name ?? '', subject: r.subject, text: r.body_text, reason: r.reason,
  }));
}

/** Send a draft from the record. One click. The body on screen is what goes. */
export async function sendDeclineDraft(workspaceId: number, draft: { id: number; subject: string; text: string }, userId: string | null): Promise<{ ok: boolean; message: string }> {
  if (!supabase) return { ok: false, message: 'Supabase is not configured.' };
  const { data, error } = await supabase.from('underwrite_decline_notices')
    .select('id,deal_id,seller_id,submitter_email,status,body_html')
    .eq('id', draft.id).eq('workspace_id', workspaceId).maybeSingle();
  if (error || !data) return { ok: false, message: error?.message || 'That draft is gone.' };
  if (data.status !== 'draft') return { ok: false, message: 'That notice was already sent.' };
  const text = draft.text.trim();
  const subject = draft.subject.trim();
  if (!subject || !text) return { ok: false, message: 'The subject and the note both need words.' };
  const html = text.split(/\n{2,}/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>')}</p>`).join('');
  await supabase.from('underwrite_decline_notices').update({
    subject, body_text: text, body_html: html, updated_at: new Date().toISOString(),
  }).eq('id', draft.id).eq('status', 'draft');
  const ok = await deliverNotice({
    workspaceId, noticeId: data.id, dealId: data.deal_id, sellerId: data.seller_id,
    to: data.submitter_email, subject, text, html, userId,
  });
  return ok ? { ok: true, message: `Sent to ${data.submitter_email}` } : { ok: false, message: 'Gmail did not send it. The draft is still on the deal.' };
}

export async function cancelDeclineDraft(workspaceId: number, id: number, userId: string | null): Promise<{ ok: boolean; message: string }> {
  if (!supabase) return { ok: false, message: 'Supabase is not configured.' };
  const { data, error } = await supabase.from('underwrite_decline_notices')
    .update({ status: 'cancelled', updated_at: new Date().toISOString() })
    .eq('id', id).eq('workspace_id', workspaceId).eq('status', 'draft')
    .select('deal_id,submitter_email').maybeSingle();
  if (error) return { ok: false, message: error.message };
  if (!data) return { ok: false, message: 'That draft is already gone.' };
  await logActivity(workspaceId, 'deal', data.deal_id, 'email', `Decline notice discarded (${data.submitter_email})`, undefined, userId);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DECLINE_DRAFTS_EVENT));
  return { ok: true, message: 'Decline notice discarded.' };
}

export async function loadDeclineSettings(workspaceId: number): Promise<DeclineSettings> {
  const raw = (await loadSettings(workspaceId)).underwrite_decline;
  return parseDeclineSettings(raw);
}

export async function saveDeclineSettings(workspaceId: number, current: DeclineSettings, next: { enabled: boolean; subject: string; body: string }): Promise<{ ok: boolean; message?: string }> {
  return saveSettings(workspaceId, { underwrite_decline: declineSettingsValue(current, next) });
}

type SellerBits = {
  id: number;
  name: string;
  email: string | null;
  source: string | null;
  tags: string[] | null;
  property_address: string | null;
};

/**
 * The reason (and note) typed when this deal last went to Underwrite Declined,
 * for the Offer declined email: a notice row when the setting is on, else the
 * activity line the move always writes. Null when it never went there with one.
 */
export async function lastUnderwriteDecline(workspaceId: number, dealId: number): Promise<{ reason: string; note: string } | null> {
  if (!supabase) return null;
  // The deal's own fields first (migration 510): the public note only, never the personal one.
  const own = await loadDealDecline(workspaceId, dealId);
  if (own?.reason) return { reason: own.reason, note: own.note };
  const [notice, line] = await Promise.all([
    supabase.from('underwrite_decline_notices').select('reason, note, created_at')
      .eq('workspace_id', workspaceId).eq('deal_id', dealId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('activity').select('body, created_at')
      .eq('workspace_id', workspaceId).eq('entity_type', 'deal').eq('entity_id', dealId).eq('title', 'Underwrite declined')
      .order('created_at', { ascending: false }).limit(1).maybeSingle(),
  ]);
  const n = notice.data as { reason: string; note: string | null; created_at: string } | null;
  const a = line.data as { body: string | null; created_at: string } | null;
  if (n && (!a || n.created_at >= a.created_at)) return n.reason.trim() ? { reason: n.reason.trim(), note: (n.note ?? '').trim() } : null;
  if (!a?.body?.trim()) return null;
  // reasonBody wrote "reason\n\nnote".
  const [reason, ...rest] = a.body.trim().split(/\n\n/);
  return { reason: reason.trim(), note: rest.join('\n\n').trim() };
}

export type DealDecline = {
  stage: string | null;
  reason: string;
  /** Public: what the submitter is told beyond the reason. */
  note: string;
  /** Personal: team only. */
  privateNote: string;
  by: string | null;
  byName: string;
  at: string | null;
};

const DECLINE_COLS = 'lead_stage,underwrite_decline_reason,underwrite_decline_note,underwrite_decline_private_note,underwrite_declined_by,underwrite_declined_at';

/** The decline on one deal: the reason and both notes, who and when. Null when the deal is gone. */
export async function loadDealDecline(workspaceId: number, dealId: number): Promise<DealDecline | null> {
  if (!supabase) return null;
  const { data } = await supabase.from('deals').select(DECLINE_COLS as never)
    .eq('workspace_id', workspaceId).eq('id', dealId).maybeSingle();
  const r = data as unknown as {
    lead_stage: string | null; underwrite_decline_reason: string | null; underwrite_decline_note: string | null;
    underwrite_decline_private_note: string | null; underwrite_declined_by: string | null; underwrite_declined_at: string | null;
  } | null;
  if (!r) return null;
  let byName = '';
  if (r.underwrite_declined_by) {
    const who = await supabase.from('profiles').select('full_name').eq('id', r.underwrite_declined_by).maybeSingle();
    byName = ((who.data as { full_name: string | null } | null)?.full_name ?? '').trim();
  }
  return {
    stage: r.lead_stage,
    reason: (r.underwrite_decline_reason ?? '').trim(),
    note: (r.underwrite_decline_note ?? '').trim(),
    privateNote: (r.underwrite_decline_private_note ?? '').trim(),
    by: r.underwrite_declined_by,
    byName,
    at: r.underwrite_declined_at,
  };
}

/** Write the reason and notes on these deals. `by` given stamps who and when (a fresh decline); left out keeps them (an edit). */
export async function saveDeclineOnDeals(
  workspaceId: number, dealIds: number[],
  v: { reason: string; note: string; privateNote: string; by?: string | null },
): Promise<{ ok: boolean; message?: string }> {
  if (!supabase) return { ok: false, message: 'Supabase is not configured.' };
  if (!dealIds.length) return { ok: true };
  const patch: Record<string, string | null> = {
    underwrite_decline_reason: v.reason.trim() || null,
    underwrite_decline_note: v.note.trim() || null,
    underwrite_decline_private_note: v.privateNote.trim() || null,
  };
  if (v.by !== undefined) {
    patch.underwrite_declined_by = v.by;
    patch.underwrite_declined_at = new Date().toISOString();
  }
  const { error } = await supabase.from('deals').update(patch as never).eq('workspace_id', workspaceId).in('id', dealIds);
  return error ? { ok: false, message: error.message } : { ok: true };
}
