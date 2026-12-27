import { useEffect, useState } from 'react';
import { dbId, loadBuyerTimeline } from '@/lib/crm';
import { loadStageHistory, type StageEvent } from '@/lib/stage-history';
import type { TimelineEntry } from '@/lib/clozr-types';

/** The same rows read back (a re-read after a save); compared as JSON so a changed field counts. */
function sameRows(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The open record's stage history (loadStageHistory): a seller's reloads when the record
 * changes, a buyer's with the workspace. Carved out of useClozr (#6-E); the caller derives
 * stageKey/stageRecord and reads recordStages. Nothing here writes the master state.
 */
export function useRecordStages(opts: {
  stageKey: string | null;
  stageRecord: unknown;
  workspaceId: number | null;
  recordDealStages: string;
}) {
  const { stageKey, stageRecord, workspaceId, recordDealStages } = opts;
  const [recordStages, setRecordStages] = useState<{ key: string; rows: StageEvent[] } | null>(null);
  useEffect(() => {
    if (!stageKey || workspaceId == null) return;
    let alive = true;
    const [kind, id] = stageKey.split(':');
    void loadStageHistory(workspaceId, kind === 's' ? 'seller' : 'buyer', dbId(id))
      .then((rows) => { if (alive && rows) setRecordStages((cur) => (cur && cur.key === stageKey && sameRows(cur.rows, rows) ? cur : { key: stageKey, rows })); });
    return () => { alive = false; };
    // stageRecord/recordDealStages are deps: a record swap or a stage change re-reads.
  }, [stageKey, workspaceId, stageRecord, recordDealStages]);
  return { recordStages, setRecordStages };
}

/**
 * The open buyer record's own timeline (loadBuyerTimeline): read on its own so a buyer's
 * history and counts come from its slice, with anything newer from the workspace load on
 * top. Carved out of useClozr (#6-E); the caller reads buyerRecordTimeline.
 */
export function useBuyerRecordTimeline(opts: {
  recordBid: string | null;
  workspaceId: number | null;
  data: unknown;
  repName: (id: string | null | undefined) => string;
  feedNonce: number;
}) {
  const { recordBid, workspaceId, data, repName, feedNonce } = opts;
  const [buyerRecordTimeline, setBuyerRecordTimeline] = useState<{ bid: string; rows: TimelineEntry[] } | null>(null);
  useEffect(() => {
    if (!recordBid || workspaceId == null) return;
    let alive = true;
    void loadBuyerTimeline(workspaceId, dbId(recordBid), (id) => repName(id))
      .then((rows) => { if (alive && rows) setBuyerRecordTimeline({ bid: recordBid, rows }); });
    return () => { alive = false; };
    // data/feedNonce are deps: the workspace read or a realtime bump re-reads.
  }, [recordBid, workspaceId, data, repName, feedNonce]);
  return { buyerRecordTimeline, setBuyerRecordTimeline };
}
