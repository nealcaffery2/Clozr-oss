export const PORTAL_LISTING_HOSTS = {
  'orchardoffers.com': 'Orchard',
  'placeinstitutional.com': 'Place',
  'buy.offerpad.com': 'Offerpad',
  'exp-realty.blankethomes.com': 'Express',
  'marketplace.diamondacquisitions.biz': 'Diamond',
  'v2.easystreetoffers.com': 'Easy Street',
} as const;

export type PortalListing = { name: string; url: string };
type DealLink = { kind: string; url: string | null };

function webUrl(raw?: string | null): URL | null {
  if (!raw?.trim()) return null;
  try {
    const url = new URL(raw.trim());
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

export function portalListing(raw?: string | null): PortalListing | null {
  const url = webUrl(raw);
  if (!url) return null;
  const host = url.hostname.replace(/^www\./, '');
  const name = Object.hasOwn(PORTAL_LISTING_HOSTS, host) ? PORTAL_LISTING_HOSTS[host as keyof typeof PORTAL_LISTING_HOSTS] : null;
  if (!name || (host === 'v2.easystreetoffers.com' && !/^\/home\/buyer\/prop\/[\w-]+\/?$/.test(url.pathname))) return null;
  return { name, url: url.href };
}

// Mirrors the existing portal_link_from_source_id database function.
function fromSourceId(sourceId?: string | null): PortalListing | null {
  const match = /^(orchard|place|offerpad):([^:]+)$/i.exec(sourceId ?? '');
  if (!match) return null;
  const paths = {
    orchard: 'https://orchardoffers.com/properties/',
    place: 'https://www.placeinstitutional.com/acquisition/property/',
    offerpad: 'https://buy.offerpad.com/investor-opportunities/',
  } as const;
  const id = match[2].trim().toLowerCase();
  const compact = /^[\da-f]{32}$/.test(id);
  if (!compact && !/^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/.test(id)) return null;
  const uuid = compact ? id.replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5') : id;
  return portalListing(paths[match[1].toLowerCase() as keyof typeof paths] + uuid);
}

export function resolvePortalListing({
  photosUrl, files = [], sourceId, vendor,
}: {
  photosUrl?: string | null;
  files?: readonly DealLink[];
  sourceId?: string | null;
  vendor?: PortalListing | null;
}): PortalListing | null {
  const primary = portalListing(photosUrl);
  if (primary) return primary;
  for (const file of files) {
    if (file.kind !== 'link') continue;
    const link = portalListing(file.url);
    if (link) return link;
  }
  const derived = fromSourceId(sourceId);
  if (derived) return derived;
  const fallback = webUrl(vendor?.url);
  if (!vendor || !fallback) return null;
  if (/(^|\.)(asteroom(?:mls)?\.com|matterport\.com|kuula\.co)$/i.test(fallback.hostname)) return null;
  if (Object.hasOwn(PORTAL_LISTING_HOSTS, fallback.hostname.replace(/^www\./, ''))) return portalListing(fallback.href);
  return { name: vendor.name, url: fallback.href };
}
