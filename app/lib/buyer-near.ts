// Buyers › Near: buyers whose markets sit within N miles of a property.
//
// A buyer's markets are cities, counties and ZIPs (lib/market-geo), placed at
// their centre (lib/geo-centroids). A buyer passes when any market is inside
// the radius. A market that is a whole state has no useful distance, so a
// statewide-only buyer does not pass. Pure, so it is tested (tools/buyer-near.test.ts).

import { type CentroidIndex, type LatLng, locate } from './geo-centroids';
import { type Place, resolveMarket } from './market-geo';

export type NearDeal = { id: string; label: string; lat: number | null; lng: number | null; zip: string | null; stage?: string };

/** The Near choice that means every deal dispo is working: under contract through escrow. */
export const PIPELINE_NEAR = 'Our deals under contract';
const PIPELINE_STAGES = ['Under Contract Seller', 'Ready To Market', 'Buyer Under Contract', 'In Escrow'];
export type NearCenter = LatLng & { label: string };

/** Great-circle miles. */
export function milesBetween(a: LatLng, b: LatLng): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
}

/** Where to measure from: a deal picked by its label (its own point, else its ZIP), else a typed ZIP, "City, ST" or county. */
export function nearCenter(text: string, deals: readonly NearDeal[], idx: CentroidIndex): NearCenter | null {
  const t = text.trim();
  if (!t) return null;
  const deal = deals.find((d) => d.label === t);
  if (deal) {
    if (deal.lat != null && deal.lng != null) return { lat: deal.lat, lng: deal.lng, label: deal.label };
    const z = deal.zip ? idx.zips?.get(deal.zip.slice(0, 5)) : null;
    return z ? { ...z, label: deal.label } : null;
  }
  const hit = locate(resolveMarket(t, { city: new Map() }), idx);
  return hit && hit.precision !== 'state' ? { lat: hit.lat, lng: hit.lng, label: hit.label } : null;
}

/** Every centre a Near choice stands for: all our pipeline deals, or the one place typed or picked. */
export function nearCenters(text: string, deals: readonly NearDeal[], idx: CentroidIndex): NearCenter[] {
  if (text.trim() === PIPELINE_NEAR) {
    return deals.filter((d) => PIPELINE_STAGES.includes(d.stage ?? '')).map((d) => nearCenter(d.label, deals, idx)).filter((c): c is NearCenter => !!c);
  }
  const one = nearCenter(text, deals, idx);
  return one ? [one] : [];
}

/** Nearest market to any centre in miles, or null when none can be placed (or only whole states). */
export function nearestMiles(places: readonly Place[], centers: LatLng | readonly LatLng[], idx: CentroidIndex): number | null {
  const cs = Array.isArray(centers) ? centers : [centers as LatLng];
  let best: number | null = null;
  for (const pl of places) {
    const hit = locate(pl, idx);
    if (!hit || hit.precision === 'state') continue;
    for (const c of cs) {
      const d = milesBetween(c, hit);
      if (best === null || d < best) best = d;
    }
  }
  return best;
}
