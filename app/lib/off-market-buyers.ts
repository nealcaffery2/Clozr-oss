import { useEffect, useRef, useState } from 'react';
import { loadBuyerSlices } from '@/lib/crm';
import type { Buyer } from '@/lib/clozr-types';
import type { AlternateOwner } from '@/lib/contact-alternates';

const NO_OFF_LIST: ReadonlyMap<string, Buyer> = new Map();

/**
 * Realtors off the loaded list (the free-agent corpus is left out of the workspace
 * load, lib/crm) who own a number the Inbox looked up: each is read on its own, so
 * its thread shows a name and opens its record without joining the Buyers list.
 * Carved out of useClozr (#6-D); the caller reads the returned map. No master-state write.
 */
export function useOffMarketBuyers(opts: {
  workspaceId: number | null;
  liveBuyers: Buyer[] | undefined;
  alternatesFound: ReadonlyMap<string, AlternateOwner | null>;
}): ReadonlyMap<string, Buyer> {
  const { workspaceId, liveBuyers, alternatesFound } = opts;
  const [offList, setOffList] = useState<{ ws: number | null; map: ReadonlyMap<string, Buyer> }>({ ws: null, map: new Map() });
  const offAsked = useRef(new Set<string>());
  useEffect(() => {
    const ws = workspaceId;
    if (!ws || !liveBuyers) return;
    const listed = new Set(liveBuyers.map((b) => b.id));
    const ids = [...new Set([...alternatesFound.values()].flatMap((a) => (a?.kind === 'buyer' && !listed.has('b' + a.id) && !offAsked.current.has(ws + ':' + a.id) ? [a.id] : [])))];
    if (!ids.length) return;
    for (const id of ids) offAsked.current.add(ws + ':' + id);
    void loadBuyerSlices(ws, ids).then((slices) => {
      // Not read: asked again the next time a lookup lands.
      if (!slices) { for (const id of ids) offAsked.current.delete(ws + ':' + id); return; }
      const got = slices.flatMap((x) => (x.buyer ? [x.buyer] : []));
      if (got.length) setOffList((cur) => ({ ws, map: new Map([...(cur.ws === ws ? cur.map : []), ...got.map((b) => [b.id, b] as const)]) }));
    });
  }, [alternatesFound, liveBuyers, workspaceId]);
  return offList.ws === workspaceId ? offList.map : NO_OFF_LIST;
}
