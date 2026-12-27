// Offer Bot: a priced offer to a listing agent, as a filled PDF on a cover
// email from the rep's own Gmail.
//
// Body: { workspace_id, action, ... }
//   send    { listing_id, template_id, email_template_id }
//           One listing. Refused when the row has no price or no agent email,
//           or when the rep is over the daily cap. The PDF is the offer
//           template (doc_templates, mode 'pdf') with the listing's values and
//           the rep's signing profile drawn on it; the email goes through
//           google-sync send_email as the caller, so the mailbox guard, the
//           suppression list and the Inbox record all apply as for any other
//           email the rep sends. Every attempt is a row in offer_sends.
//   search  { filters }
//           Listing Search against the connected feed (_shared/offer-listings.ts).
//           Returns listings without storing them; the rep saves the ones they
//           pick to a list. Off unless OFFER_LISTING_SOURCE is set.
//   locate  { address } -> { lat, lng }, the centre of a radius search.
//   geocode { ids }     fills lat/lng on up to 25 pasted listings for the map.
//   status  → { source, cap, used }
//
// A bulk send is the browser calling `send` for each priced row in turn; the
// cap is counted here, per rep, over the last 24 hours.

import { createClient, type SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import * as pdfLib from 'npm:pdf-lib@1.17.1';
import { corsFor, jsonWith, memberRole, rateLimit, serverError, tooMany } from '../_shared/security.ts';
import { signingDay, type FieldDef } from '../_shared/pdf-fields.ts';
import { capFor, emailFields, fillFields, offerVars, overCap, renderOfferEmail, skipReason, SKIP_LABEL, type OfferListing, type SigningProfile, type TemplateRole } from '../_shared/offer-bot.ts';
import { fillOfferPdf } from '../_shared/offer-pdf.ts';
import { fetchListings, geocode, legalDescription, listingSource } from '../_shared/offer-listings.ts';
import type { DocCompany } from '../_shared/doc-vars.ts';

// deno-lint-ignore no-explicit-any
type Any = any;
const DAY_MS = 24 * 3600 * 1000;
const FIELD_COLS = 'role, type, page, x, y, w, h, default_value, variable_key, font_size, font_family';

/** The rep's queued and sent offers in the last 24 hours. */
async function usedToday(admin: SupabaseClient, ws: number, userId: string): Promise<number> {
  const { count } = await admin.from('offer_sends').select('id', { count: 'exact', head: true })
    .eq('workspace_id', ws).eq('user_id', userId).in('status', ['queued', 'success'])
    .gte('created_at', new Date(Date.now() - DAY_MS).toISOString());
  return count ?? 0;
}

/** What templates print for the company (workspaces.settings.company), as _shared/docs.ts loadCompany reads it. */
async function loadCompany(admin: SupabaseClient, ws: number): Promise<{ company: DocCompany; settings: Record<string, Any> }> {
  const { data } = await admin.from('workspaces').select('name, settings').eq('id', ws).maybeSingle();
  const settings = (data?.settings ?? {}) as Record<string, Any>;
  const c = (settings.company ?? {}) as DocCompany;
  return { company: { ...c, name: c.name || data?.name || '', legal: c.legal || c.name || data?.name || '' }, settings };
}

Deno.serve(async (req) => {
  const CORS = corsFor(req);
  const json = jsonWith(CORS);
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const url = Deno.env.get('SUPABASE_URL')!;
  const auth = req.headers.get('authorization') ?? '';
  const asCaller = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: who } = await asCaller.auth.getUser();
  if (!who?.user) return json({ error: 'sign in first' }, 401);
  const userId = who.user.id;

  let b: Any;
  try { b = await req.json(); } catch { return json({ error: 'body is not valid JSON' }, 400); }
  const ws = Number(b.workspace_id);
  if (!Number.isFinite(ws)) return json({ error: 'workspace_id is required' }, 422);
  if (!await memberRole(asCaller, ws, userId)) return json({ error: 'not a member of that workspace' }, 403);

  const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  const rl = await rateLimit(admin, `offer-bot:${userId}`, 600, 3600);
  if (!rl.allowed) return tooMany(CORS, rl);

  try {
    const { company, settings } = await loadCompany(admin, ws);
    const cap = capFor(settings);

    if (b.action === 'status') return json({ source: listingSource(), cap, used: await usedToday(admin, ws, userId) });

    if (b.action === 'search') {
      try { return json({ ok: true, listings: await fetchListings({ ...(b.filters ?? {}), limit: Number(b.limit) || 50 }) }); }
      catch (err) { return json({ error: String((err as Error).message ?? err) }, 422); }
    }

    if (b.action === 'locate') {
      const at = await geocode(String(b.address ?? '').slice(0, 300));
      return at ? json({ ok: true, ...at }) : json({ error: 'That address was not found. Enter a street address with city and state.' }, 422);
    }

    if (b.action === 'geocode') {
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(Number).filter(Number.isFinite).slice(0, 25);
      const { data: rows } = ids.length ? await admin.from('offer_listings').select('id, address, city, state, zip').eq('workspace_id', ws).in('id', ids).is('lat', null) : { data: [] };
      const placed: Array<{ id: number; lat: number; lng: number }> = [];
      await Promise.all(((rows ?? []) as Any[]).map(async (r) => {
        const at = await geocode([r.address, r.city, [r.state, r.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '));
        if (!at) return;
        await admin.from('offer_listings').update(at).eq('id', r.id);
        placed.push({ id: r.id, ...at });
      }));
      return json({ ok: true, placed });
    }

    if (b.action !== 'send') return json({ error: 'unknown action' }, 400);

    const [{ data: listing }, { data: template }, { data: mail }, { data: profile }, { data: rep }] = await Promise.all([
      admin.from('offer_listings').select('*').eq('id', Number(b.listing_id)).eq('workspace_id', ws).maybeSingle(),
      admin.from('doc_templates').select('id, name, mode, pdf_path, signers').eq('id', Number(b.template_id)).eq('workspace_id', ws).maybeSingle(),
      // As the caller: a rep sends their own templates and the shared ones, as everywhere else.
      asCaller.from('message_templates').select('id, subject, body_html, body_text').eq('id', Number(b.email_template_id)).eq('workspace_id', ws).eq('channel', 'email').is('archived_at', null).maybeSingle(),
      admin.from('offer_signing_profiles').select('*').eq('workspace_id', ws).eq('user_id', userId).maybeSingle(),
      admin.from('profiles').select('full_name, email, phone').eq('id', userId).maybeSingle(),
    ]);
    if (!listing) return json({ error: 'that listing is not on this workspace' }, 404);
    if (!template || template.mode !== 'pdf' || !template.pdf_path) return json({ error: 'pick a PDF offer template' }, 422);
    if (!mail) return json({ error: 'pick an email template' }, 422);
    const skip = skipReason(listing as OfferListing);
    if (skip) return json({ ok: false, code: skip, message: SKIP_LABEL[skip] });
    const sign = (profile ?? {}) as SigningProfile;
    if (!sign.signature_png) return json({ ok: false, code: 'no_profile', message: 'Save your signing profile first.' });

    const me = { name: rep?.full_name ?? null, email: rep?.email ?? who.user.email ?? null, phone: rep?.phone ?? null };
    const rendered = renderOfferEmail(mail, emailFields(listing as OfferListing, sign, me, company));
    if (!rendered.subject) return json({ ok: false, code: 'no_subject', message: 'That email template has no subject.' });

    // The log row goes in first and is what the cap counts, so two sends racing each other cannot both slip under it.
    const { data: log, error: logErr } = await admin.from('offer_sends').insert({
      workspace_id: ws, listing_id: listing.id, user_id: userId, to_email: String(listing.agent_email).trim(), agent_name: listing.agent_name,
      address: listing.address, offer_price: listing.offer_price, subject: rendered.subject, template_id: template.id, email_template_id: mail.id,
    }).select('id').single();
    if (logErr || !log) throw logErr ?? new Error('could not start the send');
    const fail = async (code: string, message: string) => {
      await admin.from('offer_sends').update({ status: 'failed', error: message.slice(0, 500) }).eq('id', log.id);
      if (code !== 'cap') await admin.from('offer_listings').update({ status: 'failed' }).eq('id', listing.id);
      return json({ ok: false, code, message, send_id: log.id });
    };
    if (overCap(await usedToday(admin, ws, userId), cap)) return fail('cap', `Daily cap reached: ${cap} offers in 24 hours.`);

    try {
      const today = signingDay();
      // A pasted listing rarely carries its legal description; the county record does. Kept on the row so it is looked up once.
      if (!String(listing.legal_description ?? '').trim()) {
        const legal = await legalDescription([listing.address, listing.city, [listing.state, listing.zip].filter(Boolean).join(' ')].filter(Boolean).join(', '));
        if (legal) { listing.legal_description = legal; await admin.from('offer_listings').update({ legal_description: legal }).eq('id', listing.id); }
      }
      const { data: fieldRows } = await admin.from('doc_template_fields').select(FIELD_COLS).eq('template_id', template.id).order('page').order('sort');
      const { data: source, error: dlErr } = await admin.storage.from('doc-sources').download(template.pdf_path);
      if (dlErr || !source) return fail('template', 'The template PDF could not be read.');
      const filled = fillFields((fieldRows ?? []) as FieldDef[], (template.signers ?? []) as TemplateRole[], offerVars(listing as OfferListing, sign, company, today), sign, today);
      const pdf = await fillOfferPdf(pdfLib, await source.arrayBuffer(), filled);

      // deal-files is where send_email reads attachments from; the path keeps every attempt.
      const path = `ws/${ws}/offers/${listing.id}/${log.id}.pdf`;
      const { error: upErr } = await admin.storage.from('deal-files').upload(path, pdf, { contentType: 'application/pdf', upsert: true });
      if (upErr) return fail('upload', 'The offer PDF could not be saved.');
      await admin.from('offer_sends').update({ pdf_path: path }).eq('id', log.id);

      // An agent already on the Agents list gets the email filed on their record, which is what brings a reply into the Inbox.
      const { data: agent } = await admin.from('buyers').select('id').eq('workspace_id', ws).ilike('email', String(listing.agent_email).trim()).limit(1).maybeSingle();
      const filename = `Offer - ${String(listing.address).replace(/[^\w .,#-]+/g, ' ').trim().slice(0, 80)}.pdf`;
      const res = await fetch(`${url}/functions/v1/google-sync`, {
        method: 'POST',
        headers: { Authorization: auth, apikey: Deno.env.get('SUPABASE_ANON_KEY')!, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'send_email', workspace_id: ws, kind: 'one_to_one', track: false,
          to: String(listing.agent_email).trim(), subject: rendered.subject, body_html: rendered.html ?? undefined, body_text: rendered.text || undefined,
          attachments: [{ storage_path: path, filename, content_type: 'application/pdf' }], buyer_id: agent?.id ?? undefined,
        }),
      });
      const sent = await res.json().catch(() => null) as Any;
      if (!res.ok || !sent?.ok) return fail(sent?.code ?? 'gmail', String(sent?.message ?? sent?.error ?? 'Gmail did not send it.'));

      const now = new Date().toISOString();
      await admin.from('offer_sends').update({ status: 'success', message_id: sent.message_id ?? null }).eq('id', log.id);
      await admin.from('offer_listings').update({ status: 'sent', last_sent_at: now }).eq('id', listing.id);
      return json({ ok: true, send_id: log.id, filed: !!agent });
    } catch (err) {
      console.error('offer-bot send', err);
      return fail('error', 'The offer could not be built or sent.');
    }
  } catch (err) {
    return serverError(CORS, 'offer-bot', err);
  }
});
