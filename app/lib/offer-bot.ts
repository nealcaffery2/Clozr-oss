// Offer Bot in the browser: the listings, the signing profile, the log, and
// the two things a rep does to a row (preview it, send it).
//
// Listings and the profile are read and written under RLS; the send is the
// offer-bot function. The PDF preview is filled here with the same routine the
// function uses (_shared/offer-pdf), so a preview is the document that goes out.
//
// `offerApi(null)` is the demo shell: sample rows held in memory, nothing sent.

import * as pdfLib from 'pdf-lib';
import { supabase } from '@/lib/supabase';
import { templateFields } from '@/lib/pdf-docs';
import type { DocCompany } from '@/supabase/functions/_shared/doc-vars';
import type { FieldDef } from '@/supabase/functions/_shared/pdf-fields';
import { DAILY_CAP, capFor, fillFields, offerVars, overCap, skipReason, SKIP_LABEL, type ListingFilters, type ListingInput, type OfferListing, type SigningProfile, type TemplateRole } from '@/supabase/functions/_shared/offer-bot';
import { fillOfferPdf } from '@/supabase/functions/_shared/offer-pdf';

export type ListingRow = OfferListing & {
  id: number; list_name: string; status: 'new' | 'sent' | 'failed'; last_sent_at: string | null; source: string;
};
export type ProfileRow = SigningProfile & { font: string };
export type SendRow = {
  id: number; listing_id: number | null; to_email: string; agent_name: string | null; address: string; offer_price: number;
  subject: string | null; status: 'queued' | 'success' | 'failed'; error: string | null; pdf_path: string | null; created_at: string;
};
export type OfferTemplate = { id: number; name: string; kind: string; pdf_path: string | null; signers: TemplateRole[] };
export type OfferStatus = { source: string; cap: number; used: number };
export type SendResult = { ok: true; filed?: boolean } | { ok: false; code: string; message: string };
type Res<T> = { ok: true; data: T } | { ok: false; message: string };

export type OfferData = { listings: ListingRow[]; profile: ProfileRow | null; templates: OfferTemplate[]; sends: SendRow[]; company: DocCompany; status: OfferStatus };

export type OfferApi = {
  demo: boolean;
  load(): Promise<Res<OfferData>>;
  add(rows: ListingInput[], listName: string): Promise<Res<ListingRow[]>>;
  setPrice(id: number, price: number | null): Promise<Res<null>>;
  remove(id: number): Promise<Res<null>>;
  saveProfile(p: ProfileRow): Promise<Res<null>>;
  /** The filled offer as a blob: URL the caller revokes. */
  preview(template: OfferTemplate, listing: ListingRow, profile: ProfileRow | null, company: DocCompany): Promise<Res<string>>;
  send(listingId: number, templateId: number, emailTemplateId: number): Promise<SendResult>;
  /** Listing Search against the connected feed. Results are not stored until they are saved to a list. */
  search(filters: ListingFilters): Promise<Res<ListingInput[]>>;
  /** A street address to a point: the centre of a radius search. */
  locate(address: string): Promise<Res<{ lat: number; lng: number }>>;
  /** Put pasted listings on the map (up to 25 a call). */
  geocode(ids: number[]): Promise<Array<{ id: number; lat: number; lng: number }>>;
  /** Move listings already on file to another list. */
  moveTo(ids: number[], listName: string): Promise<Res<null>>;
  pdfLink(path: string): Promise<string | null>;
};

export const today = () => new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'America/Chicago' }).format(new Date());

async function filledUrl(source: ArrayBuffer | Uint8Array, fields: FieldDef[], template: OfferTemplate, listing: OfferListing, profile: ProfileRow | null, company: DocCompany): Promise<string> {
  const day = today();
  const sign = profile ?? {};
  const pdf = await fillOfferPdf(pdfLib, source, fillFields(fields, template.signers, offerVars(listing, sign, company, day), sign, day));
  return URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }));
}

const failed = (e: { message: string } | null | undefined, what: string): { ok: false; message: string } => ({ ok: false, message: `${what}: ${e?.message ?? 'no answer'}` });

function live(ws: number, userId: string): OfferApi {
  const db = supabase!;
  const fn = async <T,>(body: Record<string, unknown>): Promise<Res<T>> => {
    const { data, error } = await db.functions.invoke('offer-bot', { body: { ...body, workspace_id: ws } });
    if (error) {
      // The function's own message beats the generic "non-2xx" the client gives.
      const ctx = (error as { context?: Response }).context;
      const detail = ctx ? await ctx.clone().json().then((j: unknown) => (j as { error?: string } | null)?.error).catch(() => null) : null;
      return { ok: false, message: detail || error.message || 'Offer Bot did not answer.' };
    }
    return { ok: true, data: data as T };
  };
  return {
    demo: false,
    async load() {
      const [l, p, t, s, w, st] = await Promise.all([
        db.from('offer_listings' as never).select('*').eq('workspace_id', ws).order('created_at', { ascending: false }).limit(1000),
        db.from('offer_signing_profiles' as never).select('*').eq('workspace_id', ws).eq('user_id', userId).maybeSingle(),
        db.from('doc_templates' as never).select('id, name, kind, pdf_path, signers').eq('workspace_id', ws).eq('mode', 'pdf').is('archived_at', null).is('superseded_at', null).order('name'),
        db.from('offer_sends' as never).select('*').eq('workspace_id', ws).order('created_at', { ascending: false }).limit(300),
        db.from('workspaces').select('name, settings').eq('id', ws).maybeSingle(),
        fn<OfferStatus>({ action: 'status' }),
      ]);
      if (l.error) return failed(l.error, 'Listings did not load. If Offer Bot was just added, its migration may not be applied yet');
      if (t.error) return failed(t.error, 'Templates did not load');
      const settings = ((w.data as { settings?: Record<string, unknown> } | null)?.settings ?? {}) as { company?: DocCompany };
      const name = (w.data as { name?: string } | null)?.name ?? '';
      const company = { ...(settings.company ?? {}), name: settings.company?.name || name, legal: settings.company?.legal || settings.company?.name || name };
      const templates = ((t.data ?? []) as unknown as OfferTemplate[]).map((x) => ({ ...x, signers: x.signers ?? [] }));
      // Offer templates first; any other PDF template (a PSA) can still be sent as an offer.
      templates.sort((a, b) => Number(b.kind === 'offer') - Number(a.kind === 'offer') || a.name.localeCompare(b.name));
      return { ok: true, data: {
        listings: (l.data ?? []) as unknown as ListingRow[], profile: (p.data as unknown as ProfileRow | null) ?? null, templates,
        sends: (s.data ?? []) as unknown as SendRow[], company,
        status: st.ok ? st.data : { source: 'manual', cap: capFor(settings), used: 0 },
      } };
    },
    async add(rows, listName) {
      const { data, error } = await db.from('offer_listings' as never).insert(rows.map((r) => ({ ...r, workspace_id: ws, list_name: listName })) as never).select('*');
      return error ? failed(error, 'Those listings were not saved') : { ok: true, data: (data ?? []) as unknown as ListingRow[] };
    },
    async setPrice(id, price) {
      const { error } = await db.from('offer_listings' as never).update({ offer_price: price } as never).eq('id', id);
      return error ? failed(error, 'The price was not saved') : { ok: true, data: null };
    },
    async remove(id) {
      const { error } = await db.from('offer_listings' as never).delete().eq('id', id);
      return error ? failed(error, 'The listing was not removed') : { ok: true, data: null };
    },
    async saveProfile(p) {
      const { error } = await db.from('offer_signing_profiles' as never).upsert({ ...p, workspace_id: ws, user_id: userId, updated_at: new Date().toISOString() } as never, { onConflict: 'workspace_id,user_id' });
      return error ? failed(error, 'The signing profile was not saved') : { ok: true, data: null };
    },
    async preview(template, listing, profile, company) {
      if (!template.pdf_path) return { ok: false, message: 'That template has no PDF.' };
      const [file, fields] = await Promise.all([db.storage.from('doc-sources').download(template.pdf_path), templateFields(template.id)]);
      if (file.error || !file.data) return failed(file.error, 'The template PDF could not be read');
      try { return { ok: true, data: await filledUrl(await file.data.arrayBuffer(), fields, template, listing, profile, company) }; }
      catch (e) { return { ok: false, message: `The PDF could not be filled: ${e instanceof Error ? e.message : 'unreadable file'}` }; }
    },
    async send(listingId, templateId, emailTemplateId) {
      const r = await fn<SendResult & { message?: string }>({ action: 'send', listing_id: listingId, template_id: templateId, email_template_id: emailTemplateId });
      if (!r.ok) return { ok: false, code: 'error', message: r.message };
      return r.data.ok ? { ok: true, filed: r.data.filed } : { ok: false, code: r.data.code ?? 'error', message: r.data.message ?? 'The offer was not sent.' };
    },
    async search(filters) {
      const r = await fn<{ listings: ListingInput[] }>({ action: 'search', filters });
      return r.ok ? { ok: true, data: r.data.listings ?? [] } : r;
    },
    locate: (address) => fn<{ lat: number; lng: number }>({ action: 'locate', address }),
    async geocode(ids) {
      const r = await fn<{ placed: Array<{ id: number; lat: number; lng: number }> }>({ action: 'geocode', ids });
      return r.ok ? r.data.placed ?? [] : [];
    },
    async moveTo(ids, listName) {
      const { error } = await db.from('offer_listings' as never).update({ list_name: listName } as never).in('id', ids);
      return error ? failed(error, 'Those listings were not moved') : { ok: true, data: null };
    },
    async pdfLink(path) {
      const { data } = await db.storage.from('deal-files').createSignedUrl(path, 600, { download: true });
      return data?.signedUrl ?? null;
    },
  };
}

// ------------------------------------------------------------------ demo
const DEMO_COMPANY: DocCompany = { name: 'Acme Homes', legal: 'Acme Homes LLC' };
const DEMO_FIELDS: Array<[string, FieldDef['type'], string | null, number]> = [
  ['Property', 'text', 'listing.address', 0.16], ['List price', 'currency', 'listing.price', 0.22], ['Offer price', 'currency', 'offer.amount', 0.28],
  ['Earnest money', 'currency', 'offer.emd', 0.34], ['Buyer', 'text', 'offer.buyer_entity', 0.40], ['Listing agent', 'text', 'listing.agent_name', 0.46],
  ['Buyer signature', 'signature', null, 0.58], ['Initials', 'initials', null, 0.68], ['Date', 'date_signed', null, 0.76],
];
type DemoFacts = [beds: number, baths: number, sqft: number, lat: number, lng: number, brokerage: string, list?: string];
const demoRow = (id: number, address: string, city: string, zip: string, list: number, dom: number, agent: string | null, email: string | null, offer: number | null, f: DemoFacts): ListingRow => ({
  id, list_name: f[6] ?? 'San Antonio, November', address, city, state: 'TX', zip, list_price: list, days_on_market: dom, agent_name: agent, agent_email: email,
  offer_price: offer, status: 'new', last_sent_at: null, source: 'demo', listing_status: 'active', property_type: 'Single family',
  beds: f[0], baths: f[1], sqft: f[2], lat: f[3], lng: f[4], brokerage: f[5],
});

function demo(): OfferApi {
  let listings: ListingRow[] = [
    demoRow(1, '1418 Oak Hollow Dr', 'San Antonio', '78209', 245000, 41, 'Dana Whitfield', 'dana.whitfield@example.com', 198000, [3, 2, 1420, 29.4889, -98.4561, 'Alamo Heights Realty']),
    demoRow(2, '2210 W Woodlawn Ave', 'San Antonio', '78201', 189900, 67, 'Marcus Oyelaran', 'marcus@example.com', 151000, [3, 1, 1180, 29.4541, -98.5328, 'Woodlawn Group']),
    demoRow(3, '733 Sample Blvd', 'San Antonio', '78212', 312500, 12, 'Priya Raman', 'priya.raman@example.com', null, [4, 2, 1960, 29.4783, -98.4996, 'Olmos Park Properties']),
    demoRow(4, '5406 Birchwood Dr', 'San Antonio', '78238', 174000, 93, 'Luis Carrillo', null, 139500, [3, 2, 1310, 29.4712, -98.6164, 'Carrillo and Sons']),
    demoRow(5, '119 Sample Blvd', 'San Antonio', '78204', 268000, 28, 'Hannah Voss', 'hannah.voss@example.com', null, [2, 2, 1090, 29.4037, -98.4985, 'Southtown Homes', 'Unsorted']),
    demoRow(6, '8822 Larkspur Dr', 'San Antonio', '78249', 329900, 54, 'Omar Haddad', 'omar@example.com', null, [4, 3, 2240, 29.5642, -98.6021, 'Northwest Realty Partners', 'Unsorted']),
  ];
  let profile: ProfileRow | null = null;
  const sends: SendRow[] = [];
  let nextId = 10;
  const ok = <T,>(data: T): Res<T> => ({ ok: true, data });
  const template: OfferTemplate = { id: 1, name: 'Cash offer, one page (sample)', kind: 'offer', pdf_path: null, signers: [{ role: 'buyer', party: 'buyer' }] };
  return {
    demo: true,
    load: async () => ok({ listings, profile, templates: [template], sends, company: DEMO_COMPANY, status: { source: 'manual', cap: DAILY_CAP, used: sends.filter((s) => s.status === 'success').length } }),
    add: async (rows, listName) => {
      const added = rows.map((r) => ({ ...r, id: nextId++, list_name: listName, status: 'new' as const, last_sent_at: null }));
      listings = [...added, ...listings];
      return ok(added);
    },
    setPrice: async (id, price) => { listings = listings.map((l) => (l.id === id ? { ...l, offer_price: price } : l)); return ok(null); },
    remove: async (id) => { listings = listings.filter((l) => l.id !== id); return ok(null); },
    saveProfile: async (p) => { profile = p; return ok(null); },
    async preview(t, listing, p, company) {
      // A one-page stand-in for an uploaded template: labels drawn here, values filled by the real routine.
      const doc = await pdfLib.PDFDocument.create();
      const page = doc.addPage([612, 792]);
      const font = await doc.embedFont(pdfLib.StandardFonts.HelveticaBold);
      page.drawText('Offer to purchase', { x: 61, y: 712, size: 18, font });
      const fields: FieldDef[] = DEMO_FIELDS.map(([label, type, variable_key, y]) => {
        page.drawText(label, { x: 61, y: 792 - (y + 0.028) * 792, size: 10, font, color: pdfLib.rgb(0.32, 0.32, 0.36) });
        return { role: 'buyer', type, variable_key, page: 1, x: 0.34, y, w: 0.5, h: type === 'signature' || type === 'initials' ? 0.07 : 0.04 };
      });
      return ok(await filledUrl(await doc.save(), fields, t, listing, p, company));
    },
    async send(listingId) {
      const l = listings.find((x) => x.id === listingId);
      if (!l) return { ok: false, code: 'error', message: 'That listing is gone.' };
      const skip = skipReason(l);
      if (skip) return { ok: false, code: skip, message: SKIP_LABEL[skip] };
      if (!profile?.signature_png) return { ok: false, code: 'no_profile', message: 'Save your signing profile first.' };
      if (overCap(sends.filter((s) => s.status === 'success').length + 1, DAILY_CAP)) return { ok: false, code: 'cap', message: `Daily cap reached: ${DAILY_CAP} offers in 24 hours.` };
      const now = new Date().toISOString();
      sends.unshift({ id: nextId++, listing_id: l.id, to_email: l.agent_email!, agent_name: l.agent_name ?? null, address: l.address, offer_price: l.offer_price!, subject: `Offer on ${l.address}`, status: 'success', error: null, pdf_path: null, created_at: now });
      listings = listings.map((x) => (x.id === l.id ? { ...x, status: 'sent', last_sent_at: now } : x));
      return { ok: true };
    },
    search: async () => ({ ok: false, message: 'No listing feed is connected.' }),
    locate: async () => ok({ lat: 29.4252, lng: -98.4946 }),
    geocode: async () => [],
    moveTo: async (ids, listName) => { listings = listings.map((l) => (ids.includes(l.id) ? { ...l, list_name: listName } : l)); return ok(null); },
    pdfLink: async () => null,
  };
}

export const offerApi = (workspaceId: number | null, userId: string | null): OfferApi => (workspaceId != null && userId && supabase ? live(workspaceId, userId) : demo());
