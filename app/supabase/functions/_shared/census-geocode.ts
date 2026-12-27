/**
 * Map points for wholesaler deeds, from the US Census batch geocoder (free,
 * no key, up to 10,000 rows a request). Deeds carry messy addresses: the
 * house number in one column and "W Sample Pl San Antonio" in the city
 * column, so the whole line goes in as the street and the zip pins it.
 * Legal descriptions ("LT 16 BLK 121 ...") are not addresses and are skipped.
 */

export type GeoRow = { id: number; property_address: string | null; city: string | null; state: string | null; zip: string | null };
/** A match also names the city and ZIP (from the Census's own address), which a deed often lacks. */
export type Point = { lat: number; lng: number; city?: string | null; zip?: string | null };

/** "800 W SAMPLE PL, SAN ANTONIO, TX, 78212" -> San Antonio / 78212. */
function matchedPlace(addr: string | undefined): { city: string | null; zip: string | null } {
  const p = (addr ?? '').split(',').map((s) => s.trim());
  if (p.length < 4) return { city: null, zip: null };
  const city = p[p.length - 3]!.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) || null;
  const zip = /^\d{5}$/.test(p[p.length - 1]!) ? p[p.length - 1]! : null;
  return { city, zip };
}

const CENSUS = 'https://geocoding.geo.census.gov/geocoder/locations/addressbatch';

/** "800" + "W Sample Pl San Antonio" -> "800 W Sample Pl San Antonio"; null when it does not start with a house number. */
export function streetLine(r: GeoRow): string | null {
  const line = [r.property_address, r.city].map((s) => (s ?? '').trim()).filter(Boolean).join(' ').replace(/[",\n]+/g, ' ').replace(/\s+/g, ' ');
  return /^\d+[A-Za-z]?\s+\S+/.test(line) ? line : null;
}

/** One CSV line of the Census reply: quoted fields, commas inside quotes. */
function cells(line: string): string[] {
  const out: string[] = [];
  let cur = '', q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (ch === ',' && !q) { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** id -> point for every "Match" row. The coordinate cell is "lon,lat". */
export function parseCensus(csv: string): Map<number, Point> {
  const out = new Map<number, Point>();
  for (const line of csv.split(/\r?\n/)) {
    const c = cells(line);
    if (c[2] !== 'Match' || !c[5]) continue;
    const [lng, lat] = c[5].split(',').map(Number);
    const id = Number(c[0]);
    if (Number.isFinite(id) && Number.isFinite(lat) && Number.isFinite(lng)) out.set(id, { lat, lng, ...matchedPlace(c[4]) });
  }
  return out;
}

/** Geocode the rows that look like street addresses; the rest come back without a point. */
export async function geocodeBatch(rows: GeoRow[]): Promise<Map<number, Point>> {
  const lines = rows.flatMap((r) => {
    const s = streetLine(r);
    return s ? [`${r.id},"${s}",,${(r.state ?? '').trim()},${(r.zip ?? '').trim().slice(0, 5)}`] : [];
  });
  if (!lines.length) return new Map();
  const form = new FormData();
  form.append('addressFile', new Blob([lines.join('\n')], { type: 'text/csv' }), 'deeds.csv');
  form.append('benchmark', 'Public_AR_Current');
  const res = await fetch(CENSUS, { method: 'POST', body: form, signal: AbortSignal.timeout(25_000) });
  if (!res.ok) throw new Error(`Census geocoder ${res.status}`);
  return parseCensus(await res.text());
}
