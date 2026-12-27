// New opt-outs (contact_opt_outs, talkr_synced_at null) become a Talkr contact
// status 'dnc', so the Inbox (lib/inbox-folders.ts optedOutOf) drops the
// thread and Talkr will not text it again. Only someone who asked to stop in
// words lands here (migration 568). Best effort, a few per tick: a row is stamped after one
// try either way so a Talkr outage never loops.

import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { activeTalkrBinding, gateTalkrWrite, readTalkrOrg } from '../_shared/talkr-binding.ts';
import { loadTalkrConnections } from '../_shared/talkr-connect.ts';
import { TALKR_DEFAULT_URL, tokenCache } from '../_shared/talkr-outreach.ts';

type Row = { id: number; workspace_id: number; phone_key: string; record_kind: string | null; record_id: number | null };

export async function syncOptOutsToTalkr(admin: SupabaseClient, limit = 10): Promise<number> {
  const { data, error } = await admin.from('contact_opt_outs')
    .select('id, workspace_id, phone_key, record_kind, record_id')
    .is('talkr_synced_at', null).not('phone_key', 'is', null).order('id').limit(limit);
  if (error || !data?.length) return 0;
  const tokenFor = tokenCache(admin);
  let marked = 0;
  for (const r of data as Row[]) {
    try {
      marked += await markDnc(admin, r, tokenFor);
    } catch (err) {
      console.error('plan-tick talkr dnc', r.id, err instanceof Error ? err.message : err);
    }
    await admin.from('contact_opt_outs').update({ talkr_synced_at: new Date().toISOString() }).eq('id', r.id);
  }
  return marked;
}

async function markDnc(admin: SupabaseClient, r: Row, tokenFor: (id: string | null) => Promise<string | null>): Promise<number> {
  const { data: ws } = await admin.from('workspaces').select('settings, owner_id').eq('id', r.workspace_id).maybeSingle();
  const binding = activeTalkrBinding({ id: r.workspace_id, settings: ws?.settings }, (await loadTalkrConnections(admin, [r.workspace_id]))[0] ?? null);
  if (!binding) return 0;
  const table = r.record_kind === 'seller' ? 'sellers' : 'buyers';
  const { data: rec } = r.record_id ? await admin.from(table).select('assigned_to').eq('id', r.record_id).maybeSingle() : { data: null };
  const token = await tokenFor((rec?.assigned_to as string | null) ?? (ws?.owner_id as string | null) ?? null);
  if (!token) return 0;
  const base = String((ws?.settings as Record<string, unknown> | null)?.talkr_url || Deno.env.get('TALKR_API_URL') || TALKR_DEFAULT_URL).replace(/\/$/, '');
  const call = async (path: string, init: RequestInit = {}) => {
    const res = await fetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(8000), headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) } });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) as Record<string, unknown> };
  };
  if (!gateTalkrWrite({ binding, observedOrgId: await readTalkrOrg((p) => call(p)) }).ok) return 0;
  const digits = r.phone_key.replace(/\D/g, '').slice(-10);
  if (digits.length !== 10) return 0;
  const found = await call(`/v1/contacts?q=${digits}&limit=10`);
  const contacts = ((found.body?.contacts ?? []) as { id: string; status?: string; phones?: { phone_e164?: string }[] }[])
    .filter((c) => c.status !== 'dnc' && (c.phones ?? []).some((p) => String(p.phone_e164 ?? '').replace(/\D/g, '').endsWith(digits)));
  let n = 0;
  for (const c of contacts) {
    const res = await call(`/v1/contacts/${encodeURIComponent(c.id)}`, { method: 'PATCH', body: JSON.stringify({ status: 'dnc' }) });
    if (res.ok) n++;
  }
  return n;
}
