/**
 * Buyers whose number cannot take texts (landlines). Talkr marks those
 * `not_textable` (Telnyx 40001) and says so on a message.failed webhook and a
 * refused send; talkr-webhook and dispo-campaign-tick call markLandline
 * (mark_landline, buyers and sellers), and genius-discover's find_cells action (hourly cron,
 * migration 471) promotes a textable number the buyer already has, or skip
 * traces them and makes the first mobile it finds the main number. The old
 * number stays on buyer_phones as a landline, so nothing is lost.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';
import type { SkipHit } from './property-data.ts';

// deno-lint-ignore no-explicit-any
type Any = any;

export function e164(raw: string | null | undefined): string | null {
  const d = String(raw ?? '').replace(/\D+/g, '');
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith('1')) return `+${d}`;
  return null;
}

/** buyer_phones.kind from a trace's word ("Wireless", "W", "Landline", "L", "VOIP"). */
export function phoneKind(t: string | null | undefined): 'mobile' | 'landline' | 'voip' | 'unknown' {
  const s = (t ?? '').trim();
  if (/^(w|wireless|mobile|cell)/i.test(s)) return 'mobile';
  if (/^(l|land)/i.test(s)) return 'landline';
  if (/^(v|voip)/i.test(s)) return 'voip';
  return 'unknown';
}

/** Mark this number landline on every buyer and seller in the workspace that has it (migration 471). */
export async function markLandline(admin: SupabaseClient, ws: number, phone: string): Promise<void> {
  const { error } = await admin.rpc('mark_landline', { p_workspace_id: ws, p_phone: phone });
  if (error) console.error('mark_landline', error.message);
}

/** Make `phone` the buyer's main number (the landline stays on buyer_phones). */
async function promote(admin: SupabaseClient, buyerId: number, phone: string) {
  await admin.from('buyers').update({ phone, updated_at: new Date().toISOString() }).eq('id', buyerId);
}

export type LandlineBuyer = {
  id: number; name: string | null; company: string | null; phone_key: string;
  email: string | null; mailing_address: string | null; property_address: string | null;
  /** Their other numbers that can take a text: not a landline, not the main one; clean ones first. */
  textable: { phone: string }[];
  positions: number;
};

/**
 * Buyers whose main number is marked landline. Read in pages; `limit` caps the
 * run so one cron tick never spends a month's credits.
 */
export async function landlineBuyers(admin: SupabaseClient, ws: number, limit: number): Promise<LandlineBuyer[]> {
  const { data: marks } = await admin.from('buyer_phones').select('buyer_id, phone_key')
    .eq('workspace_id', ws).eq('kind', 'landline').not('phone_key', 'is', null).limit(5000);
  const markedKey = new Map<number, Set<string>>();
  for (const m of marks ?? []) markedKey.set(m.buyer_id, (markedKey.get(m.buyer_id) ?? new Set()).add(m.phone_key));
  const ids = [...markedKey.keys()];
  const out: LandlineBuyer[] = [];
  for (let i = 0; i < ids.length && out.length < limit; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [{ data: buyers }, { data: phones }] = await Promise.all([
      admin.from('buyers').select('id, name, company, phone_key, email, mailing_address, property_address').eq('workspace_id', ws).in('id', chunk),
      admin.from('buyer_phones').select('buyer_id, phone, phone_key, kind, is_dnc, position').eq('workspace_id', ws).in('buyer_id', chunk),
    ]);
    for (const b of buyers ?? []) {
      if (!b.phone_key || !markedKey.get(b.id)?.has(b.phone_key)) continue; // main number is not the landline any more
      const mine = (phones ?? []).filter((p: Any) => p.buyer_id === b.id);
      out.push({
        ...b,
        textable: mine.filter((p: Any) => p.kind !== 'landline' && p.phone_key && p.phone_key !== b.phone_key)
          .sort((x: Any, y: Any) => Number(!!x.is_dnc) - Number(!!y.is_dnc)).map((p: Any) => ({ phone: p.phone })),
        positions: mine.reduce((a: number, p: Any) => Math.max(a, p.position ?? 0), 0),
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

/** A textable number they already have becomes the main one. True when it did. */
export async function promoteKnown(admin: SupabaseClient, b: LandlineBuyer): Promise<boolean> {
  if (!b.textable.length) return false;
  await promote(admin, b.id, b.textable[0].phone);
  return true;
}

/**
 * Write a trace onto a landline buyer: every new number on buyer_phones, the
 * first mobile that is not DNC as the main number, a found email when they have none.
 * Returns whether a cell became the main number.
 */
export async function applyCellTrace(admin: SupabaseClient, ws: number, b: LandlineBuyer, hits: SkipHit[]): Promise<boolean> {
  const { data: have } = await admin.from('buyer_phones').select('phone_key').eq('buyer_id', b.id);
  const seen = new Set((have ?? []).map((r: Any) => r.phone_key).filter(Boolean));
  seen.add(b.phone_key);
  const add: Any[] = [];
  let pos = b.positions;
  for (const p of hits.flatMap((h) => h.phones)) {
    const key = e164(p.number);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    add.push({ workspace_id: ws, buyer_id: b.id, phone: key, position: Math.min(20, ++pos), kind: phoneKind(p.type), source: 'skip_trace', is_dnc: !!p.dnc });
    if (add.length >= 6) break;
  }
  if (add.length) await admin.from('buyer_phones').upsert(add, { onConflict: 'buyer_id,phone', ignoreDuplicates: true });
  // Same pick as the Buyers screen's trace (lib/genius.ts traceWrites): a clean mobile first, else any mobile.
  // The DNC flag stays on the buyer_phones row either way.
  const cell = add.find((p) => p.kind === 'mobile' && !p.is_dnc) ?? add.find((p) => p.kind === 'mobile');
  if (cell) await promote(admin, b.id, cell.phone);
  const email = hits.flatMap((h) => h.emails)[0];
  if (email && !b.email) await admin.from('buyers').update({ email }).eq('id', b.id);
  return !!cell;
}
