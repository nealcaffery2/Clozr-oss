/**
 * POST /call-sync — every Talkr call onto the record, with what was said.
 *
 * Runs every two minutes from pg_cron (migration 67, public.call_sync_kick),
 * and on demand from Settings as a workspace admin. Two passes per workspace:
 *
 *   1. Mirror. Talkr's call history for the last two days (GET /v1/history,
 *      as the workspace owner, whose token sees the whole org) is upserted
 *      into communications keyed `call:<talkr id>`, filed on the seller or
 *      buyer whose number is on the other end — or kept unfiled until such a
 *      record exists, then re-linked. Same key lib/talkr-sync.ts uses from
 *      the browser, so the two never duplicate a call. A call already filed
 *      on a record (by the dialer, or by hand) keeps that record.
 *   2. Intel. For every call that has not been finished yet, read the
 *      transcript (GET /v1/calls/:id/transcript): text, AI summary and notes;
 *      the coaching score (GET /v1/calls/:id/score, queued with POST when the
 *      transcript is done and no score exists); the native scorecard
 *      (lib/call-coaching.ts, written to coaching_review once the transcript
 *      is in, replacing a hang-up card that was graded off the live lines);
 *      and the recording, copied
 *      into the private call-recordings bucket as <ws>/<call id>.mp3 so the
 *      record plays it without a Talkr session. A call is finished when the
 *      transcript is terminal and either a score exists or scoring is not
 *      configured; Talkr still processing is retried next tick, at most
 *      INTEL_MAX_ATTEMPTS times.
 *
 * Auth to Talkr: a five-minute HS256 token signed with
 * TALKR_PARTNER_JWT_SECRET (the same secret Talkr holds as
 * PARTNER_JWT_SECRET), as dispo-campaign-tick does. Without it the function
 * records `configured: false` in call_sync_state and does nothing else.
 *
 * Caller auth: deployed with verify_jwt, so the gateway checks the bearer's
 * signature; a service_role token is the cron, any other token is a signed-in
 * workspace admin with {"action":"run","workspace_id":N}.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { everyRow } from '../_shared/every-row.ts';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { ALLOW_HEADERS, HARDENING, corsFor, jsonWith, isServiceCaller } from '../_shared/security.ts';
import { coachTranscript } from '../_shared/coach-run.ts';
import { activeTalkrBinding, gateTalkrWrite, readTalkrOrg, TALKR_NOT_CONNECTED, talkrOrgFromPayload } from '../_shared/talkr-binding.ts';
import { loadTalkrConnections } from '../_shared/talkr-connect.ts';
import { elsewhereFromRows, homeFor, theirNumber, type ElsewhereRow } from '../_shared/talkr-elsewhere.ts';
import { CONVERSATION_MIN_SECONDS, firstName, isConversation, isVoicemailDrop, measureTalkSplit, shouldRefreshCoaching } from '../../../lib/call-coaching.ts';
import { segmentsForPrompt, type CallSegment } from '../../../lib/call-media.ts';

// deno-lint-ignore no-explicit-any
type Any = any;

const TALKR_DEFAULT_URL = 'https://talkr.example.com';
const HISTORY_DAYS = 2;
const HISTORY_LIMIT = 200;
/** Inbound texts are read a little further back than calls, so a tick that failed for a while still catches up. */
const TEXT_HISTORY_DAYS = 4;
/** Inbound history pages per tick: 1,000 replies, so a campaign's replies are not cut off at the first 200. */
const TEXT_INBOUND_PAGES = 5;
const INTEL_PER_TICK = 20;
const INTEL_MAX_ATTEMPTS = 40; // ~80 minutes of two-minute ticks for a slow transcript
const INTEL_WINDOW_DAYS = 14;
/** How long a call with no recording yet is waited on before it counts as unrecorded. */
const RECORDING_GRACE_MS = 15 * 60_000;
const BUCKET = 'call-recordings';

const enc = new TextEncoder();
const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function partnerToken(user: { id: string; email: string | null }): Promise<string | null> {
  const secret = Deno.env.get('TALKR_PARTNER_JWT_SECRET');
  if (!secret || !user.email) return null;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify({
    iss: `${Deno.env.get('SUPABASE_URL')}/auth/v1`, sub: user.id, aud: 'authenticated', role: 'authenticated', email: user.email, iat: now, exp: now + 300,
  })));
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64url(sig)}`;
}

type TalkrResult = { ok: boolean; status: number; body: Any };
async function talkr(base: string, token: string, path: string, init: RequestInit = {}): Promise<TalkrResult> {
  try {
    const res = await fetch(`${base}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  } catch {
    return { ok: false, status: 0, body: { error: 'unreachable' } };
  }
}

/** The last ten digits of a North American number; how sellers.phone_key and buyers.phone_key are compared. */
function phoneKey(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length < 10) return null;
  return d.slice(-10);
}

/** The key sellers.phone_key and buyers.phone_key hold: public.normalize_phone (E.164, +1 for a bare US number). */
function normalizedPhone(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d.startsWith('1')) return '+' + d;
  return d.length >= 8 && d.length <= 15 ? '+' + d : null;
}

type HistoryItem = {
  kind: 'call' | 'sms'; id: string; direction: 'inbound' | 'outbound'; status: string; at: string;
  duration_seconds: number | null; from_number: string; to_number: string; disposition_label: string | null;
  note: string | null; has_recording: boolean; body: string | null; user_id: string | null;
  /** Read when Talkr sends them (migration 475): why a call or text failed. */
  failure_class?: string | null; error_code?: string | null;
};

/** Failure fields worth keeping: 'none' says nothing, so it never overwrites. */
function failureOf(h: HistoryItem): { failure_class?: string; error_code?: string } {
  const fc = h.failure_class && h.failure_class !== 'none' ? String(h.failure_class) : null;
  const ec = h.error_code ? String(h.error_code) : null;
  return { ...(fc ? { failure_class: fc } : {}), ...(ec ? { error_code: ec } : {}) };
}

/**
 * An inbound call nobody picked up. Talkr closes it as "completed" with no
 * talk time, so the bell read it as answered and never rang for a missed
 * call or a voicemail. Stored as missed (voicemail when it left a recording).
 */
const unanswered = (h: HistoryItem) => h.direction === 'inbound' && h.status === 'completed' && !h.duration_seconds;

type Pending = {
  id: number; source_id: string; recording_id: string | null; recording_url: string | null;
  transcript_status: string | null; call_score: Any; intel_attempts: number; occurred_at: string;
  seller_id: number | null; buyer_id: number | null; rep_id: string | null; coaching_review: unknown; duration_s: number | null;
  direction?: string | null; summary?: string | null;
};

type Tally = { workspaces: number; calls_seen: number; calls_written: number; texts_seen: number; texts_written: number; texts_settled: number; unfiled: number; relinked: number; routed: number; settled: number; intel_checked: number; intel_done: number; audio_copied: number; errors: string[] };

Deno.serve(async (req) => {
  const cors = corsFor(req, { methods: 'POST, OPTIONS', headers: ALLOW_HEADERS });
  const json = jsonWith(cors);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, ...HARDENING } });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const admin = createClient(url, serviceKey, { auth: { persistSession: false } });
  const bearer = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  const input = await req.json().catch(() => ({})) as { action?: string; workspace_id?: number };

  // Who is asking: cron with the service key, or an admin of one workspace.
  // service_role is exactly the env key or the cron's vault key (they can be
  // different issues); anything else is a signed-in person, checked below.
  const role = (await isServiceCaller(admin, bearer)) ? 'service_role' : 'person';
  let onlyWorkspace: number | null = null;
  if (role !== 'service_role') {
    if (!bearer) return json({ error: 'sign in' }, 401);
    const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: `Bearer ${bearer}` } }, auth: { persistSession: false } });
    const { data: who } = await asCaller.auth.getUser();
    if (!who?.user) return json({ error: 'sign in' }, 401);
    const ws = Number(input.workspace_id);
    if (!Number.isFinite(ws)) return json({ error: 'workspace_id required' }, 400);
    const { data: m } = await admin.from('workspace_members').select('role').eq('workspace_id', ws).eq('user_id', who.user.id).maybeSingle();
    if (!m || !['owner', 'admin'].includes(String(m.role))) return json({ error: 'admins only' }, 403);
    onlyWorkspace = ws;
  } else if (Number.isFinite(Number(input.workspace_id))) {
    onlyWorkspace = Number(input.workspace_id);
  }

  const configured = !!Deno.env.get('TALKR_PARTNER_JWT_SECRET');

  // Support: what Talkr answers for one workspace — the history the owner's
  // token sees (scope, count, the newest rows) and, given call_id, the raw
  // transcript and score payloads. Service role only; nothing is written.
  if (input.action === 'inspect') {
    if (role !== 'service_role') return json({ error: 'service role only' }, 403);
    const ws = Number(input.workspace_id);
    const { data: w } = await admin.from('workspaces').select('id, owner_id, settings').eq('id', ws).maybeSingle();
    if (!w) return json({ error: 'no such workspace' }, 404);
    const inspectBinding = activeTalkrBinding(w, (await loadTalkrConnections(admin, [ws]))[0] ?? null);
    if (!inspectBinding) return json({ error: TALKR_NOT_CONNECTED, configured });
    const base = String(w.settings?.talkr_url || Deno.env.get('TALKR_API_URL') || TALKR_DEFAULT_URL).replace(/\/$/, '');
    const token = await tokenFor(admin, w.owner_id);
    if (!token) return json({ error: 'no token (secret or owner email missing)', configured }, 200);
    const from = new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString();
    const hist = await talkr(base, token, `/v1/history?type=calls&from=${encodeURIComponent(from)}&limit=10`);
    const out: Record<string, unknown> = {
      history: { status: hist.status, scope: hist.body?.scope, total: hist.body?.total, range: hist.body?.range,
        items: (hist.body?.items ?? []).slice(0, 10).map((h: Any) => ({ id: h.id, at: h.at, status: h.status, direction: h.direction, from: h.from_number, to: h.to_number, user: h.user_name, rec: h.has_recording, dur: h.duration_seconds })) },
    };
    const callId = String((input as Any).call_id ?? '');
    if (callId) {
      const t = await talkr(base, token, `/v1/calls/${encodeURIComponent(callId)}/transcript`);
      const sc = await talkr(base, token, `/v1/calls/${encodeURIComponent(callId)}/score`);
      out.transcript = { status: t.status, body: t.body };
      out.score = { status: sc.status, body: sc.body };
      const recId = t.body?.recording?.id;
      if (recId) {
        const a = await fetch(`${base}/v1/recordings/${encodeURIComponent(recId)}/audio`, { headers: { authorization: `Bearer ${token}` } });
        out.audio = { status: a.status, type: a.headers.get('content-type'), length: a.headers.get('content-length') };
        if (!a.ok) out.audio_body = (await a.text()).slice(0, 300);
      }
    }
    return json(out);
  }

  const tally: Tally = { workspaces: 0, calls_seen: 0, calls_written: 0, texts_seen: 0, texts_written: 0, texts_settled: 0, unfiled: 0, relinked: 0, routed: 0, settled: 0, intel_checked: 0, intel_done: 0, audio_copied: 0, errors: [] };

  // Cron walks talkr_connections, not every workspace of the owner. An
  // explicit workspace_id that is unbound still gets last_error recorded.
  const connections = await loadTalkrConnections(admin, onlyWorkspace !== null ? [onlyWorkspace] : undefined);
  const connBy = new Map(connections.map((c) => [c.workspace_id, c]));
  let workspaces: { id: number; owner_id: string; settings: Any }[] = [];
  if (onlyWorkspace !== null) {
    const { data, error: wsErr } = await admin.from('workspaces').select('id, owner_id, settings').eq('id', onlyWorkspace);
    if (wsErr) return json({ error: wsErr.message }, 500);
    workspaces = data ?? [];
  } else if (connections.length) {
    const { data, error: wsErr } = await admin.from('workspaces').select('id, owner_id, settings').in('id', connections.map((c) => c.workspace_id));
    if (wsErr) return json({ error: wsErr.message }, 500);
    workspaces = data ?? [];
  }

  for (const ws of workspaces) {
    const binding = activeTalkrBinding(ws, connBy.get(ws.id) ?? null);
    if (!binding) {
      if (onlyWorkspace !== null) {
        tally.errors.push(`ws ${ws.id}: ${TALKR_NOT_CONNECTED}`);
        await admin.from('call_sync_state').upsert({
          workspace_id: ws.id, last_run_at: new Date().toISOString(), configured, last_error: TALKR_NOT_CONNECTED,
        }, { onConflict: 'workspace_id' });
      }
      continue;
    }
    tally.workspaces++;
    const started = new Date().toISOString();
    const state: Record<string, unknown> = { workspace_id: ws.id, last_run_at: started, configured };
    try {
      if (!configured) throw new Error('TALKR_PARTNER_JWT_SECRET is not set on this project, so the server cannot read Talkr.');
      const base = String(ws.settings?.talkr_url || Deno.env.get('TALKR_API_URL') || TALKR_DEFAULT_URL).replace(/\/$/, '');
      const token = await tokenFor(admin, ws.owner_id);
      if (!token) throw new Error('The workspace owner has no email on their profile, so no Talkr token can be minted.');

      const r = await syncWorkspace(admin, base, token, ws.id, tally, binding.orgId);
      Object.assign(state, r, { last_ok_at: new Date().toISOString(), last_error: null });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      state.last_error = msg;
      tally.errors.push(`ws ${ws.id}: ${msg}`);
    }
    await admin.from('call_sync_state').upsert(state, { onConflict: 'workspace_id' });
  }

  return json({ ok: tally.errors.length === 0, configured, ...tally });
});

async function tokenFor(admin: SupabaseClient, userId: string | null): Promise<string | null> {
  if (!userId) return null;
  const { data: p } = await admin.from('profiles').select('email').eq('id', userId).maybeSingle();
  return partnerToken({ id: userId, email: p?.email ?? null });
}

async function syncWorkspace(admin: SupabaseClient, base: string, token: string, wsId: number, tally: Tally, boundOrgId: string) {
  // ---- 1. Mirror the call history onto the records --------------------------
  const from = new Date(Date.now() - HISTORY_DAYS * 86_400_000).toISOString();
  const hist = await talkr(base, token, `/v1/history?type=calls&from=${encodeURIComponent(from)}&limit=${HISTORY_LIMIT}`);
  if (!hist.ok) throw new Error(`Talkr history ${hist.status}: ${hist.body?.error ?? hist.body?.message ?? 'refused'}`);
  const items: HistoryItem[] = (hist.body?.items ?? []).filter((h: HistoryItem) => h.kind === 'call');

  // Who dialled: Talkr's user id on the call → the member with that email
  // (Talkr links reps by email). Read once per tick; a rep not on Talkr, or
  // not yet in CLOZR, leaves rep_id null and the board falls back to the
  // seller's assigned rep (migration 85).
  const repByTalkrUser = new Map<string, string>();
  let teamBody: unknown = null;
  try {
    const team = await talkr(base, token, '/v1/team/members');
    teamBody = team.body;
    const { data: roster } = await admin.from('workspace_members').select('user_id, profiles(email)').eq('workspace_id', wsId);
    const byEmail = new Map<string, string>();
    for (const m of (roster ?? []) as Any[]) {
      const p = Array.isArray(m.profiles) ? m.profiles[0] : m.profiles;
      if (p?.email) byEmail.set(String(p.email).toLowerCase(), String(m.user_id));
    }
    for (const tm of (team.body?.members ?? []) as Any[]) {
      const uid = byEmail.get(String(tm.email ?? '').toLowerCase());
      if (tm.id && uid) repByTalkrUser.set(String(tm.id), uid);
    }
  } catch { /* attribution is best-effort; the mirror must still run */ }

  // The token sees a Talkr org. It has to be the org bound to this workspace
  // before any communications row or recording is written.
  let observed = talkrOrgFromPayload(hist.body) ?? talkrOrgFromPayload(teamBody);
  if (!observed) observed = await readTalkrOrg((path) => talkr(base, token, path));
  const gate = gateTalkrWrite({ binding: { orgId: boundOrgId }, observedOrgId: observed });
  if (!gate.ok) throw new Error(gate.error);
  tally.calls_seen += items.length;

  if (items.length) {
    // A call with another workspace's contact on this Talkr org is filed
    // there, not here (settings.talkr.elsewhere; _shared/talkr-elsewhere.ts):
    // another workspace's calls go out on this org's lines, so the number dialled,
    // not the line, says whose call it is. A call the dialer already filed
    // here stays here.
    const { here, there } = await routeCalls(admin, wsId, items, tally);
    await fileCalls(admin, wsId, here, repByTalkrUser, tally, true);
    for (const [otherWs, routed] of there) {
      await fileCalls(admin, otherWs, routed, repByTalkrUser, tally, false);
      tally.routed += routed.length;
    }
    // A call the other workspace's dialer filed after this mirror had filed
    // it here: the copy here hands over its transcript and goes, and an
    // unfiled call with that workspace's contact moves there (migration 275).
    const settled = await admin.rpc('talkr_settle_elsewhere', { p_workspace: wsId, p_since: from });
    if (settled.error) tally.errors.push(`ws ${wsId}: talkr_settle_elsewhere: ${settled.error.message}`);
    else for (const r of (settled.data ?? []) as { merged: number; moved: number }[]) tally.settled += (r.merged ?? 0) + (r.moved ?? 0);
  }

  // ---- 1b. Inbound texts ------------------------------------------------------
  // The browser mirror files a text only for the workspace on screen, and only
  // with a Talkr connection: a workspace riding another's org has none, and the
  // org's workspace leaves its contacts alone (275), so a reply to its text was filed
  // nowhere and notified no one. Replies are filed here the way calls are:
  // here, or in the workspace whose contact it is (migration 291).
  try {
    await syncTexts(admin, base, token, wsId, tally);
  } catch (e) {
    tally.errors.push(`ws ${wsId}: texts: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ---- 1c. How outbound texts ended -----------------------------------------
  // Talkr sends no message.* webhooks, so a text CLOZR sent stayed "queued"
  // on the record however it ended. Delivered and failed come from history.
  try {
    await settleTextStatuses(admin, base, token, tally);
  } catch (e) {
    tally.errors.push(`ws ${wsId}: text statuses: ${e instanceof Error ? e.message : String(e)}`);
  }

  // ---- 2. Transcript, notes, score, recording -------------------------------
  const since = new Date(Date.now() - INTEL_WINDOW_DAYS * 86_400_000).toISOString();
  const { data: pending, error: pErr } = await admin.from('communications')
    .select('id, source_id, recording_id, recording_url, transcript_status, call_score, intel_attempts, occurred_at, seller_id, buyer_id, rep_id, coaching_review, duration_s, direction, summary')
    .eq('workspace_id', wsId).eq('source', 'talkr').in('channel', ['call', 'voicemail'])
    .is('intel_synced_at', null).lt('intel_attempts', INTEL_MAX_ATTEMPTS).gte('occurred_at', since)
    .like('source_id', 'call:%').order('occurred_at', { ascending: false }).limit(INTEL_PER_TICK);
  if (pErr) throw new Error(`pending calls: ${pErr.message}`);

  let done = 0;
  for (const c of (pending ?? []) as Pending[]) {
    tally.intel_checked++;
    try {
      if (await intelFor(admin, base, token, wsId, c, tally)) done++;
    } catch (e) {
      tally.errors.push(`call ${c.source_id}: ${e instanceof Error ? e.message : String(e)}`);
      await admin.from('communications').update({ intel_attempts: c.intel_attempts + 1 }).eq('id', c.id);
    }
  }
  tally.intel_done += done;

  const { count } = await admin.from('communications').select('id', { count: 'exact', head: true })
    .eq('workspace_id', wsId).eq('source', 'talkr').in('channel', ['call', 'voicemail']).is('intel_synced_at', null)
    .lt('intel_attempts', INTEL_MAX_ATTEMPTS).gte('occurred_at', since);
  return { calls_seen: items.length, intel_done: done, intel_pending: count ?? 0 };
}

/**
 * Which calls this workspace files, and which go to another workspace on the
 * same Talkr org (public.talkr_elsewhere, migration 275). A failed lookup
 * files everything here, as before the split; the next tick asks again.
 */
async function routeCalls(admin: SupabaseClient, wsId: number, items: HistoryItem[], tally: Tally): Promise<{ here: HistoryItem[]; there: Map<number, HistoryItem[]> }> {
  const there = new Map<number, HistoryItem[]>();
  const keys = items.map((h) => 'call:' + h.id);
  const { data, error } = await admin.rpc('talkr_elsewhere', {
    p_workspace: wsId, p_numbers: [...new Set(items.map(theirNumber).filter((k): k is string => !!k))], p_source_ids: keys,
  });
  if (error) {
    tally.errors.push(`ws ${wsId}: talkr_elsewhere: ${error.message}`);
    return { here: items, there };
  }
  const away = elsewhereFromRows(data as ElsewhereRow[] | null);
  if (!away.numbers.size && !away.sources.size) return { here: items, there };
  // Filed here already: the rep dialled it from this workspace.
  const filedHere = new Set<string>();
  for (let i = 0; i < keys.length; i += 100) {
    const { data: have } = await admin.from('communications').select('source_id, seller_id, buyer_id')
      .eq('workspace_id', wsId).eq('source', 'talkr').in('source_id', keys.slice(i, i + 100));
    for (const r of (have ?? []) as { source_id: string; seller_id: number | null; buyer_id: number | null }[]) {
      if (r.seller_id !== null || r.buyer_id !== null) filedHere.add(r.source_id);
    }
  }
  const here: HistoryItem[] = [];
  for (const h of items) {
    const sourceId = 'call:' + h.id;
    const home = homeFor({ sourceId, their: theirNumber(h), filedHere: filedHere.has(sourceId), away });
    if (home === 'here') here.push(h);
    else there.set(home, [...(there.get(home) ?? []), h]);
  }
  return { here, there };
}

/** Talkr's last word on a text; anything else is still on its way. */
const TEXT_FINAL = ['delivered', 'failed'] as const;
/** History pages read per final status per tick: 1,000 texts, which is a busy day's sends. */
const TEXT_STATUS_PAGES = 5;

/**
 * Outbound texts CLOZR still shows as queued, sending or sent in the last few
 * days get Talkr's final status. Nothing is asked of Talkr when none are open.
 * History is read from the oldest open text forward, one final status at a
 * time, and only rows still open are written, so a status never moves back.
 * Rows are matched on Talkr's message id in any workspace, not just this one:
 * A workspace with no Talkr connection can text on another's lines, so its texts
 * are in this org's history. A message id is unique, so a match is that text.
 */
async function settleTextStatuses(admin: SupabaseClient, base: string, token: string, tally: Tally) {
  const since = new Date(Date.now() - TEXT_HISTORY_DAYS * 86_400_000).toISOString();
  // Every unsettled text: with more than 1,000 waiting, the oldest-first cap never reached the newest.
  const open = await everyRow<{ source_id: string; occurred_at: string }>(() => admin.from('communications').select('source_id, occurred_at')
    .eq('channel', 'sms').eq('direction', 'outbound').eq('source', 'talkr').like('source_id', 'msg:%')
    .or('status.is.null,status.in.(queued,sending,sent)').gte('occurred_at', since).order('occurred_at').order('id'));
  const waiting = new Set(open.map((r) => r.source_id));
  if (!waiting.size) return;
  const from = new Date(Date.parse(open[0]!.occurred_at) - 60_000).toISOString();
  for (const status of TEXT_FINAL) {
    for (let page = 0; page < TEXT_STATUS_PAGES && waiting.size; page++) {
      const r = await talkr(base, token, `/v1/history?type=sms&direction=outbound&status=${status}&from=${encodeURIComponent(from)}&limit=${HISTORY_LIMIT}&offset=${page * HISTORY_LIMIT}`);
      if (!r.ok) throw new Error(`Talkr text history ${r.status}`);
      const items: HistoryItem[] = r.body?.items ?? [];
      // Checked here too, in case a Talkr build ignores the status filter.
      const ids = items.filter((h) => h.kind === 'sms' && h.direction === 'outbound' && h.status === status).map((h) => 'msg:' + h.id).filter((k) => waiting.has(k));
      for (let i = 0; i < ids.length; i += 100) {
        const chunk = ids.slice(i, i + 100);
        const { data: done, error: uErr } = await admin.from('communications').update({ status })
          .eq('source', 'talkr').in('source_id', chunk).or('status.is.null,status.in.(queued,sending,sent)').select('id');
        if (uErr) throw new Error(uErr.message);
        tally.texts_settled += (done ?? []).length;
      }
      // A failed text with Talkr's reason: kept on the row (migration 475), one by one (failures are few).
      if (status === 'failed') {
        for (const h of items) {
          const f = failureOf(h);
          if (!Object.keys(f).length || !ids.includes('msg:' + h.id)) continue;
          await admin.from('communications').update(f).eq('source', 'talkr').eq('source_id', 'msg:' + h.id);
        }
      }
      for (const k of ids) waiting.delete(k);
      if (items.length < HISTORY_LIMIT) break;
    }
  }
}

/**
 * Inbound texts from the last few days, filed where they belong. A failed
 * lookup files nothing: the next tick asks again, rather than a reply landing
 * in the wrong workspace.
 */
async function syncTexts(admin: SupabaseClient, base: string, token: string, wsId: number, tally: Tally) {
  const from = new Date(Date.now() - TEXT_HISTORY_DAYS * 86_400_000).toISOString();
  const items: HistoryItem[] = [];
  for (let page = 0; page < TEXT_INBOUND_PAGES; page++) {
    const r = await talkr(base, token, `/v1/history?type=sms&direction=inbound&from=${encodeURIComponent(from)}&limit=${HISTORY_LIMIT}&offset=${page * HISTORY_LIMIT}`);
    if (!r.ok) throw new Error(`Talkr text history ${r.status}`);
    const got: HistoryItem[] = r.body?.items ?? [];
    items.push(...got.filter((h) => h.kind === 'sms' && h.direction === 'inbound'));
    if (got.length < HISTORY_LIMIT) break;
  }
  tally.texts_seen += items.length;
  if (!items.length) return;

  const keys = items.map((h) => 'msg:' + h.id);
  const { data, error } = await admin.rpc('talkr_elsewhere', {
    p_workspace: wsId, p_numbers: [...new Set(items.map(theirNumber).filter((k): k is string => !!k))], p_source_ids: keys,
  });
  if (error) throw new Error(`talkr_elsewhere: ${error.message}`);
  const away = elsewhereFromRows(data as ElsewhereRow[] | null);
  // Filed on a record here already (the browser mirror, or a composer): it stays.
  const filedHere = new Set<string>();
  for (let i = 0; i < keys.length; i += 100) {
    const { data: have } = await admin.from('communications').select('source_id, seller_id, buyer_id')
      .eq('workspace_id', wsId).eq('source', 'talkr').in('source_id', keys.slice(i, i + 100));
    for (const h of (have ?? []) as { source_id: string; seller_id: number | null; buyer_id: number | null }[]) {
      if (h.seller_id !== null || h.buyer_id !== null) filedHere.add(h.source_id);
    }
  }
  // A reply follows the line it came in on: a line only one workspace has (rep_phone_numbers) files
  // its texts there, so a Compr reply on Alex's Compr line stays in Compr even when Acme Homes texted
  // the same person last. A line two workspaces share falls back to who texted them last (homeFor).
  const lineWs = new Map<string, Set<number>>();
  const lines = [...new Set(items.map((h) => normalizedPhone(h.to_number)).filter((k): k is string => !!k))];
  if (lines.length) {
    const { data: owned, error: lineErr } = await admin.from('rep_phone_numbers').select('workspace_id, phone_e164').in('phone_e164', lines);
    if (lineErr) throw new Error(`lines: ${lineErr.message}`);
    for (const r of (owned ?? []) as { workspace_id: number; phone_e164: string }[]) {
      const k = normalizedPhone(r.phone_e164);
      if (k) lineWs.set(k, (lineWs.get(k) ?? new Set()).add(Number(r.workspace_id)));
    }
  }
  const byWs = new Map<number, HistoryItem[]>();
  for (const h of items) {
    const sourceId = 'msg:' + h.id;
    const line = normalizedPhone(h.to_number);
    const only = line ? lineWs.get(line) : undefined;
    // Already filed in a workspace (here or another): it stays where it is.
    const filed = away.sources.get(sourceId) ?? (filedHere.has(sourceId) ? 'here' : undefined);
    const home = filed !== undefined ? filed
      : only && only.size === 1 ? [...only][0]
      : homeFor({ sourceId, their: theirNumber(h), filedHere: false, away });
    const ws = home === 'here' ? wsId : home;
    byWs.set(ws, [...(byWs.get(ws) ?? []), h]);
  }
  const strangers: HistoryItem[] = [];
  for (const [ws, list] of byWs) strangers.push(...await fileTexts(admin, ws, list, tally));
  if (strangers.length) await fileStrangers(admin, wsId, strangers, tally);
}

/**
 * Texts from a number no workspace has a record for. They used to be dropped,
 * and with them a seller texting "125k" back to a rep's line, a reply from a
 * second phone, a partner sending deals. Each is filed unattached, so the
 * Inbox shows the thread and the bell rings the line's owner
 * (inbox_on_communication); adding the number to a record later picks the
 * thread up. The workspace is the one whose team line it came in on when only
 * one has that line (rep_phone_numbers), else this one.
 */
async function fileStrangers(admin: SupabaseClient, wsId: number, items: HistoryItem[], tally: Tally) {
  const lines = [...new Set(items.map((h) => normalizedPhone(h.to_number)).filter((k): k is string => !!k))];
  const owners = new Map<string, Set<number>>();
  if (lines.length) {
    const { data, error } = await admin.from('rep_phone_numbers').select('workspace_id, phone_e164').in('phone_e164', lines);
    if (error) throw new Error(`lines: ${error.message}`);
    for (const r of (data ?? []) as { workspace_id: number; phone_e164: string }[]) {
      const k = normalizedPhone(r.phone_e164);
      if (k) owners.set(k, (owners.get(k) ?? new Set()).add(Number(r.workspace_id)));
    }
  }
  const byWs = new Map<number, Record<string, unknown>[]>();
  for (const h of items) {
    const line = normalizedPhone(h.to_number);
    const on = line ? owners.get(line) : undefined;
    const ws = on && on.size === 1 && !on.has(wsId) ? [...on][0] : wsId;
    byWs.set(ws, [...(byWs.get(ws) ?? []), {
      workspace_id: ws, seller_id: null, buyer_id: null, channel: 'sms', direction: 'inbound',
      occurred_at: h.at, from_phone: h.from_number, to_phone: h.to_number, body: h.body,
      status: h.status || 'received', source: 'talkr', source_id: 'msg:' + h.id,
    }]);
  }
  for (const [ws, rows] of byWs) {
    // A row already in any workspace (filed there by a dialer or composer) is not filed twice.
    const { data: have } = await admin.from('communications').select('source_id').eq('source', 'talkr').in('source_id', rows.map((r) => String(r.source_id)));
    const seen = new Set(((have ?? []) as { source_id: string }[]).map((r) => r.source_id));
    const fresh = rows.filter((r) => !seen.has(String(r.source_id)));
    if (!fresh.length) continue;
    const { data, error } = await admin.from('communications').upsert(fresh, { onConflict: 'workspace_id,source,source_id', ignoreDuplicates: true }).select('id');
    if (error) throw new Error(`unknown-number texts (ws ${ws}): ${error.message}`);
    tally.texts_written += (data ?? []).length;
    tally.unfiled += (data ?? []).length;
  }
}

/**
 * Insert inbound texts into one workspace, on the seller or buyer with that
 * number there. A text from a number with no record there is handed back for
 * fileStrangers. A row already there is left alone (the triggers made its bell
 * row the first time).
 */
async function fileTexts(admin: SupabaseClient, targetWs: number, items: HistoryItem[], tally: Tally): Promise<HistoryItem[]> {
  const lookupKeys = [...new Set(items.map((h) => normalizedPhone(h.from_number)).filter((k): k is string => !!k))];
  const sellerBy = new Map<string, number>();
  const buyerBy = new Map<string, number>();
  for (let i = 0; i < lookupKeys.length; i += 150) {
    const chunk = lookupKeys.slice(i, i + 150);
    const [sellers, buyers] = await Promise.all([
      admin.from('sellers').select('id, phone, phone_key').eq('workspace_id', targetWs).is('archived_at', null).in('phone_key', chunk).order('id'),
      admin.from('buyers').select('id, phone, phone_key').eq('workspace_id', targetWs).in('phone_key', chunk).order('id'),
    ]);
    if (sellers.error) throw new Error(`sellers by phone: ${sellers.error.message}`);
    if (buyers.error) throw new Error(`buyers by phone: ${buyers.error.message}`);
    for (const x of sellers.data ?? []) { const k = phoneKey(x.phone_key ?? x.phone); if (k && !sellerBy.has(k)) sellerBy.set(k, x.id); }
    for (const x of buyers.data ?? []) { const k = phoneKey(x.phone_key ?? x.phone); if (k && !buyerBy.has(k)) buyerBy.set(k, x.id); }
  }
  const rows: Record<string, unknown>[] = [];
  const strangers: HistoryItem[] = [];
  for (const h of items) {
    const theirs = phoneKey(h.from_number);
    if (!theirs) continue;
    const sellerId = sellerBy.get(theirs) ?? null;
    const buyerId = sellerId === null ? (buyerBy.get(theirs) ?? null) : null;
    if (sellerId === null && buyerId === null) { strangers.push(h); continue; }
    rows.push({
      workspace_id: targetWs, seller_id: sellerId, buyer_id: buyerId, channel: 'sms', direction: 'inbound',
      occurred_at: h.at, from_phone: h.from_number, to_phone: h.to_number, body: h.body,
      status: h.status || 'received', source: 'talkr', source_id: 'msg:' + h.id,
    });
  }
  if (!rows.length) return strangers;
  const { data, error } = await admin.from('communications')
    .upsert(rows, { onConflict: 'workspace_id,source,source_id', ignoreDuplicates: true }).select('id');
  if (error) throw new Error(`texts upsert: ${error.message}`);
  tally.texts_written += (data ?? []).length;
  return strangers;
}

/**
 * Upsert Talkr's calls into one workspace, filed on the seller or buyer there
 * whose number is on the other end. `relink` also re-files that workspace's
 * unfiled calls whose number has since become a record.
 */
async function fileCalls(admin: SupabaseClient, targetWs: number, items: HistoryItem[], repByTalkrUser: Map<string, string>, tally: Tally, relink: boolean) {
  if (!items.length && !relink) return;
  // Unfiled calls from the last 30 days, re-linked below once their number
  // has become a record. Read first so their numbers join the lookup.
  const { data: loose } = relink ? await admin.from('communications').select('id, direction, from_phone, to_phone')
    .eq('workspace_id', targetWs).eq('source', 'talkr').in('channel', ['call', 'voicemail'])
    .is('seller_id', null).is('buyer_id', null).gte('occurred_at', new Date(Date.now() - 30 * 86_400_000).toISOString()).limit(500) : { data: [] as { id: number; direction: string; from_phone: string | null; to_phone: string | null }[] };

  // Only the numbers this run has in hand, by the indexed phone_key
  // ((workspace_id, phone_key) on both tables). Every seller and every buyer
  // in the workspace (270k buyers) was read every two minutes.
  const theirNumbers = [
    ...items.map((h) => (h.direction === 'outbound' ? h.to_number : h.from_number)),
    ...(loose ?? []).map((c) => (c.direction === 'outbound' ? c.to_phone : c.from_phone)),
  ];
  const lookupKeys = [...new Set(theirNumbers.map(normalizedPhone).filter((k): k is string => !!k))];
  const sellerBy = new Map<string, number>();
  const buyerBy = new Map<string, number>();
  for (let i = 0; i < lookupKeys.length; i += 150) {
    const chunk = lookupKeys.slice(i, i + 150);
    const [sellers, buyers] = await Promise.all([
      admin.from('sellers').select('id, phone, phone_key').eq('workspace_id', targetWs).is('archived_at', null).in('phone_key', chunk).order('id'),
      admin.from('buyers').select('id, phone, phone_key').eq('workspace_id', targetWs).in('phone_key', chunk).order('id'),
    ]);
    if (sellers.error) throw new Error(`sellers by phone: ${sellers.error.message}`);
    if (buyers.error) throw new Error(`buyers by phone: ${buyers.error.message}`);
    for (const s of sellers.data ?? []) { const k = phoneKey(s.phone_key ?? s.phone); if (k && !sellerBy.has(k)) sellerBy.set(k, s.id); }
    for (const b of buyers.data ?? []) { const k = phoneKey(b.phone_key ?? b.phone); if (k && !buyerBy.has(k)) buyerBy.set(k, b.id); }
  }

  // A call already filed keeps its filing. The dialer files a call on the
  // record the rep actually dialled (a buyer who shares a number with a
  // seller, a record moved by hand), and matching the number again here
  // would move it back onto whichever seller has that number.
  const filed = new Map<string, { seller_id: number | null; buyer_id: number | null }>();
  const keys = items.map((h) => 'call:' + h.id);
  for (let i = 0; i < keys.length; i += 100) {
    const { data: have } = await admin.from('communications').select('source_id, seller_id, buyer_id')
      .eq('workspace_id', targetWs).eq('source', 'talkr').in('source_id', keys.slice(i, i + 100));
    for (const r of (have ?? []) as { source_id: string; seller_id: number | null; buyer_id: number | null }[]) {
      if (r.seller_id !== null || r.buyer_id !== null) filed.set(r.source_id, r);
    }
  }

  const rows: Record<string, unknown>[] = [];
  for (const h of items) {
    const theirs = phoneKey(h.direction === 'outbound' ? h.to_number : h.from_number);
    if (!theirs) continue;
    const kept = filed.get('call:' + h.id);
    const sellerId = kept ? kept.seller_id : (sellerBy.get(theirs) ?? null);
    const buyerId = kept ? kept.buyer_id : sellerId === null ? (buyerBy.get(theirs) ?? null) : null;
    // A number with no CLOZR record behind it is not a lead, so no record is
    // invented for it; the call is still kept (unfiled) so its transcript and
    // score accumulate, and the moment a seller or buyer with that number is
    // added the re-link below puts the history on them.
    if (sellerId === null && buyerId === null) tally.unfiled++;
    rows.push({
      workspace_id: targetWs, seller_id: sellerId, buyer_id: buyerId,
      channel: h.status === 'voicemail' || (unanswered(h) && h.has_recording) ? 'voicemail' : 'call',
      direction: h.direction, occurred_at: h.at, from_phone: h.from_number, to_phone: h.to_number,
      body: h.body,
      // Only when Talkr has one: the dialer writes the outcome on the call
      // the moment it is saved (lib/call-outcome-write), and a mirror run
      // before Talkr has the disposition must not blank it.
      ...(h.disposition_label || h.note ? { summary: [h.disposition_label, h.note].filter(Boolean).join(' — ') } : {}),
      // The disposition on its own and the failure, so communications_bad_number (migration 475) can mark a wrong or dead number.
      ...(h.disposition_label ? { disposition: h.disposition_label } : {}),
      ...failureOf(h),
      duration_s: h.duration_seconds, status: unanswered(h) ? (h.has_recording ? 'voicemail' : 'missed') : h.status, source: 'talkr', source_id: 'call:' + h.id,
      talkr_user_id: h.user_id ?? null,
      // Only set when known: a null here on a redelivery would erase a rep already credited.
      ...(h.user_id && repByTalkrUser.get(String(h.user_id)) ? { rep_id: repByTalkrUser.get(String(h.user_id)) } : {}),
    });
  }
  // Re-link: unfiled calls whose number has since become a record.
  const relinks: { id: number; seller_id: number | null; buyer_id: number | null }[] = [];
  for (const c of loose ?? []) {
    const theirs = phoneKey(c.direction === 'outbound' ? c.to_phone : c.from_phone);
    if (!theirs) continue;
    const sellerId = sellerBy.get(theirs) ?? null;
    const buyerId = sellerId === null ? (buyerBy.get(theirs) ?? null) : null;
    if (sellerId === null && buyerId === null) continue;
    relinks.push({ id: c.id, seller_id: sellerId, buyer_id: buyerId });
  }
  if (!rows.length && !relinks.length) return;
  // Only the columns the mirror owns: an existing row keeps its transcript,
  // notes and score, and a summary or rep_id left out here keeps what it has.
  // talkr_mirror_calls (migration 294) writes a row only when a value differs,
  // so an unchanged call costs no update, no index churn and no Realtime event.
  const { data, error } = await admin.rpc('talkr_mirror_calls', { p_ws: targetWs, p_rows: rows, p_relink: relinks });
  if (error) throw new Error(`talkr_mirror_calls: ${error.message}`);
  const done = (data ?? {}) as { written?: number; relinked?: number };
  tally.calls_written += done.written ?? 0;
  tally.relinked += done.relinked ?? 0;
}

/** One call's intel. Returns true when the row is finished (nothing more to wait for). */
async function intelFor(admin: SupabaseClient, base: string, token: string, wsId: number, c: Pending, tally: Tally): Promise<boolean> {
  const callId = c.source_id.slice(5);
  const patch: Record<string, unknown> = { intel_attempts: c.intel_attempts + 1 };

  // An outbound call the rep logged as a voicemail, or too short to be a
  // conversation, is not transcribed, recorded into our bucket or scored:
  // there is nothing to coach and every step costs.
  if (c.direction === 'outbound' && (isVoicemailDrop({ outcome: c.summary }) || (c.duration_s != null && c.duration_s < CONVERSATION_MIN_SECONDS))) {
    patch.transcript_status = 'skipped';
    patch.coaching_review = c.coaching_review ?? { status: 'skipped', error: 'Voicemail or no conversation: not transcribed or scored.', scored_at: new Date().toISOString() };
    patch.intel_synced_at = new Date().toISOString();
    const { error } = await admin.from('communications').update(patch).eq('id', c.id);
    if (error) throw new Error(`update: ${error.message}`);
    return true;
  }

  const t = await talkr(base, token, `/v1/calls/${encodeURIComponent(callId)}/transcript`);
  if (t.status === 404) {
    // Talkr no longer has the call: nothing will ever arrive.
    patch.transcript_status = 'no_recording'; patch.intel_synced_at = new Date().toISOString();
    await admin.from('communications').update(patch).eq('id', c.id);
    return true;
  }
  if (!t.ok) throw new Error(`transcript ${t.status}: ${t.body?.error ?? t.body?.message ?? 'refused'}`);

  const rec = t.body?.recording ?? null;
  const tr = t.body?.transcript ?? null;
  let transcriptTerminal = false;
  // The timed lines, for the scorecard's insights ("at 3:04 you said...").
  let timeline: string | null = null;

  if (rec?.status === 'deleted' || ((!rec || rec.status === 'absent') && Date.now() - Date.parse(c.occurred_at) > RECORDING_GRACE_MS)) {
    patch.transcript_status = 'no_recording'; transcriptTerminal = true;
  } else if (!rec || rec.status === 'absent') {
    // The carrier posts the recording a minute or so after hang-up; this tick
    // can be earlier than that. Wait rather than give up on it for good.
    patch.transcript_status = 'processing';
  } else if (!t.body?.configured) {
    patch.transcript_status = 'not_configured'; transcriptTerminal = true;
  } else if (tr?.status === 'completed') {
    const text = tr.full_text
      || (tr.segments ?? []).map((g: Any) => (g.speaker === 'rep' ? 'Rep: ' : g.speaker === 'contact' ? 'Contact: ' : '') + g.text).join('\n')
      || null;
    patch.transcript = text;
    patch.transcript_status = 'completed';
    patch.ai_notes = { summary: tr.summary ?? null, ...(tr.ai ?? {}), model: tr.ai_model ?? null };
    transcriptTerminal = true;
    // The timed segments drive the call player's synced transcript. Their own
    // update, so a project without migration 106 still stores everything else.
    const segments = (tr.segments ?? []).filter((g: Any) => typeof g?.start === 'number' && String(g?.text ?? '').trim())
      .map((g: Any) => ({ start: g.start, end: typeof g.end === 'number' ? g.end : g.start, speaker: g.speaker === 'rep' || g.speaker === 'contact' ? g.speaker : 'unknown', text: String(g.text).trim() }));
    if (segments.length) {
      timeline = segmentsForPrompt(segments as CallSegment[], 24_000);
      const { error: segErr } = await admin.from('communications').update({ transcript_segments: segments }).eq('id', c.id);
      if (segErr && !/transcript_segments/.test(segErr.message)) tally.errors.push(`segments ${callId}: ${segErr.message}`);
    }
  } else if (tr?.status === 'failed') {
    // Talkr's own failure reason travels with the row, so the record can say why.
    patch.transcript_status = 'failed'; patch.ai_notes = { error: tr.error ?? 'Transcription failed on Talkr.' }; transcriptTerminal = true;
  } else if (rec.status === 'failed') {
    patch.transcript_status = 'failed'; patch.ai_notes = { error: 'The recording failed on Talkr.' }; transcriptTerminal = true;
  } else {
    // queued / processing, or the recording is still being written
    patch.transcript_status = 'processing';
    if (rec.status === 'completed' && !tr) {
      // A finished recording nobody asked to transcribe: ask once.
      await talkr(base, token, `/v1/recordings/${encodeURIComponent(rec.id)}/transcribe`, { method: 'POST', body: JSON.stringify({ force: false }) });
    }
  }
  if (rec?.id) patch.recording_id = rec.id;

  // A transcript that is a voicemail greeting and the rep's message: no copy of
  // the audio, no scorecard and no Talkr score.
  const voicemail = patch.transcript_status === 'completed' && typeof patch.transcript === 'string'
    && isVoicemailDrop({ transcript: patch.transcript, durationS: c.duration_s });
  if (voicemail) {
    patch.score_overall = null;
    if (!c.coaching_review) patch.coaching_review = { status: 'skipped', error: 'Voicemail: not scored.', scored_at: new Date().toISOString() };
  }

  // The recording itself, copied once into our bucket.
  if (rec?.status === 'completed' && !c.recording_url && !voicemail) {
    try {
      const res = await fetch(`${base}/v1/recordings/${encodeURIComponent(rec.id)}/audio`, { headers: { authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error(`audio ${res.status}`);
      {
        const bytes = new Uint8Array(await res.arrayBuffer());
        const type = res.headers.get('content-type')?.split(';')[0] || 'audio/mpeg';
        const ext = type.includes('wav') ? 'wav' : type.includes('ogg') ? 'ogg' : type.includes('webm') ? 'webm' : type.includes('mp4') ? 'm4a' : 'mp3';
        const path = `${wsId}/${callId}.${ext}`;
        const up = await admin.storage.from(BUCKET).upload(path, bytes, { contentType: type, upsert: true });
        if (up.error) throw new Error(up.error.message);
        patch.recording_url = `storage:${BUCKET}/${path}`;
        tally.audio_copied++;
      }
    } catch (e) {
      tally.errors.push(`audio ${callId}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // Native scorecard off the finished transcript. A hang-up card (source live)
  // was graded on what the browser heard; the recording transcript replaces it.
  // A failure is stored so the next tick does not spend another model call.
  // Talkr's own score, below, stays on call_score.
  // A voicemail or quick hang-up is not coached: no card, and no model call.
  if (!voicemail && patch.transcript_status === 'completed' && typeof patch.transcript === 'string' && patch.transcript.trim().length >= 40 && shouldRefreshCoaching(c.coaching_review, 'recording')) {
    const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
    const names = apiKey ? await coachingNames(admin, c) : null;
    if (!apiKey) {
      if (!c.coaching_review) patch.coaching_review = { status: 'not_configured', error: 'ANTHROPIC_API_KEY is not set.', scored_at: new Date().toISOString() };
    } else if (names && !isConversation(patch.transcript, { repName: names.rep, prospectName: names.prospect, durationS: c.duration_s })) {
      if (!c.coaching_review) patch.coaching_review = { status: 'skipped', error: 'No two-sided conversation to coach.', scored_at: new Date().toISOString() };
    } else if (names) {
      try {
        const review = await coachTranscript({
          apiKey, transcript: patch.transcript, repName: names.rep, prospectName: names.prospect, source: 'recording',
          talk: measureTalkSplit(patch.transcript, names.rep, names.prospect),
          timeline, durationS: c.duration_s, sellerCall: c.buyer_id == null, ws: wsId,
        });
        patch.coaching_review = review;
        patch.score_overall = review.overall;
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        tally.errors.push(`coaching ${callId}: ${msg}`);
        patch.coaching_review = { status: 'failed', error: msg.slice(0, 300), scored_at: new Date().toISOString() };
      }
    }
  }

  // Talkr's coaching score: read it; queue it when the transcript is done and none exists.
  let scoreTerminal = false;
  if (voicemail) {
    scoreTerminal = true;
  } else if (patch.transcript_status === 'completed') {
    const s = await talkr(base, token, `/v1/calls/${encodeURIComponent(callId)}/score`);
    if (s.ok) {
      const score = s.body?.score ?? null;
      if (!s.body?.configured) scoreTerminal = true;
      else if (score?.status === 'completed') {
        patch.call_score = score;
        // The native card owns the grade on the record. Talkr's number fills in only when we have no card.
        if (typeof patch.score_overall !== 'number') patch.score_overall = typeof score.overall === 'number' ? Math.round(score.overall) : null;
        scoreTerminal = true;
      } else if (score?.status === 'failed') {
        patch.call_score = score; scoreTerminal = true;
      } else if (!score) {
        await talkr(base, token, `/v1/calls/${encodeURIComponent(callId)}/score`, { method: 'POST', body: JSON.stringify({ force: false }) });
      }
    } else if (s.status === 404 || s.status === 403) {
      scoreTerminal = true; // no scoring on this Talkr, or not ours to read
    }
  } else if (transcriptTerminal) {
    scoreTerminal = true; // no transcript ever → no score ever
  }

  // Audio that will not download (three tries) does not hold the row open forever.
  const audioSettled = voicemail || rec?.status !== 'completed' || !!(patch.recording_url ?? c.recording_url) || c.intel_attempts + 1 >= 3;
  const finished = transcriptTerminal && scoreTerminal && audioSettled;
  if (finished) patch.intel_synced_at = new Date().toISOString();
  const { error } = await admin.from('communications').update(patch).eq('id', c.id);
  if (error) throw new Error(`update: ${error.message}`);
  return finished;
}

async function coachingNames(admin: SupabaseClient, c: Pending): Promise<{ rep: string; prospect: string }> {
  let prospect = '';
  let rep = '';
  if (c.seller_id) {
    const { data } = await admin.from('sellers').select('name').eq('id', c.seller_id).maybeSingle();
    prospect = firstName((data as { name?: string } | null)?.name, '');
  }
  if (!prospect && c.buyer_id) {
    const { data } = await admin.from('buyers').select('name').eq('id', c.buyer_id).maybeSingle();
    prospect = firstName((data as { name?: string } | null)?.name, '');
  }
  if (c.rep_id) {
    const { data } = await admin.from('profiles').select('full_name').eq('id', c.rep_id).maybeSingle();
    rep = firstName((data as { full_name?: string } | null)?.full_name, '');
  }
  return { rep: rep || 'Rep', prospect: prospect || 'Prospect' };
}
