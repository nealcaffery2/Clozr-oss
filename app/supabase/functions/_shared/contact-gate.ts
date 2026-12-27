/**
 * The one server-side rule for "may an automated sender text, ring or drop a
 * voicemail on this number for this person" (migration 475,
 * public.contact_phone_blocked): not when the carrier said the line is dead,
 * not when it is marked wrong for this person, and not on do-not-call unless
 * the person asked for this text (`dnc: false`, a signing code).
 *
 * A read that fails lets the send through and logs it: the blacklist and
 * Talkr's own STOP list still apply, and a database hiccup should not stop
 * every text in the workspace.
 */
import type { SupabaseClient } from 'jsr:@supabase/supabase-js@2';

export const BAD_NUMBER = 'number marked wrong, dead or do-not-call';

export async function phoneBlocked(
  admin: SupabaseClient,
  workspaceId: number,
  phone: string | null | undefined,
  who: { seller_id?: number | null; buyer_id?: number | null },
  opts: { dnc?: boolean } = {},
): Promise<boolean> {
  if (!phone || !workspaceId) return false;
  const { data, error } = await admin.rpc('contact_phone_blocked', {
    p_ws: workspaceId, p_phone: phone, p_seller: who.seller_id ?? null, p_buyer: who.buyer_id ?? null, p_dnc: opts.dnc ?? true,
  });
  if (error) {
    console.error('contact_phone_blocked', error.message);
    return false;
  }
  return data === true;
}

/** The first number on the list that is not blocked, or null. */
export async function firstGoodPhone(
  admin: SupabaseClient,
  workspaceId: number,
  phones: Array<string | null | undefined>,
  who: { seller_id?: number | null; buyer_id?: number | null },
  opts: { dnc?: boolean } = {},
): Promise<string | null> {
  for (const p of phones) {
    if (p && !(await phoneBlocked(admin, workspaceId, p, who, opts))) return p;
  }
  return null;
}
