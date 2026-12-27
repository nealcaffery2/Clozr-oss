'use client';

import { useEffect, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { listDealLinks, type DealFile } from '@/lib/deal-files';
import { ExternalLink } from '@/lib/icons';
import { portalListing, resolvePortalListing } from '@/lib/portal-listing';

export function PortalListingAction({ portal, filesOpen, onAddLink }: {
  portal: ClozrView['recordPortal'];
  filesOpen: boolean;
  onAddLink: () => void;
}) {
  const direct = portalListing(portal?.photosUrl);
  const lookupId = direct ? null : portal?.dealId ?? null;
  const [loaded, setLoaded] = useState<{ id: number; rows: Pick<DealFile, 'kind' | 'url'>[] } | null>(null);

  useEffect(() => {
    if (lookupId == null || filesOpen) return;
    const controller = new AbortController();
    const finish = (rows: Pick<DealFile, 'kind' | 'url'>[]) => {
      if (!controller.signal.aborted) setLoaded({ id: lookupId, rows });
    };
    void listDealLinks(lookupId, controller.signal).then(finish, () => finish([]));
    return () => controller.abort();
  }, [lookupId, filesOpen]);

  if (!portal || (lookupId != null && loaded?.id !== lookupId)) return null;
  const listing = direct ?? resolvePortalListing({
    files: loaded?.id === lookupId ? loaded?.rows : undefined,
    sourceId: portal.sourceId,
    vendor: portal.vendor,
  });
  if (listing) return (
    <a className="rec3-portal rec-press" href={listing.url} target="_blank" rel="noopener noreferrer"
      data-testid="record-portal" title="Open listing in a new tab">
      Open {listing.name} listing <ExternalLink size={13} aria-hidden />
    </a>
  );
  const add = portal.canAddDealLink ? onAddLink : portal.addVendorLink;
  return add ? <button type="button" className="rec3-link rec-press" onClick={add}>Add link</button> : null;
}
