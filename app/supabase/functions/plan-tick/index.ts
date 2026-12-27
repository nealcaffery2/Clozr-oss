/**
 * POST /plan-tick. Sends due action-plan steps (migration 284).
 *
 * pg_cron calls plan_kick() every minute with the service-role key. The
 * claim (plan_send_claim) hands over due email, text, tag, assign and stage
 * steps on an active enrolment in a Compr workspace, or any plan with
 * settings.auto_send on. Calls and manual tasks stay on the list.
 *
 * Email to a prospect goes out of a warmed cold inbox, under the same caps
 * as a cold campaign, and the reply routes to that inbox's rep. Email to
 * someone who already has a Compr account goes through the workspace's own
 * Resend sender. A text goes through Talkr as the step's assignee. A tag,
 * an assignment and a stage land on the record. Every one of those writes
 * the activity log. A ringless drop and an AI-agent step are started by
 * their own ticks; this one only has to leave a record a person can read
 * when those ticks finish (the migration's triggers).
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { everyRow } from '../_shared/every-row.ts';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { isServiceCaller, jsonWith } from '../_shared/security.ts';
import { pickRep, type RosterRow } from '../_shared/plan-rep.ts';
import { COMPR_FOOTER } from '../../../lib/compr-playbook.ts';
import { comprTextEmail, ctaPlain } from '../../../lib/compr-email.ts';
import { cleanMechanicalSlop } from '../_shared/no-ai-slop.ts';
import { dispoSendBlock } from '../_shared/dispo-price.ts';
import { blastFrom, sendResend } from '../_shared/resend.ts';
import { dropTracking, linkTracking, startTracking } from '../_shared/email-track-store.ts';
import { resendEnvFor } from '../_shared/workspace-email.ts';
import { textRecipient } from '../_shared/docs-flow.ts';
import { withOptOut } from '../_shared/sms-compliance.ts';
import { needsOptOutLine, optOutFacts } from '../_shared/opt-out-first-touch.ts';
import { unsubscribeToken, unsubscribeUrl, verificationBlock } from '../_shared/mailguard.ts';
import { dayStartUtc, localParts, pickReplyTo, readReplyBoxes } from '../_shared/deliverability-rules.ts';
import { sendPool } from '../_shared/cold-transport.ts';
import {
  blockedSendingDomains, coldDailyAllowance, coldDeliverability, coldMessageId, coldSendRoom, composeColdText, lintColdCopy,
  mailboxDayStart, mailboxGapSeconds, pickPoolMailbox, plainHtml, recipientProvider, warmupGateOn,
  type ColdDeliverability,
} from '../_shared/cold-campaign.ts';
import {
  autoSendOn, coldHold, dialerCaps, emailLane, enrollmentOpen, fillMerge, hasUnfilledMerge, isCustomer, planBlock, planSender, sellerSendSlot, skipTitle, subjectOf, tagToAdd, textableMobile, windowState,
  type Hours, type MobileRow, type PlanPerson,
} from '../_shared/plan-send.ts';
import {
  afterThrow, asSettings, buildPool, closeSent, dropPool, eachClaimed, holdUnhealthy, noteSend, readHealth, sendsSince, sentSteps, serial, withPool,
  type Pool, type Serial,
} from './pool.ts';
import { LINE_DAILY_CAP, lastLineTo, loadLines, pickLine, pickVersion, rotationOn, type Line } from './lines.ts';
import { syncOptOutsToTalkr } from './talkr-dnc.ts';
import { resolveAudience, type Audience } from '../_shared/audience-resolve.ts';
import { isLegacyDeliveryPlan } from '../_shared/legacy-sms.ts';

type Any = any;
const json = jsonWith({});
const STREET = COMPR_FOOTER.split('\n')[0];

type Claim = {
  task_id: number; workspace_id: number; enrollment_id: number; plan_step_id: number;
  seller_id: number | null; buyer_id: number | null; assigned_to: string | null; created_by: string | null;
  notes: string | null; deal_id: number | null; channel: string; subject: string | null; step_title: string | null;
  config: Any; plan_name: string | null; plan_settings: Any;
};

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey, { auth: { persistSession: false } });
  const bearer = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (!(await isServiceCaller(admin, bearer))) return json({ error: 'service role only' }, 403);

  // Every row is claimed here (plan_claim_at, for update skip locked) before
  // anything sends, so an overlapping tick holds none of them. The pool only
  // changes how many of this tick's rows are in flight at once.
  const { data, error } = await admin.rpc('plan_send_claim', { p_limit: 40 });
  if (error) return json({ error: error.message }, 500);
  const rows = (data ?? []) as Claim[];
  const tally = { sent: 0, texted: 0, tagged: 0, waited: 0, skipped: 0, failed: 0 };
  const ctx = new Map<number, Promise<Ws>>();
  await eachClaimed(rows, recordKey, async (row) => {
    try {
      await one(admin, row, await workspace(admin, ctx, Number(row.workspace_id)), tally);
    } catch (err) {
      tally.failed++;
      console.error('plan-tick', row.task_id, err instanceof Error ? err.message : err);
      // A row that already sent is closed or held, never released (afterThrow).
      await afterThrow(row,
        () => release(admin, row, new Date(Date.now() + 15 * 60_000).toISOString(), 'the last try failed; retrying in 15 minutes'),
        () => closeSent(admin, row.task_id, finishPatch(row, null)));
    }
  });
  // Audience-triggered plans (migration 577): enrol the records their list
  // resolves to now. Enrolment only queues steps; the sends above stay gated by
  // the window, caps and suppression, so a blast built as a sequence sends no
  // faster than one built any other way.
  const audience = await enrollAudiences(admin, new Date()).catch((err) => {
    console.error('plan-tick audience', err instanceof Error ? err.message : err);
    return { plans: 0, enrolled: 0 };
  });
  // Someone who asked to stop in words (contact_opt_outs) leaves the Talkr inbox too.
  const talkrDnc = await syncOptOutsToTalkr(admin).catch(() => 0);
  return json({ ok: true, ...tally, claimed: rows.length, audience, talkr_dnc: talkrDnc });
});

/**
 * One pass over audience-triggered plans that are due: resolve each plan's
 * list to seller ids and enrol the ones not already on it (plan_enroll_audience,
 * migration 577), up to the daily start cap. A plan with no cap re-resolves
 * every tick, so a record that newly matches the list is enrolled on a later
 * tick; turn the plan off to stop it.
 */
async function enrollAudiences(admin: SupabaseClient, now: Date): Promise<{ plans: number; enrolled: number }> {
  const out = { plans: 0, enrolled: 0 };
  const { data, error } = await admin.from('action_plans')
    .select('id, workspace_id, audience, settings')
    .eq('trigger_type', 'audience').eq('active', true).not('audience', 'is', null)
    .or(`audience_scheduled_at.is.null,audience_scheduled_at.lte.${now.toISOString()}`)
    .limit(20);
  if (error) { console.error('plan-tick audience', error.message); return out; }
  for (const p of (data ?? []) as { id: number; workspace_id: number; audience: Any; settings: Any }[]) {
    try {
      // A bulk-SMS campaign's (PR B) or dispo blast's (PR C) mirror plan still
      // sends through its own runner (scheduled-send / dispo-campaign-tick);
      // enrolling it here would text everyone twice.
      if (isLegacyDeliveryPlan(p.settings)) continue;
      const a = p.audience as Audience | null;
      if (!a || typeof a !== 'object' || !('kind' in a)) continue;
      out.plans++;
      const ids = await resolveAudience(admin, Number(p.workspace_id), a);
      if (!ids.length) continue;
      const { data: made, error: enrErr } = await admin.rpc('plan_enroll_audience', { p_plan: p.id, p_seller_ids: ids });
      if (enrErr) { console.error('plan-tick audience enroll', p.id, enrErr.message); continue; }
      out.enrolled += Number(made ?? 0);
    } catch (err) {
      console.error('plan-tick audience', p.id, err instanceof Error ? err.message : err);
    }
  }
  return out;
}

/** Rows on one record run in claim order, one at a time (tags are read, then written). */
const recordKey = (row: Claim) => row.buyer_id ? `b${row.buyer_id}` : row.seller_id ? `s${row.seller_id}` : `t${row.task_id}`;

/**
 * One workspace for one tick. `pool` is the warmed-inbox pool the tick reads
 * once (pool.ts), `lock` keeps its picks and claims one at a time, and
 * `busy` holds the inboxes with a send in flight, so one inbox never has two.
 */
type Ws = {
  name: string;
  compr: boolean; tz: string; requireVerified: boolean; repSetting: string | null;
  roster: RosterRow[]; ownerId: string | null;
  /** Gmail inboxes CLOZR files mail from in this workspace: a plan email's Reply-To goes to the rep's one. */
  synced: { email: string; user_id: string | null }[];
  cold: { campaignId: number | null; policy: ColdDeliverability; cursor: number; gate: boolean; blocked: string[] } | null;
  pool: Pool | null; lock: Serial; busy: Set<number>;
  settings: Any;
  /** Text lines by sender (null when Talkr could not be read this tick), and active people by plan, read once per tick (lines.ts). */
  lines: Map<string, Promise<Line[] | null>>; planActive: Map<number, Promise<number>>;
  /** Seller plan sends since local midnight, once per tick. */
  sellerSent: Promise<{ sms: number; email: number }> | null;
};

/** Read once per tick and shared by the rows in flight. A failed read is not kept, so the next row reads again. */
function workspace(admin: SupabaseClient, cache: Map<number, Promise<Ws>>, id: number): Promise<Ws> {
  const hit = cache.get(id);
  if (hit) return hit;
  const load = readWorkspace(admin, id);
  cache.set(id, load);
  load.catch(() => cache.delete(id));
  return load;
}

/** Throws on a failed read: a step must not send on default caps or without require_verified_email. */
async function readWorkspace(admin: SupabaseClient, id: number): Promise<Ws> {
  const [{ data: ws, error: wsError }, { data: roster, error: rosterError }, { data: cold, error: coldError }, { data: synced }] = await Promise.all([
    admin.from('workspaces').select('name, owner_id, settings').eq('id', id).maybeSingle(),
    admin.from('workspace_roster').select('user_id, role, email, full_name').eq('workspace_id', id),
    admin.from('cold_workspace_settings').select('deliverability, physical_address, fallback_timezone, rotation_cursor, warmup_provider, blocked_extra, allow_company_domains').eq('workspace_id', id).maybeSingle(),
    readReplyBoxes(admin, id),
  ]);
  const failed = wsError ?? rosterError ?? coldError;
  if (failed) throw new Error(`workspace ${id} unread: ${failed.message}`);
  const settings = ((ws as Any)?.settings ?? {}) as Any;
  const row = cold as Any;
  const built: Ws = {
    name: String((ws as Any)?.name ?? ''),
    compr: settings.buyer_profile === 'compr',
    tz: settings.timezone || row?.fallback_timezone || 'America/Chicago',
    requireVerified: settings.require_verified_email === true,
    repSetting: settings.compr_lifecycle?.rep_user_id ?? null,
    roster: (roster ?? []) as RosterRow[],
    ownerId: (ws as Any)?.owner_id ?? null,
    synced: synced ?? [],
    cold: {
      campaignId: null,
      policy: coldDeliverability(row?.deliverability, row?.physical_address),
      cursor: Number(row?.rotation_cursor ?? 0),
      gate: warmupGateOn(row?.warmup_provider),
      blocked: blockedSendingDomains(row?.blocked_extra ?? [], { allowCompanyDomains: row?.allow_company_domains === true }),
    },
    pool: null, lock: serial(), busy: new Set(),
    settings, lines: new Map(), planActive: new Map(), sellerSent: null,
  };
  if (built.compr) {
    const { data: camp, error: campError } = await admin.from('cold_campaigns').select('id, status').eq('workspace_id', id).eq('audience_tag', 'compr-cold').order('id').limit(5);
    if (campError) throw new Error(`cold campaign unread: ${campError.message}`);
    const rows = (camp ?? []) as { id: number; status: string }[];
    built.cold!.campaignId = (rows.find((c) => c.status === 'active') ?? rows[0])?.id ?? null;
  }
  return built;
}

async function one(admin: SupabaseClient, row: Claim, ws: Ws, tally: { sent: number; texted: number; tagged: number; waited: number; skipped: number; failed: number }): Promise<void> {
  const settings = (row.plan_settings ?? {}) as { auto_send?: boolean; business_hours?: Hours; text_without_consent?: boolean; rotate_lines?: boolean };
  if (!autoSendOn(ws.compr, settings)) {
    await release(admin, row, null, 'auto-send is off for this plan');
    return;
  }
  if (!(await stillRunning(admin, row.enrollment_id))) {
    await release(admin, row, null, null);
    tally.skipped++;
    return;
  }
  const person = await loadPerson(admin, row);
  if (!person) {
    await finish(admin, row, 'the record is gone');
    tally.skipped++;
    return;
  }
  // Seller texts pick a mobile and ignore an imported do-not-call flag.
  // A Compr plan keeps the old number and the old tag block.
  if (row.seller_id && !ws.compr && (row.channel === 'sms' || row.channel === 'rvm')) {
    person.who.phone = textableMobile(person.who.phone, person.phones ?? []);
  }
  // A buyer step about a deal carries the blast price in its notes. The same
  // floor as a dispo blast: missing contract, a price under the floor, or a
  // dollar figure at or below the contract. The step is closed, not sent.
  if (row.buyer_id && row.deal_id && (row.channel === 'sms' || row.channel === 'email' || row.channel === 'rvm')) {
    const why = await buyerBlastBlock(admin, Number(row.deal_id), row.subject, row.notes);
    if (why) {
      await finish(admin, row, why);
      await log(admin, row, 'Step skipped', why);
      tally.skipped++;
      return;
    }
  }
  const hours = windowState(new Date(), settings.business_hours, ws.tz);
  // Someone who just answered the name check is on their phone now: the texts that answer them go at any hour.
  if ((row.channel === 'email' || row.channel === 'sms') && !hours.open && !(row.channel === 'sms' && await justConfirmed(admin, row.enrollment_id))) {
    await release(admin, row, hours.nextAt, "outside the plan's sending hours");
    tally.waited++;
    return;
  }
  if (row.channel === 'tag') return actTag(admin, row, person, tally);
  if (row.channel === 'assign') return actAssign(admin, row, person, ws, tally);
  if (row.channel === 'stage') return actStage(admin, row, person, tally);

  const lane = row.channel === 'email' ? emailLane(person.who, ws.compr) : 'relationship';
  const email = (person.who.email ?? '').trim().toLowerCase();
  const suppressed = row.channel === 'email' ? await isSuppressed(admin, row.workspace_id, email) : false;
  let block = planBlock(person.who, row.channel === 'sms' ? 'sms' : 'email', lane, { suppressed, requireVerified: ws.requireVerified, textWithoutConsent: settings.text_without_consent === true }, { honorDncTag: !row.seller_id || ws.compr });
  if (block === 'no mobile number' && row.seller_id) block = 'no textable mobile';
  if (block) {
    await finish(admin, row, block);
    await log(admin, row, skipTitle(row.channel), block);
    tally.skipped++;
    return;
  }
  if (sellerPaceOn(row) && (row.channel === 'sms' || row.channel === 'email')) {
    const held = await sellerPace(admin, row, ws);
    if (held) {
      await release(admin, row, held.until, held.reason);
      tally.waited++;
      return;
    }
  }
  const rep = pickRep({ assignedTo: person.assignedTo, settingRep: ws.repSetting, roster: ws.roster, ownerId: ws.ownerId });
  const senderId = planSender({
    stepAssignee: typeof row.config?.assignee === 'string' ? row.config.assignee : null,
    repId: rep?.user_id ?? null, taskAssignee: row.assigned_to, createdBy: row.created_by, compr: ws.compr,
  });
  const sender = ws.roster.find((r) => r.user_id === senderId) ?? (senderId && senderId === rep?.user_id ? rep : null);
  const fields = mergeFields(person, sender?.full_name || rep?.full_name || '', ws.name);
  if (row.channel === 'sms') {
    if (!(await stillRunning(admin, row.enrollment_id))) {
      await release(admin, row, null, null);
      tally.skipped++;
      return;
    }
    // Bold, em dashes and emoji are fixed here; wording never holds a send.
    const plain = cleanMechanicalSlop(fillMerge(pickVersion(messageOf(row.notes), row.enrollment_id), fields));
    if (hasUnfilledMerge(plain)) {
      await hold(admin, row, 'merge field with no value', tally);
      return;
    }
    // withOptOut adds nothing while APPEND_OPT_OUT is off (sms-compliance.ts).
    const body = needsOptOutLine(await optOutFacts(admin, Number(row.workspace_id), { buyer_id: row.buyer_id, seller_id: row.seller_id })) ? withOptOut(plain) : plain;
    // A prospect on a big plan hears from a line local to them, not always the sender's own (lines.ts).
    let from: Line | null = null;
    if (senderId && !isCustomer(person.who) && rotationOn(settings.rotate_lines, await activeOnPlan(admin, ws, row.enrollment_id))) {
      const lines = await linesFor(admin, ws, Number(row.workspace_id), senderId);
      // Talkr did not answer: the text waits, as a dispo blast does (dispo-campaign-tick). Sending
      // from the sender's default instead piled a whole plan's texts onto one line, past its cap.
      if (lines === null) {
        await release(admin, row, new Date(Date.now() + 5 * 60_000).toISOString(), 'could not read the text lines from Talkr; trying again shortly');
        tally.waited++;
        return;
      }
      if (lines.length) {
        const paced = sellerPaceOn(row);
        const cap = paced ? dialerCaps(ws.settings).lineDailyCap : LINE_DAILY_CAP;
        const pool = paced ? lines.map((l) => ({ ...l, cap })) : lines;
        from = pickLine(pool, cap, await lastLineTo(admin, Number(row.workspace_id), { buyer_id: row.buyer_id, seller_id: row.seller_id }), person.who.phone);
        if (!from) {
          await release(admin, row, new Date(Date.now() + 12 * 3600_000).toISOString(), "every text line is at its daily cap");
          tally.waited++;
          return;
        }
        from.sent++;
      }
    }
    const sent = await textRecipient(admin, { workspace_id: row.workspace_id, deal_id: row.deal_id, created_by: row.created_by }, {
      phone: person.who.phone, seller_id: row.seller_id, buyer_id: row.buyer_id,
    }, body, senderId, { contractsLine: false, fromPhoneNumberId: from?.id ?? null });
    if (sent.ok) {
      sentSteps.add(row);
      await finishSent(admin, row, sent.carrier_fixed ? `Reworded so carriers deliver it: ${sent.carrier_fixed}` : null);
      tally.texted++;
      return;
    }
    if (sent.reason === 'quiet hours') {
      await release(admin, row, hours.open ? new Date(Date.now() + 12 * 3600_000).toISOString() : hours.nextAt, "quiet hours in the lead's time zone");
      tally.waited++;
      return;
    }
    // Daily text cap (or 10DLC gate) on the line: retrying every 15 minutes
    // only hits it again, so it waits half a day and the step says why.
    if (sent.reason.startsWith('line held by Talkr')) {
      // A rotated line Talkr is holding is full for today; the next try takes another line.
      if (from) {
        from.sent = LINE_DAILY_CAP;
        await release(admin, row, new Date(Date.now() + 5 * 60_000).toISOString(), sent.reason);
        tally.waited++;
        return;
      }
      await release(admin, row, new Date(Date.now() + 12 * 3600_000).toISOString(), sent.reason);
      tally.waited++;
      return;
    }
    if (sent.reason === 'number opted out of texts' || sent.reason === 'blocked: on the blacklist' || sent.reason === 'no mobile number') {
      await finish(admin, row, sent.reason);
      await log(admin, row, 'Text skipped', sent.reason);
      tally.skipped++;
      return;
    }
    await release(admin, row, new Date(Date.now() + 15 * 60_000).toISOString(), sent.reason);
    tally.failed++;
    return;
  }

  const subject = cleanMechanicalSlop(subjectOf(row.subject, row.step_title, fields));
  const body = cleanMechanicalSlop(fillMerge(messageOf(row.notes), fields));
  if (hasUnfilledMerge(`${subject}\n${body}`)) {
    await hold(admin, row, 'merge field with no value', tally);
    return;
  }
  if (lane === 'cold') {
    // Cold mail stays plain text for deliverability: a [Label](link) line reads as "Label: link".
    await coldEmail(admin, row, person, ws, sender ?? rep, subject, ctaPlain(body), tally);
    return;
  }
  await relationshipEmail(admin, row, person, ws, sender ?? rep, subject, body, tally, await designedEmail(admin, row, fields));
}

/**
 * A step that names a designed template (config.template_id, picked in the
 * plan editor) sends that template's HTML, merged for the person, instead of
 * the body rendered as text; newsletter issues go out this way. The
 * body stays the plain-text part when the template has none. Values merged
 * into HTML are escaped; an image or paragraph left empty by a blank field is
 * dropped, as lib/message-templates.ts renderEmail does.
 */
async function designedEmail(admin: SupabaseClient, row: Claim, fields: Record<string, string>): Promise<{ html: string; text: string | null } | null> {
  const id = Number(row.config?.template_id);
  if (!Number.isFinite(id) || id <= 0) return null;
  const { data, error } = await admin.from('message_templates').select('body_html, body_text')
    .eq('id', id).eq('workspace_id', row.workspace_id).eq('channel', 'email').is('archived_at', null).maybeSingle();
  if (error) throw new Error(`template ${id}: ${error.message}`);
  const html = (data as { body_html?: string | null } | null)?.body_html?.trim();
  if (!html) return null;
  const esc = (v: string) => v.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
  const escaped = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, esc(v)]));
  const merged = fillMerge(html, escaped)
    .replace(/<img\b[^>]*\bsrc=(?:""|'')[^>]*>/gi, '')
    .replace(/<p\b[^>]*>(?:\s|&nbsp;)*<\/p>/gi, '');
  const text = (data as { body_text?: string | null } | null)?.body_text?.trim();
  return { html: merged, text: text ? fillMerge(text, fields) : null };
}

async function coldEmail(
  admin: SupabaseClient, row: Claim, person: Loaded, ws: Ws, rep: RosterRow | null,
  subject: string, body: string, tally: { sent: number; waited: number; skipped: number; failed: number },
): Promise<void> {
  const campaignId = ws.cold?.campaignId ?? null;
  if (!campaignId) {
    await release(admin, row, new Date(Date.now() + 6 * 3600_000).toISOString(), 'no cold campaign for prospects');
    await log(admin, row, 'Email waiting', 'No warmed-inbox campaign is set up for prospects yet.');
    tally.waited++;
    return;
  }
  const email = person.who.email!.trim().toLowerCase();
  const { data: existing, error: heldError } = await admin.from('cold_enrollments').select('id, status, mailbox_id, thread_message_id').eq('campaign_id', campaignId).eq('email', email).maybeSingle();
  if (heldError) throw new Error(`warmed sequence unread: ${heldError.message}`);
  const held = existing as { id: number; status: string; mailbox_id: number | null; thread_message_id: string | null } | null;
  const heldReason = coldHold(held?.status);
  if (heldReason) {
    await finish(admin, row, held?.status === 'active' ? 'already on a cold sequence' : `warmed sequence is ${held?.status}`);
    await log(admin, row, 'Email skipped', heldReason);
    tally.skipped++;
    return;
  }
  // Same inbox every time: the one this plan used, else whichever inbox last mailed them on any cold campaign.
  const pinned = held?.mailbox_id ?? await lastInboxTo(admin, row.workspace_id, email);
  const address = ws.cold?.policy.physicalAddress?.trim() || (ws.compr ? STREET : '');
  // The copy rules a cold campaign step gets (lintColdCopy): no link in a first touch, the link limit after it,
  // the spam score. Held, not skipped: fixing the step's copy lets the waiting rows send.
  const lint = lintColdCopy({
    stepPosition: held?.thread_message_id || pinned ? 2 : 1, subject, body, fields: {},
    policy: { ...ws.cold!.policy, physicalAddress: address },
  });
  if (!lint.ok) {
    await release(admin, row, new Date(Date.now() + 6 * 3600_000).toISOString(), `cold copy blocked: ${lint.blocks.join(' ')}`);
    tally.waited++;
    return;
  }
  // A failed read throws: the row is released and tried again (the catch around one()), never skipped.
  // Cold mail goes only to a verified address, whatever the workspace setting. Not checked yet (Reoon not reached)
  // waits an hour for the next check; failed verification ends the step.
  const gate = await verificationBlock(admin, row.workspace_id, [email], 'bulk', { requireVerified: true });
  if (gate?.unverified?.length) {
    await release(admin, row, new Date(Date.now() + 3600_000).toISOString(), 'email not verified yet');
    tally.waited++;
    return;
  }
  if (gate) {
    await finish(admin, row, gate.message);
    await log(admin, row, 'Email skipped', gate.message);
    tally.skipped++;
    return;
  }
  let enrollmentId = held?.id ?? null;
  if (!enrollmentId) {
    const { data: made, error } = await admin.from('cold_enrollments').insert({
      workspace_id: row.workspace_id, campaign_id: campaignId, buyer_id: row.buyer_id, email,
      status: 'completed', stop_reason: 'Action plan email', step_position: 1, next_send_at: new Date().toISOString(), stopped_at: new Date().toISOString(),
    }).select('id').maybeSingle();
    if (error || !made) {
      await release(admin, row, new Date(Date.now() + 15 * 60_000).toISOString(), error?.message ?? 'could not keep a place on the warmed list');
      tally.failed++;
      return;
    }
    enrollmentId = (made as { id: number }).id;
  }
  const added = tagToAdd(person.who, 'cold');
  if (added && row.buyer_id) await addTag(admin, 'buyers', row.buyer_id, person.tags, added, row);

  const got = await withPool(ws, () => loadPool(admin, row.workspace_id, ws), async (pool) => {
    const boxes = (pinned ? pool.mailboxes.filter((m) => m.id === pinned) : pool.mailboxes).filter((m) => !ws.busy.has(m.id));
    const picked = pickPoolMailbox(boxes, pool.domains, ws.cold?.blocked ?? [], pinned ? 0 : (ws.cold?.cursor ?? 0), new Date(), ws.cold?.policy);
    if (!picked) return { wait: 'no warmed inbox has room' };
    const mailbox = pool.raw.find((m) => Number(m.id) === picked.mailbox.id);
    const domain = pool.domains.find((d) => d.id === picked.mailbox.domainId);
    if (!mailbox || !domain) return { wait: null };
    const token = await unsubscribeToken({ w: row.workspace_id, e: email });
    const link = unsubscribeUrl(token);
    const text = composeColdText(body, { signature: mailbox.signature, physicalAddress: address, unsubscribeUrl: link });
    const messageId = coldMessageId(enrollmentId, Number(row.plan_step_id), crypto.randomUUID(), picked.mailbox.email);
    const now = new Date();
    const dayStart = mailboxDayStart(asSettings(mailbox), now);
    const ramp = coldDailyAllowance(asSettings(mailbox), localParts(now, mailbox.timezone || ws.tz).date, {
      ceiling: ws.cold!.policy.dailyCeiling, rampDays: ws.cold!.policy.rampDays, jitterPct: ws.cold!.policy.jitterPct, mailboxId: Number(mailbox.id),
    });
    const warmupDaily = mailbox.warmup_daily == null ? ws.cold!.policy.warmupDaily : Number(mailbox.warmup_daily);
    const allowance = coldSendRoom(ramp, warmupDaily, ws.cold!.policy.combinedDailyCeiling);
    const gap = mailboxGapSeconds(picked.mailbox, now, ws.cold!.policy);
    const { data: claim, error } = await admin.rpc('cold_send_claim', {
      p_workspace: row.workspace_id, p_mailbox: mailbox.id, p_domain: domain.id, p_campaign: campaignId, p_enrollment: enrollmentId,
      p_step: 1, p_to: email, p_from: picked.mailbox.email, p_subject: subject, p_variant: 'plan',
      p_in_reply_to: held?.thread_message_id ?? null, p_day_start: dayStart.toISOString(),
      p_mailbox_daily: allowance, p_mailbox_hourly: mailbox.hourly_cap, p_domain_daily: domain.dailyCap, p_gap_seconds: gap,
      p_body_hash: null, p_recipient_provider: recipientProvider(email),
      p_recipient_domain_cap: null, p_recipient_day_start: null,
    });
    if (error || !claim?.ok) return 'refused';
    noteSend(pool, picked.mailbox.id, new Date().toISOString());
    ws.busy.add(picked.mailbox.id);
    return { claimId: claim.id, mailbox, picked, link, text, messageId, now };
  });
  if (got === 'refused' || 'wait' in got) {
    await release(admin, row, new Date(Date.now() + 15 * 60_000).toISOString(), got === 'refused' ? 'no warmed inbox has room right now' : got.wait ?? 'no warmed inbox has room right now');
    tally.waited++;
    return;
  }
  const { claimId, mailbox, picked, link, text, messageId, now } = got;
  if (!(await stillRunning(admin, row.enrollment_id))) {
    await admin.from('cold_sends').delete().eq('id', claimId);
    await dropPool(ws);
    ws.busy.delete(picked.mailbox.id);
    await release(admin, row, null, null);
    tally.skipped++;
    return;
  }
  try {
    let sent: Awaited<ReturnType<typeof sendPool>>;
    try {
      sent = await sendPool(admin, mailbox, {
        from: picked.mailbox.email, fromName: mailbox.display_name, to: email, subject, text, html: plainHtml(text),
        plainText: true, inReplyTo: held?.thread_message_id ?? null, messageId,
        headers: { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
    } catch (err) {
      await admin.from('cold_sends').delete().eq('id', claimId);
      const why = err instanceof Error ? err.message.slice(0, 240) : 'Send failed';
      await admin.from('cold_mailboxes').update({ last_error: why }).eq('id', mailbox.id);
      // The tick's pool still counts this send, and the inbox may read status 'error' now.
      await dropPool(ws);
      await release(admin, row, new Date(Date.now() + 15 * 60_000).toISOString(), why);
      tally.failed++;
      return;
    }
    // Sent. A throw from here on reaches the tick's catch, which holds the row instead of releasing it.
    sentSteps.add(row);
    const rfc = sent.rfcMessageId ?? messageId;
    await admin.from('cold_sends').update({ status: 'sent', rfc_message_id: rfc, provider_message_id: sent.providerId }).eq('id', claimId);
    await admin.from('cold_enrollments').update({
      mailbox_id: mailbox.id, thread_message_id: held?.thread_message_id ?? rfc, provider_thread_id: sent.threadId ?? null,
      last_sent_at: now.toISOString(), buyer_id: row.buyer_id, status: 'completed', stop_reason: 'Action plan email',
    }).eq('id', enrollmentId);
    await fileEmail(admin, row, {
      subject, body: text, from: picked.mailbox.email, to: email, source: 'cold', sourceId: `plan:${row.task_id}`, repId: mailbox.user_id ?? rep?.user_id ?? null,
    });
    if (row.buyer_id && !person.assignedTo && mailbox.user_id) await giveTo(admin, row, mailbox.user_id, repName(ws, mailbox.user_id, rep));
    await finishSent(admin, row, null);
    tally.sent++;
  } finally {
    ws.busy.delete(picked.mailbox.id);
  }
}

async function relationshipEmail(
  admin: SupabaseClient, row: Claim, person: Loaded, ws: Ws, rep: RosterRow | null,
  subject: string, body: string, tally: { sent: number; waited: number; skipped: number; failed: number },
  designed: { html: string; text: string | null } | null = null,
): Promise<void> {
  const mail = await resendEnvFor(admin, row.workspace_id);
  const from = blastFrom(mail.env);
  if (!from) {
    await release(admin, row, new Date(Date.now() + 3600_000).toISOString(), 'Resend is not set up for this workspace');
    await log(admin, row, 'Email waiting', 'Resend is not set up for this workspace.');
    tally.waited++;
    return;
  }
  if (!(await stillRunning(admin, row.enrollment_id))) {
    await release(admin, row, null, null);
    tally.skipped++;
    return;
  }
  const plain = ctaPlain(designed?.text ?? body);
  const text = !ws.compr ? plain : `${plain}\n\n${COMPR_FOOTER}`;
  // A Compr customer gets the email in Compr's design (lib/compr-email.ts); the text part stays the same words.
  // A step with a designed template sends that template's merged HTML instead.
  // Read receipts on relationship mail only (a customer, a signup, a seller we know). Cold mail never
  // carries a pixel (email-track-store.ts); the report reads opens from email_tracking.
  const { html, token } = await startTracking(admin, {
    workspaceId: Number(row.workspace_id), userId: rep?.user_id ?? row.created_by ?? null, recipients: [person.who.email!.trim()], subject,
    html: designed?.html ?? (ws.compr ? comprTextEmail(body, { title: subject }) : plainHtml(text)), where: 'plan-tick relationship email',
  });
  // The rep's inbox CLOZR syncs in this workspace (alex@underwriting.example.com in Compr), not their login
  // email, so a reply files on the record and stops the plan (deliverability-rules.ts pickReplyTo).
  const replyTo = pickReplyTo({ reply_to: rep?.email ?? null, user_id: rep?.user_id ?? null }, ws.synced);
  const sent = await sendResend({
    from: from.from, to: person.who.email!.trim(), subject, html, text, replyTo,
    headers: replyTo ? { 'List-Unsubscribe': `<mailto:${replyTo}?subject=unsubscribe>` } : undefined,
    tags: { kind: 'action_plan', plan: String(row.plan_name ?? '').slice(0, 40) },
    idempotencyKey: `plan-${row.task_id}`,
  }, mail.env);
  if (!sent) {
    await dropTracking(admin, token, 'plan-tick relationship email');
    await release(admin, row, new Date(Date.now() + 15 * 60_000).toISOString(), 'Resend refused the send');
    tally.failed++;
    return;
  }
  sentSteps.add(row);
  const commId = await fileEmail(admin, row, { subject, body: text, from: from.email, to: person.who.email!.trim(), source: 'resend', sourceId: `plan:${row.task_id}`, repId: rep?.user_id ?? row.assigned_to });
  await linkTracking(admin, token, commId, 'plan-tick relationship email');
  if (ws.compr && row.buyer_id && !person.assignedTo && rep) await giveTo(admin, row, rep.user_id, rep.full_name || 'the Compr rep');
  await finishSent(admin, row, null);
  tally.sent++;
}

async function actTag(admin: SupabaseClient, row: Claim, person: Loaded, tally: { tagged: number; skipped: number }): Promise<void> {
  const tag = String(row.config?.tag ?? '').trim();
  if (!tag) {
    await finish(admin, row, 'no tag on the step');
    tally.skipped++;
    return;
  }
  const table = row.buyer_id ? 'buyers' : 'sellers';
  const id = row.buyer_id ?? row.seller_id;
  if (!id) { await finish(admin, row, 'the record is gone'); tally.skipped++; return; }
  const added = await addTag(admin, table, id, person.tags, tag, row);
  await finish(admin, row, null);
  if (added) tally.tagged++; else tally.skipped++;
}

async function actAssign(admin: SupabaseClient, row: Claim, person: Loaded, ws: Ws, tally: { tagged: number }): Promise<void> {
  const named = typeof row.config?.assignee === 'string' ? row.config.assignee : null;
  const rep = named
    ? ws.roster.find((r) => r.user_id === named) ?? null
    : pickRep({ assignedTo: person.assignedTo, settingRep: ws.repSetting, roster: ws.roster, ownerId: ws.ownerId });
  if (rep && (row.buyer_id || row.seller_id)) {
    const table = row.buyer_id ? 'buyers' : 'sellers';
    await admin.from(table).update({ assigned_to: rep.user_id }).eq('id', (row.buyer_id ?? row.seller_id) as number);
    await log(admin, row, `Assigned to ${rep.full_name || 'a teammate'}`, `The action plan "${row.plan_name ?? ''}" assigned this record.`);
  }
  await finish(admin, row, rep ? null : 'no teammate to assign');
  tally.tagged++;
}

async function actStage(admin: SupabaseClient, row: Claim, _person: Loaded, tally: { tagged: number; skipped: number }): Promise<void> {
  const stage = String(row.config?.stage ?? '').trim();
  if (!stage) { await finish(admin, row, 'no stage on the step'); tally.skipped++; return; }
  if (row.seller_id) await admin.from('sellers').update({ lead_stage: stage }).eq('id', row.seller_id);
  else if (row.buyer_id) await admin.from('buyers').update({ status: stage }).eq('id', row.buyer_id);
  await log(admin, row, `Stage → ${stage}`, `Set by the action plan "${row.plan_name ?? ''}".`);
  await finish(admin, row, null);
  tally.tagged++;
}

type Loaded = {
  who: PlanPerson; tags: string[]; assignedTo: string | null; name: string;
  phones?: MobileRow[];
  address?: { street: string; city: string; state: string; zip: string };
  propertyAddress?: string;
};

async function loadPerson(admin: SupabaseClient, row: Claim): Promise<Loaded | null> {
  if (row.buyer_id) {
    const { data, error } = await admin.from('buyers')
      .select('name, email, phone, tags, blacklisted_at, archived_at, opted_in_at, assigned_to, compr_signup, email_safe_to_send, email_status')
      .eq('id', row.buyer_id).maybeSingle();
    if (error) throw new Error(`buyer unread: ${error.message}`);
    const b = data as Any;
    if (!b) return null;
    return {
      name: String(b.name ?? ''),
      assignedTo: b.assigned_to ?? null,
      tags: Array.isArray(b.tags) ? b.tags : [],
      who: {
        kind: 'buyer', tags: b.tags ?? [], email: b.email ?? null, phone: b.phone ?? null,
        archived: !!b.archived_at, blacklisted: !!b.blacklisted_at, optedIn: !!b.opted_in_at,
        hasSignup: b.compr_signup != null, emailSafe: b.email_safe_to_send ?? null, emailStatus: b.email_status ?? null,
      },
    };
  }
  if (!row.seller_id) return null;
  const { data, error } = await admin.from('sellers').select('name, email, phone, tags, archived_at, assigned_to, email_safe_to_send, email_status, property_address, properties(line1, city, state, zip)').eq('id', row.seller_id).maybeSingle();
  if (error) throw new Error(`seller unread: ${error.message}`);
  const s = data as Any;
  if (!s) return null;
  const prop = Array.isArray(s.properties) ? s.properties[0] : s.properties;
  const { data: phones } = await admin.from('seller_phones').select('phone, kind, is_wrong, position').eq('seller_id', row.seller_id).order('position');
  const optedOut = await optedOutOf(admin, row.workspace_id, row.seller_id, s.phone, s.email);
  return {
    name: String(s.name ?? ''),
    assignedTo: s.assigned_to ?? null,
    tags: Array.isArray(s.tags) ? s.tags : [],
    propertyAddress: s.property_address ?? '',
    address: { street: String(prop?.line1 ?? ''), city: String(prop?.city ?? ''), state: String(prop?.state ?? ''), zip: String(prop?.zip ?? '') },
    phones: ((phones ?? []) as Any[]).map((p) => ({ phone: p.phone ?? null, kind: p.kind ?? null, wrong: !!p.is_wrong, position: Number(p.position ?? 0) })),
    who: {
      kind: 'seller', tags: s.tags ?? [], email: s.email ?? null, phone: s.phone ?? null,
      archived: !!s.archived_at, blacklisted: false, optedIn: true, hasSignup: false, emailSafe: s.email_safe_to_send ?? null,
      emailStatus: s.email_status ?? null, optedOut,
    },
  };
}

function mergeFields(person: Loaded, repNameText: string, company = ''): Record<string, string> {
  const name = person.name.trim();
  const first = name.split(/\s+/)[0] || name;
  const a = person.address;
  const street = a?.street ?? '';
  return {
    first_name: first, name, contact_name: name, rep_name: repNameText,
    rep_first_name: repNameText.trim().split(/\s+/)[0] || '',
    email: person.who.email ?? '', phone: person.who.phone ?? '',
    street, city: a?.city ?? '', state: a?.state ?? '', zip: a?.zip ?? '',
    address: street || person.propertyAddress || '', company,
  };
}

/** STOP replies (contact_opt_outs). A missing function means the migration is not applied yet: do not invent an opt-out. */
async function optedOutOf(admin: SupabaseClient, ws: number, sellerId: number, phone: string | null, email: string | null): Promise<boolean> {
  const { data, error } = await admin.rpc('contact_asked_to_stop', { p_ws: ws, p_seller: sellerId, p_buyer: null, p_phone: phone, p_email: email });
  if (error) {
    if (/contact_asked_to_stop|does not exist|PGRST202/i.test(error.message)) return false;
    throw new Error(`opt-out unread: ${error.message}`);
  }
  return data === true;
}

/** The exhausted drip sets this. Any other seller plan can opt in the same way. */
function sellerPaceOn(row: Claim): boolean {
  const s = row.plan_settings as { seller_pace?: boolean } | null;
  return !!row.seller_id && s?.seller_pace === true;
}

/** Hold an opted-in seller step until 9 AM on a Mon-Sat, or until the next open morning once today's cap is full. */
async function sellerPace(admin: SupabaseClient, row: Claim, ws: Ws): Promise<{ until: string; reason: string } | null> {
  const caps = dialerCaps(ws.settings);
  if (!ws.sellerSent) {
    const start = dayStartUtc(new Date(), ws.tz).toISOString();
    const count = async (channel: string) => {
      const { count: n, error } = await admin.from('communications').select('id', { count: 'exact', head: true })
        .eq('workspace_id', row.workspace_id).eq('channel', channel).eq('direction', 'outbound').not('seller_id', 'is', null).gte('occurred_at', start);
      if (error) throw new Error(`seller send count: ${error.message}`);
      return n ?? 0;
    };
    ws.sellerSent = Promise.all([count('sms'), count('email')]).then(([sms, email]) => ({ sms, email }));
  }
  const sent = await ws.sellerSent;
  let cap = caps.lineDailyCap;
  if (row.channel === 'email') {
    const { data, error } = await admin.from('cold_mailboxes').select('daily_cap').eq('workspace_id', row.workspace_id).eq('status', 'active');
    if (error) throw new Error(`inboxes unread: ${error.message}`);
    const boxes = (data ?? []) as { daily_cap?: number }[];
    cap = boxes.reduce((sum, b) => sum + (caps.inboxDailyCap ?? (Number(b.daily_cap) || 0)), 0) || caps.inboxDailyCap || caps.lineDailyCap;
  } else if (row.assigned_to || row.created_by) {
    const lines = await linesFor(admin, ws, Number(row.workspace_id), (row.assigned_to || row.created_by) as string);
    const n = lines?.length ?? 1;
    cap = caps.lineDailyCap * Math.max(1, n);
  }
  const slot = sellerSendSlot(new Date(), ws.tz, caps.windowStart, caps.windowEnd, row.channel === 'email' ? sent.email : sent.sms, cap);
  if (slot.send || !slot.holdUntil || !slot.reason) return null;
  return { until: slot.holdUntil, reason: slot.reason };
}

async function isSuppressed(admin: SupabaseClient, ws: number, email: string): Promise<boolean> {
  if (!email) return false;
  const { data, error } = await admin.from('email_suppressions').select('email').eq('workspace_id', ws).eq('email', email).maybeSingle();
  if (error) throw new Error(`suppressions unread: ${error.message}`);
  return !!data;
}

async function addTag(admin: SupabaseClient, table: 'buyers' | 'sellers', id: number, tags: string[], tag: string, row: Claim): Promise<boolean> {
  if (tags.some((t) => t.trim().toLowerCase() === tag.trim().toLowerCase())) return false;
  const next = [...tags, tag];
  const { error } = await admin.from(table).update({ tags: next }).eq('id', id);
  if (error) { console.error('plan tag', error.message); return false; }
  await log(admin, row, `Tagged "${tag}"`, `Added by the action plan "${row.plan_name ?? ''}".`);
  return true;
}

async function giveTo(admin: SupabaseClient, row: Claim, userId: string, name: string): Promise<void> {
  if (!row.buyer_id) return;
  const { data } = await admin.from('buyers').update({ assigned_to: userId }).eq('id', row.buyer_id).is('assigned_to', null).select('id');
  if (data?.length) await log(admin, row, `Assigned to ${name}`, 'The action plan routed this record to them.');
}

function repName(ws: Ws, userId: string, fallback: RosterRow | null): string {
  return ws.roster.find((r) => r.user_id === userId)?.full_name || fallback?.full_name || 'the Compr rep';
}

async function fileEmail(admin: SupabaseClient, row: Claim, mail: { subject: string; body: string; from: string; to: string; source: string; sourceId: string; repId: string | null }): Promise<number | null> {
  const rec: Record<string, unknown> = {
    workspace_id: row.workspace_id, seller_id: row.seller_id, buyer_id: row.buyer_id, deal_id: row.deal_id,
    channel: 'email', direction: 'outbound', occurred_at: new Date().toISOString(),
    subject: mail.subject, body: mail.body.slice(0, 20_000), from_email: mail.from, to_email: mail.to,
    status: 'sent', source: mail.source, source_id: mail.sourceId, rep_id: mail.repId,
  };
  let { data, error } = await admin.from('communications').upsert(rec, { onConflict: 'workspace_id,source,source_id' }).select('id').maybeSingle();
  if (error && /rep_id|deal_id/.test(error.message)) {
    delete rec.rep_id;
    ({ data, error } = await admin.from('communications').upsert(rec, { onConflict: 'workspace_id,source,source_id' }).select('id').maybeSingle());
  }
  if (error) console.error('plan email log', row.task_id, error.message);
  return (data as { id: number } | null)?.id ?? null;
}

async function log(admin: SupabaseClient, row: Claim, title: string, body: string): Promise<void> {
  const entity_id = row.buyer_id ?? row.seller_id;
  if (!entity_id) return;
  const { error } = await admin.from('activity').insert({
    workspace_id: row.workspace_id, entity_type: row.buyer_id ? 'buyer' : 'seller', entity_id,
    kind: 'plan', title: title.slice(0, 200), body: body.slice(0, 1000), actor_id: row.assigned_to ?? row.created_by, occurred_at: new Date().toISOString(),
  });
  if (error) console.error('plan activity', row.task_id, error.message);
}

function cleaned(notes: string | null, extra: string | null): string | null {
  const base = (notes ?? '').replace(/\n?Waiting: [\s\S]*$/, '').trim();
  if (!extra) return base || null;
  return `${base}${base ? '\n' : ''}Waiting: ${extra}`.slice(0, 4000);
}

/**
 * The message a plan task carries, without the "Waiting: …" line a hold adds
 * (cleaned above). Before this, a text held once and sent later went out with
 * "Waiting: Talkr not connected to this workspace" on the end.
 */
const messageOf = (notes: string | null | undefined) => cleaned(notes ?? null, null) ?? '';

/** People active on this enrolment's plan, read once per plan per tick. */
async function activeOnPlan(admin: SupabaseClient, ws: Ws, enrollmentId: number): Promise<number> {
  const { data } = await admin.from('enrollments').select('plan_id').eq('id', enrollmentId).maybeSingle();
  const planId = Number((data as { plan_id?: number } | null)?.plan_id);
  if (!Number.isFinite(planId)) return 0;
  let hit = ws.planActive.get(planId);
  if (!hit) {
    hit = Promise.resolve(admin.from('enrollments').select('id', { count: 'exact', head: true }).eq('plan_id', planId).eq('status', 'active'))
      .then(({ count }) => count ?? 0);
    ws.planActive.set(planId, hit);
  }
  return hit;
}

/** Null when Talkr could not be read (lines.ts throws): the caller holds the text rather than sending from the default. */
function linesFor(admin: SupabaseClient, ws: Ws, wsId: number, senderId: string): Promise<Line[] | null> {
  let hit = ws.lines.get(senderId);
  if (!hit) {
    hit = loadLines(admin, wsId, senderId, ws.settings ?? {}).catch((err) => {
      console.error('plan-tick lines', wsId, senderId, err instanceof Error ? err.message : err);
      return null;
    });
    ws.lines.set(senderId, hit);
  }
  return hit;
}

async function stillRunning(admin: SupabaseClient, enrollmentId: number): Promise<boolean> {
  const { data } = await admin.from('enrollments').select('status').eq('id', enrollmentId).maybeSingle();
  return enrollmentOpen((data as { status?: string } | null)?.status);
}

/** They answered the plan's name check in the last 30 minutes (enrollments.confirmed_at, migration 568). */
async function justConfirmed(admin: SupabaseClient, enrollmentId: number): Promise<boolean> {
  const { data } = await admin.from('enrollments').select('confirmed_at').eq('id', enrollmentId).maybeSingle();
  const at = Date.parse(String((data as { confirmed_at?: string | null } | null)?.confirmed_at ?? ''));
  return Number.isFinite(at) && Date.now() - at < 30 * 60_000;
}

function finishPatch(row: Claim, reason: string | null) {
  const notes = reason ? `${(row.notes ?? '').replace(/\n?Waiting: [\s\S]*$/, '').trim()}${row.notes ? '\n' : ''}${reason}`.slice(0, 4000) : cleaned(row.notes, null);
  return { done: true, completed_at: new Date().toISOString(), notes, plan_claim_at: null };
}

/** A step that sent nothing: a failed write is claimed again in 10 minutes and decided again. */
/** Why a buyer step about a deal must not go out. A failed read throws so the step waits. */
async function buyerBlastBlock(admin: SupabaseClient, dealId: number, subject: string | null, body: string | null): Promise<string | null> {
  const { data, error } = await admin.from('deals').select('offer_amount, marketed_price').eq('id', dealId).maybeSingle();
  if (error) throw new Error(`deal price unread: ${error.message}`);
  if (!data) return 'The deal is gone, so this was not sent.';
  return dispoSendBlock({ marketedPrice: data.marketed_price as number | null, contract: data.offer_amount as number | null, subject, body });
}

async function finish(admin: SupabaseClient, row: Claim, reason: string | null): Promise<void> {
  await admin.from('tasks').update(finishPatch(row, reason)).eq('id', row.task_id);
}

/** A step that sent: the write is retried, and held as sent if it never lands (closeSent), so it never sends twice. */
async function finishSent(admin: SupabaseClient, row: Claim, reason: string | null): Promise<void> {
  await closeSent(admin, row.task_id, finishPatch(row, reason));
}

async function release(admin: SupabaseClient, row: Claim, dueAt: string | null, waiting: string | null): Promise<void> {
  const patch: Record<string, unknown> = { plan_claim_at: null, notes: cleaned(row.notes, waiting) };
  if (dueAt) patch.due_at = dueAt;
  await admin.from('tasks').update(patch).eq('id', row.task_id);
}

async function hold(admin: SupabaseClient, row: Claim, why: string, tally: { waited: number }): Promise<void> {
  await release(admin, row, new Date(Date.now() + 6 * 3600_000).toISOString(), why);
  await log(admin, row, row.channel === 'sms' ? 'Text held' : 'Email held', why);
  tally.waited++;
}

/** The warmed inbox that last mailed this address in the workspace, so a person never hears from two. */
async function lastInboxTo(admin: SupabaseClient, wsId: number, email: string): Promise<number | null> {
  const { data, error } = await admin.from('cold_sends').select('mailbox_id').eq('workspace_id', wsId).eq('to_email', email)
    .neq('status', 'failed').order('sent_at', { ascending: false }).limit(1).maybeSingle();
  if (error) throw new Error(`last inbox unread: ${error.message}`);
  const id = (data as { mailbox_id?: number | null } | null)?.mailbox_id;
  return id == null ? null : Number(id);
}

/**
 * The workspace's warmed inboxes and their sends, read once per tick
 * (withPool). Only mailbox_id and sent_at of the rows the counts use: back to
 * the earliest mailbox day start or the longest send gap (sendsSince), on
 * cold_sends_mailbox_idx (mailbox_id, sent_at). A failed read throws, so no
 * step picks an inbox from a half-read pool. The health counts are read
 * alongside and hold off what the health pass would pause (holdUnhealthy).
 */
async function loadPool(admin: SupabaseClient, wsId: number, ws: Ws): Promise<Pool> {
  const now = new Date();
  const [{ data: domains, error: domainError }, { data: boxes, error: boxError }] = await Promise.all([
    admin.from('cold_domains').select('*').eq('workspace_id', wsId),
    admin.from('cold_mailboxes').select('*').eq('workspace_id', wsId).order('id'),
  ]);
  if (domainError || boxError) throw new Error(`cold pool unread: ${(domainError ?? boxError)!.message}`);
  const raw = (boxes ?? []) as Any[];
  if (!raw.length) return buildPool(raw, domains ?? [], [], now, !!ws.cold?.gate);
  let sends: { mailbox_id: number; sent_at: string }[];
  let health: Awaited<ReturnType<typeof readHealth>>;
  try {
    [sends, health] = await Promise.all([
      everyRow<{ mailbox_id: number; sent_at: string }>(() => admin.from('cold_sends').select('mailbox_id, sent_at')
        .eq('workspace_id', wsId).in('mailbox_id', raw.map((m) => m.id))
        .gte('sent_at', sendsSince(raw, now, ws.cold!.policy.gapMaxSeconds).toISOString()).neq('status', 'failed').order('id')),
      readHealth(admin, wsId, now),
    ]);
  } catch (e) {
    throw new Error(`cold sends unread: ${e instanceof Error ? e.message : String(e)}`);
  }
  const pool = buildPool(raw, domains ?? [], sends, now, !!ws.cold?.gate);
  // cold-campaign-tick's health gate, before every claim from this pool. No reading (null) holds nothing back.
  const held = health ? holdUnhealthy(pool, health, ws.cold!.policy) : null;
  if (held && (held.mailboxes.length || held.domains.length)) console.error('plan-tick cold health hold', wsId, JSON.stringify(held));
  return pool;
}
