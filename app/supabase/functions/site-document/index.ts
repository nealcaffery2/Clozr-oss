/**
 * POST /site-document  (verify_jwt OFF; the credential is an ingest key)
 *
 * A wholesaler's signed purchase contract from your website's
 * /investor-offer, filed on the submission deal that the same website lead
 * created (ingest wholesaler.create). The deal is tied to the vendor through
 * deal_parties, so the contract shows on the deal and on the vendor record.
 *
 *   { ref: 'yoursite:instant-offer-<token>', filename, content_type,
 *     data: <base64>, note? }
 *   -> { ok, deal_id, file_id }  |  409 { code: 'deal_not_found' } (retry later)
 *
 * The site holds the bytes only in flight; Clozr keeps them in the private
 * deal-files bucket. A repeat for the same ref and file is a no-op.
 */
import 'jsr:@supabase/functions-js/edge-runtime.d.ts';
import { createClient } from 'jsr:@supabase/supabase-js@2';
import { ALLOW_HEADERS, clientIp, rateLimit, serverError, tooMany } from '../_shared/security.ts';
import { mayCreate } from '../_shared/site-contract.ts';

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': ALLOW_HEADERS, 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, 'Content-Type': 'application/json' } });
const TYPES: Record<string, string> = { 'application/pdf': 'pdf', 'image/jpeg': 'jpg', 'image/png': 'png' };
const MAX_BYTES = 15 * 1024 * 1024;

async function sha256(s: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', typeof s === 'string' ? new TextEncoder().encode(s) : s);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  const auth = req.headers.get('authorization') ?? '';
  const key = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
  if (!key) return json({ error: 'missing bearer token' }, 401);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const { data: src } = await db.from('ingest_sources').select('id, workspace_id, name, active, settings').eq('key_hash', await sha256(key)).maybeSingle();
  if (!src) {
    const rl = await rateLimit(db, `site-document:badkey:${clientIp(req)}`, 30, 600);
    if (!rl.allowed) return tooMany(CORS, rl);
    return json({ error: 'unknown key' }, 401);
  }
  if (!src.active) return json({ error: 'key is disabled' }, 403);
  // Same gate as site-contract: only the website's key files paper on deals.
  if (!mayCreate(src)) return json({ error: 'this key cannot file documents' }, 403);
  const perKey = await rateLimit(db, `site-document:key:${src.id}`, 120, 3600);
  if (!perKey.allowed) return tooMany(CORS, perKey);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'body is not valid JSON' }, 400); }
  const ref = String(body.ref ?? '').trim();
  const type = String(body.content_type ?? '').toLowerCase();
  if (!/^[\w:.-]{8,120}$/.test(ref)) return json({ error: 'ref is required' }, 422);
  if (!TYPES[type]) return json({ error: 'content_type must be pdf, jpeg or png' }, 422);
  let bytes: Uint8Array<ArrayBuffer>;
  try { bytes = Uint8Array.from(atob(String(body.data ?? '').replace(/^data:[^,]+,/, '')), (c) => c.charCodeAt(0)); } catch { return json({ error: 'data is not base64' }, 422); }
  if (!bytes.byteLength || bytes.byteLength > MAX_BYTES) return json({ error: 'file is empty or too large' }, 413);

  const ws = src.workspace_id as number;
  try {
    // The website lead's deal: ingest keys it on "<ref>:<stage>", so match the prefix.
    const { data: deals } = await db.from('deals').select('id').eq('workspace_id', ws).eq('source', src.name)
      .like('source_id', `${ref.replace(/[%_\\]/g, '\\$&')}:%`).order('id').limit(1);
    const dealId = deals?.[0]?.id as number | undefined;
    if (!dealId) return json({ ok: false, code: 'deal_not_found' }, 409);

    const hash = (await sha256(bytes)).slice(0, 16);
    const sourceId = `${ref}:contract:${hash}`;
    const { data: had } = await db.from('deal_files').select('id').eq('deal_id', dealId).eq('source_id', sourceId).maybeSingle();
    if (had) return json({ ok: true, deal_id: dealId, file_id: had.id });

    const note = String(body.note ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
    const name = `Purchase contract${note ? ` (${note})` : ''}.${TYPES[type]}`;
    const path = `ws/${ws}/deals/${dealId}/contract-${hash}.${TYPES[type]}`;
    const up = await db.storage.from('deal-files').upload(path, bytes, { contentType: type, upsert: true });
    if (up.error) return serverError(CORS, `site-document upload ref=${ref}`, up.error);
    const { data: row, error } = await db.from('deal_files').insert({
      workspace_id: ws, deal_id: dealId, kind: 'file', name: name.slice(0, 180), storage_path: path, content_type: type,
      byte_size: bytes.byteLength, source: src.name, source_id: sourceId, category: 'purchase_agreement', visible_to_buyers: false,
    }).select('id').single();
    if (error && error.code !== '23505') return serverError(CORS, `site-document deal_files ref=${ref}`, error);
    return json({ ok: true, deal_id: dealId, file_id: row?.id ?? null });
  } catch (e) {
    return serverError(CORS, `site-document ref=${ref}`, e);
  }
});
