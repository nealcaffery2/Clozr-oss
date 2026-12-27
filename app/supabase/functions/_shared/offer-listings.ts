// Where on-market listings come from. One function, so a different licensed
// feed is a change to this file alone.
//
// OFFER_LISTING_SOURCE picks the feed. Unset (the default) there is none:
// listings are pasted or uploaded, and Listing Search filters what the
// workspace has on file. 'realestateapi' reads RealEstateAPI's MLSSearch with
// the key genius-discover already uses; that needs the MLS product approved on
// the account, so it stays off until it is. The request below follows their
// published filter names and has not been run against a live MLS plan.
// Nothing here scrapes an MLS or a portal, and nothing should.

import { fromReapi, reapiBody, type ListingInput, type ListingQuery } from './offer-bot.ts';

export const listingSource = (): string => (Deno.env.get('OFFER_LISTING_SOURCE') ?? '').trim().toLowerCase() || 'manual';

export async function fetchListings(q: ListingQuery): Promise<ListingInput[]> {
  if (listingSource() !== 'realestateapi') throw new Error('No listing feed is connected. Paste listings or upload a CSV.');
  const key = (Deno.env.get('REAL_ESTATE_API_API_KEY') ?? '').trim();
  if (!key) throw new Error('REAL_ESTATE_API_API_KEY is not set on the Supabase project.');
  const body = reapiBody(q);
  if (!body) throw new Error('Search by zip, by city and state, or within a radius of an address.');
  const res = await fetch('https://api.realestateapi.com/v2/MLSSearch', {
    method: 'POST',
    headers: { 'x-api-key': key, Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(res.status === 401 || res.status === 403 ? 'RealEstateAPI refused the key for MLS search. The account may not include MLS data.' : `RealEstateAPI answered ${res.status}.`);
  const out = await res.json() as { data?: unknown[] };
  return (out.data ?? []).map(fromReapi).filter((l): l is ListingInput => l !== null);
}

/** A street address to a point, by the US Census geocoder (free, no key). Null when it has no match. */
export async function geocode(address: string): Promise<{ lat: number; lng: number } | null> {
  const url = `https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?benchmark=Public_AR_Current&format=json&address=${encodeURIComponent(address)}`;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(12_000) });
    if (!res.ok) return null;
    const c = ((await res.json()) as { result?: { addressMatches?: Array<{ coordinates?: { x: number; y: number } }> } })?.result?.addressMatches?.[0]?.coordinates;
    return c && Number.isFinite(c.y) && Number.isFinite(c.x) ? { lat: Number(c.y), lng: Number(c.x) } : null;
  } catch { return null; }
}

/**
 * A property's legal description from the county record (RealEstateAPI
 * PropertyDetail, one lookup). Null when the key is missing or there is no match.
 */
export async function legalDescription(address: string): Promise<string | null> {
  const key = (Deno.env.get('REAL_ESTATE_API_API_KEY') ?? '').trim();
  if (!key || !address.trim()) return null;
  try {
    const res = await fetch('https://api.realestateapi.com/v2/PropertyDetail', {
      method: 'POST',
      headers: { 'x-api-key': key, Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ address }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const d = ((await res.json()) as { data?: { lotInfo?: { legalDescription?: unknown }; legalDescription?: unknown } }).data;
    const legal = String(d?.lotInfo?.legalDescription ?? d?.legalDescription ?? '').trim();
    return legal || null;
  } catch { return null; }
}
