/**
 * POST /site-contract  (verify_jwt OFF; the credential is an ingest key)
 *
 * Your website's "Accept my offer". A seller who has their final
 * offer picks a closing date and taps Accept; the site calls this with the
 * same ingest key it sends leads with. It finds or creates the seller, fills
 * the workspace's purchase agreement (name, address, price, closing date) and
 * answers with the seller's signing link, so they sign on the spot.
 *
 * The seller signs first. The company signer's link goes out only after, so
 * nothing is binding until Acme Homes countersigns, and the blanks the offer
 * cannot fill (title company, days) are still the company signer's to fill.
 *
 *   { external_id, seller: { name, email?, phone? },
 *     property: { line1, city?, state, zip? }, price, close_date: 'YYYY-MM-DD' }
 *   → { ok, status: 'sent' | 'signed' | 'completed', sign_url?, contract_id, ref }
 *
 * A second call for the same external_id returns the agreement the first one
 * made. If the terms changed and the seller has not signed, the old one is
 * voided and a new one is made.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import { ALLOW_HEADERS, clientIp, rateLimit, serverError, tooMany } from '../_shared/security.ts';
import { type Any, loadCompany, loadParties, logEvent, partySigner, signUrl } from '../_shared/docs.ts';
import { createPdfContract } from '../_shared/pdf-contracts.ts';
import { safeOrigin } from '../_shared/parity/security.ts';
import { flatToEnvelope } from '../_shared/flat.ts';
import { acceptTags, acceptTokens, fullAddress, mayCreate, money, longDate, readAccept, sameTerms, type SiteAccept } from '../_shared/site-contract.ts';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': ALLOW_HEADERS, 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });

// Acme Homes' own purchase agreement (migration 180). A workspace can name
// another with ingest_sources.settings.psa_template_key.
const DEFAULT_PSA_KEY = 'pdf_muujy0xcp6xh';
const CLOSED = ['completed', 'voided', 'declined', 'expired'];

async function sha256(s: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function psaTemplate(db: SupabaseClient, ws: number, key: string): Promise<Record<string, Any> | null> {
  const live = () => db.from('doc_templates').select('*').eq('workspace_id', ws).eq('mode', 'pdf').eq('active', true).is('archived_at', null).is('superseded_at', null);
  const { data: byKey } = await live().eq('key', key).maybeSingle();
  if (byKey) return byKey;
  const { data: byName } = await live().eq('kind', 'psa').ilike('name', 'Acme Homes PSA%').order('id', { ascending: false }).limit(1);
  return byName?.[0] ?? null;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const auth = req.headers.get('authorization') ?? '';
  const key = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!key) return json({ error: 'missing bearer token' }, 401);

  // Service role, as in ingest: the workspace comes from the key, never the body.
  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const ip = clientIp(req);
  const { data: src } = await db.from('ingest_sources').select('id, workspace_id, name, active, settings').eq('key_hash', await sha256(key)).maybeSingle();
  if (!src) {
    const rl = await rateLimit(db, `site-contract:badkey:${ip}`, 30, 600);
    if (!rl.allowed) return tooMany(CORS, rl);
    return json({ error: 'unknown key' }, 401);
  }
  if (!src.active) return json({ error: 'key is disabled' }, 403);
  // A lead-source or dialer key can add leads; it has no business minting agreements.
  if (!mayCreate(src)) return json({ error: 'this key cannot create agreements' }, 403);
  // An agreement is a rare event. A runaway caller is stopped long before it matters.
  const perKey = await rateLimit(db, `site-contract:key:${src.id}`, 40, 3600);
  if (!perKey.allowed) return tooMany(CORS, perKey);

  let body: unknown;
  try { body = await req.json(); } catch { return json({ error: 'body is not valid JSON' }, 400); }
  const a = readAccept(body);
  if ('error' in a) return json({ ok: false, error: a.error }, 422);

  const ws = src.workspace_id as number;
  const origin = safeOrigin();
  try {
    // ---- the same offer accepted before?
    const { data: prior } = await db.from('contracts').select('*').eq('workspace_id', ws).contains('tags', [`offer:${a.externalId}`]).order('id', { ascending: false }).limit(5);
    const done = (prior ?? []).find((c) => c.status === 'completed');
    if (done) return json({ ok: true, status: 'completed', contract_id: done.id, ref: done.ref_number });
    const open = (prior ?? []).find((c) => !CLOSED.includes(String(c.status)) && !c.voided_at && !c.deleted_at);
    if (open) {
      const { data: s } = await db.from('contract_signers').select('token, status').eq('contract_id', open.id).eq('role', 'seller').maybeSingle();
      if (s?.status === 'signed') return json({ ok: true, status: 'signed', contract_id: open.id, ref: open.ref_number });
      if (s?.token && sameTerms(open.tags, a)) return json({ ok: true, status: 'sent', contract_id: open.id, ref: open.ref_number, sign_url: signUrl(origin, s.token) });
      // New price or date, and nobody has signed: the old paper must not stay signable.
      const now = new Date().toISOString();
      const reason = 'Replaced: the seller accepted again with a different price or closing date.';
      await db.from('contracts').update({ status: 'voided', voided_at: now, void_reason: reason, last_event: { status: 'voided', source: 'site-contract', at: now } }).eq('id', open.id);
      await logEvent(db, open, 'voided', { reason, by: 'site-contract' }, { actor_type: 'system', ip });
    }

    // ---- the seller: the website lead this offer came from, matched on the phone
    const flat = {
      event: 'lead.create', external_id: `site-contract:${a.externalId}`,
      name: a.name, phone: a.phone ?? undefined, email: a.email ?? undefined,
      address: a.line1, city: a.city ?? undefined, state: a.state, zip: a.zip ?? undefined,
      tags: 'Website,Accepted online',
      notes: `Accepted the Acme Homes offer of ${money(a.price)} on the website. Closing date they picked: ${longDate(a.closeDate)}.`,
    };
    const envelope = flatToEnvelope(String(src.name), flat, flat.external_id);
    if ('error' in envelope) return json({ ok: false, error: envelope.error }, 422);
    const { data: applied, error: applyErr } = await db.rpc('ingest_apply_flat', { p_workspace_id: ws, p_envelope: envelope });
    if (applyErr) return serverError(CORS, `site-contract ingest_apply_flat failed source_id=${flat.external_id}`, applyErr);
    const got = (applied ?? {}) as { id?: number; kind?: string; deal_id?: number | null };
    const sellerId = Number(got.id);
    // A repeat with changed terms comes back through ingest_patch_flat; any answer naming a buyer is not ours.
    if (!sellerId || (got.kind && got.kind !== 'seller')) return json({ ok: false, error: 'could not find or create the seller' }, 500);
    const dealId = got.deal_id ? Number(got.deal_id) : null;

    // ---- the paper
    const settings = (src.settings ?? {}) as { psa_template_key?: string };
    const tpl = await psaTemplate(db, ws, String(settings.psa_template_key || DEFAULT_PSA_KEY));
    if (!tpl) return json({ ok: false, error: 'no purchase agreement template', code: 'no_template' }, 409);
    const { company } = await loadCompany(db, ws);
    const parties = await loadParties(db, ws, { sellerId, dealId });
    const signers = ((tpl.signers as Any[]) ?? []).map((r) => {
      const base = partySigner(r, { ...parties, company });
      return r.role === 'seller'
        ? { ...base, optional: false, name: a.name, email: a.email ?? base.email, phone: a.phone ?? base.phone, recipient_type: 'signer' }
        : { ...base, recipient_type: r.recipient_type ?? null };
    });
    if (!signers.some((s) => s.role === 'seller')) return json({ ok: false, error: 'the template has no seller signer', code: 'no_template' }, 409);

    const out: Any = await createPdfContract(db, {
      ws, userId: tpl.created_by ?? null, origin, template: tpl, kind: String(tpl.kind),
      name: `${tpl.name} - ${a.line1}`.slice(0, 200), ids: { sellerId, dealId },
      signers, tokens: acceptTokens(a), message: null, expiresDays: tpl.default_expiry_days ?? 14,
      // Created and sent, but the seller's own link is not emailed: they are on the page already.
      send: true, email: false, orderMode: 'sequential', reminders: tpl.reminder_policy ?? null, parties, company,
    });
    const row = out.contract;
    const seller = (out.signers as Any[]).find((s) => s.role === 'seller');
    await db.from('contracts').update({ tags: acceptTags(a), value: a.price }).eq('id', row.id);
    // Seller first, so the company signer gets a link only after the seller signs.
    await db.from('contract_signers').update({ sort: 0 }).eq('id', seller.id);
    await logEvent(db, row, 'site_accept', { external_id: a.externalId, price: a.price, close_date: a.closeDate, address: fullAddress(a) }, { actor_type: 'signer', actor_id: a.email ?? a.phone, signer_id: seller.id, ip, user_agent: req.headers.get('user-agent') });
    await db.from('activity').insert({
      workspace_id: ws, entity_type: 'seller', entity_id: sellerId, kind: 'contract',
      title: `Accepted online: ${money(a.price)}, closing ${longDate(a.closeDate)}`,
      body: `${row.name} is out for the seller's signature (${row.ref_number}). ${company.signer || 'The company signer'} countersigns after.`,
    });
    void db.from('ingest_sources').update({ last_used_at: new Date().toISOString() }).eq('id', src.id);
    return json({ ok: true, status: 'sent', contract_id: row.id, ref: row.ref_number, sign_url: seller.url, missing: out.missing ?? [] });
  } catch (e) {
    return serverError(CORS, `site-contract failed external_id=${(a as SiteAccept).externalId}`, e);
  }
});
