// The door to the one seller matcher, public.resolve_or_create_seller
// (migration 571). Every seller the app or an edge function makes goes through
// here so a known person or company is found before a new row is written. No
// matching happens in TypeScript: this only shapes the call. Imports nothing;
// copied verbatim to supabase/functions/_shared/seller-resolve.ts
// (tools/seller-resolve.test.ts fails when the two drift).

/** Any Supabase client (typed or not): only rpc is used. */
type AnyClient = { rpc: (...args: never[]) => unknown };
type RpcClient = {
  rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type SellerResolveMode = 'lead' | 'wholesaler' | 'homeowner';

export type SellerResolveInput = {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  /** The company or intake entity, when the person is at one. */
  company?: string | null;
  propertyId?: number | null;
  vendorId?: number | null;
  source?: string | null;
  sourceId?: string | null;
  mode?: SellerResolveMode;
  /** The user said "this is a new person": skip matching and create. */
  forceNew?: boolean;
  /** Only look; never create. */
  lookupOnly?: boolean;
  /** Other seller columns for a new row (lead_stage, created_by, assigned_to, tags, notes, ...). */
  fields?: Record<string, unknown>;
};

export type SellerResolveResult = {
  seller_id: number | null;
  contact_id: number | null;
  vendor_id: number | null;
  /** email | phone | property_name | company_name | vendor, or null when created. */
  matched_by: string | null;
  created: boolean;
  /** A review-queue row when a near company name was made new. */
  queued: number | null;
};

/** The payload resolve_or_create_seller reads. Blank strings are dropped. */
export function sellerResolvePayload(i: SellerResolveInput): Record<string, unknown> {
  const t = (v: string | null | undefined) => (v ?? '').trim() || undefined;
  const fields = Object.fromEntries(Object.entries(i.fields ?? {}).filter(([, v]) => v !== undefined));
  return {
    name: t(i.name), email: t(i.email), phone: t(i.phone), company: t(i.company),
    property_id: i.propertyId ?? undefined, vendor_id: i.vendorId ?? undefined,
    source: t(i.source), source_id: t(i.sourceId), mode: i.mode ?? 'lead',
    force_new: i.forceNew || undefined, lookup_only: i.lookupOnly || undefined,
    fields: Object.keys(fields).length ? fields : undefined,
  };
}

export async function resolveOrCreateSeller(
  sb: AnyClient, workspaceId: number, input: SellerResolveInput,
): Promise<{ data: SellerResolveResult | null; error: { message: string } | null }> {
  const { data, error } = await (sb as unknown as RpcClient).rpc('resolve_or_create_seller', {
    p_workspace_id: workspaceId, p_payload: sellerResolvePayload(input),
  });
  return { data: (data as SellerResolveResult | null) ?? null, error };
}
