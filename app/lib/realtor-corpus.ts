import { useEffect, useRef, useState } from 'react';
import type { Buyer } from '@/lib/clozr-types';
import { loadRealtorCorpus, loadRealtorMarkets } from '@/lib/crm';
import { picksOf } from '@/lib/multi-filter';
import { STATE_NAMES } from '@/lib/market-geo';

export const REALTOR_PAGE = 50;

// One tag whose list is mostly the free-agent corpus, so it pages on the server.
const REALTOR_AVATAR_TAG = 'avatar-realtor';

/**
 * The free-agent realtor corpus the shell never loads: its server-paged list
 * (Realtors, or Compr's realtor tag), the workspace count and the markets for
 * the Realtors filters. Carved out of useClozr (lesson #6); the paging reads
 * the live buyer list, filters and search, so it takes them as inputs and the
 * caller keeps the same local names. Nothing here writes the master state.
 */
export function useRealtorCorpus(opts: {
  live: unknown;
  workspaceId: number | null;
  screen: string;
  buyerList: string;
  buyerQ: string;
  buyerProfile: string;
  buyerState: string;
  buyerCity: string;
  buyerTag?: string;
}) {
  const { live, workspaceId, screen, buyerList, buyerQ, buyerProfile, buyerState, buyerCity, buyerTag } = opts;
  const liveOn = !!live;

  const [pin, setPin] = useState<Buyer | null>(null);
  const [offset, setOffset] = useState(0);
  const [corpusTotal, setCorpusTotal] = useState(0);
  const [page, setPage] = useState<{ rows: Buyer[]; total: number; loading: boolean }>({ rows: [], total: 0, loading: false });
  const [markets, setMarkets] = useState<{ city: string; state: string; count: number }[]>([]);

  // The realtor count is shown only on the People and Buyers rails (Agents,
  // Realtors), so it is read the first time one of them opens, once per
  // workspace, as the markets below are. A failed read is asked again on the next visit.
  const onBuyersScreen = screen === 'buyers';
  const corpusShown = onBuyersScreen || screen === 'people';
  const corpusFor = useRef<number | null>(null);
  useEffect(() => {
    if (!liveOn || workspaceId == null || !corpusShown || corpusFor.current === workspaceId) return;
    const ws = workspaceId;
    corpusFor.current = ws;
    void loadRealtorCorpus(ws, { q: '', limit: 0, offset: 0 }).then((res) => {
      if (corpusFor.current !== ws) return;
      if (res.ok) setCorpusTotal(res.total);
      else corpusFor.current = null;
    });
  }, [liveOn, workspaceId, corpusShown]);

  // The markets walk the whole realtor corpus and only Buyers reads them (the
  // Realtors city and state filters, the map), so they load the first time
  // Buyers opens rather than on every app load. An empty answer (the RPC
  // failed or timed out) is asked again on the next visit.
  const marketsFor = useRef<number | null>(null);
  useEffect(() => {
    if (!liveOn || workspaceId == null || !onBuyersScreen || marketsFor.current === workspaceId) return;
    const ws = workspaceId;
    marketsFor.current = ws;
    void loadRealtorMarkets(ws).then((m) => {
      if (marketsFor.current !== ws) return;
      setMarkets(m);
      if (!m.length) marketsFor.current = null;
    });
  }, [liveOn, workspaceId, onBuyersScreen]);

  // Compr workspace with the realtor tag picked: that list pages on the server
  // like Realtors does (search, state, city); other filters do not apply there.
  const realtorTag = buyerProfile === 'compr' && picksOf(buyerTag).includes(REALTOR_AVATAR_TAG) ? REALTOR_AVATAR_TAG : '';
  // Switching into or out of the tag-paged list starts at page 0.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setOffset(0); }, [realtorTag]);
  useEffect(() => {
    if (!live || workspaceId == null || !((buyerList === 'realtors' && buyerProfile === 'default') || realtorTag)) {
      let cancel = false;
      queueMicrotask(() => {
        if (cancel) return;
        setPage((cur) => (cur.rows.length || cur.loading ? { ...cur, rows: [], loading: false } : cur));
      });
      return () => { cancel = true; };
    }
    let cancel = false;
    const q = buyerQ.trim();
    // The Buyers city and state filters apply to the realtor page on the server.
    // The corpus is searched one state and city at a time: the first pick stands in for several.
    const stateName = picksOf(buyerState)[0] ?? '';
    const geoState = stateName ? Object.keys(STATE_NAMES).find((c) => STATE_NAMES[c] === stateName) ?? '' : '';
    const geoCity = picksOf(buyerCity)[0] ?? '';
    const handle = window.setTimeout(() => {
      setPage((cur) => ({ ...cur, loading: true }));
      void loadRealtorCorpus(workspaceId, { q, offset, limit: REALTOR_PAGE, state: geoState, city: geoCity, tag: realtorTag }).then((res) => {
        if (cancel) return;
        if (!res.ok) {
          setPage((cur) => ({ ...cur, loading: false }));
          return;
        }
        setPage({ rows: res.rows, total: res.total, loading: false });
        if (!q && !geoState && !geoCity && !realtorTag) setCorpusTotal(res.total);
      });
    }, q ? 280 : 0);
    return () => { cancel = true; window.clearTimeout(handle); };
  }, [live, workspaceId, buyerList, buyerProfile, realtorTag, buyerQ, offset, buyerState, buyerCity]);

  return { pin, setPin, offset, setOffset, corpusTotal, setCorpusTotal, page, setPage, markets, setMarkets, realtorTag };
}
