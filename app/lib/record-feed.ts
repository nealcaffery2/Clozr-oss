import { useCallback, useEffect, useState } from 'react';
import { dbId, loadRecordFeedRows, type RecordFeedRows } from '@/lib/crm';

/** The same rows read back (a re-read after a save); compared as JSON so a changed field counts. */
function sameRows(a: unknown[], b: unknown[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b);
}

/**
 * The open seller record's own activity and messages (lib/crm loadRecordFeedRows):
 * one read feeds both recordTimeline and recordComms, and a send reads it too so the
 * optimistic row is swapped for the saved one in a single render. Carved out of
 * useClozr (lesson #6-B); the derived views (recordComms, recordTimeline) stay with
 * the caller and read `recordFeedRows`. Nothing here writes the master state.
 */
export function useRecordFeed(opts: {
  recordPid: string | null;
  workspaceId: number | null;
  recordDealKey: string;
  recordPerson: unknown;
  recordDealStages: string;
  feedNonce: number;
}) {
  const { recordPid, workspaceId, recordDealKey, recordPerson, recordDealStages, feedNonce } = opts;
  const [recordFeedRows, setRecordFeedRows] = useState<{ pid: string; rows: RecordFeedRows } | null>(null);
  // The open record's feed, read by one loader so a send can read it too (settle)
  // and hand the rows over in the same render that drops its optimistic row.
  const loadFeed = useCallback((): Promise<{ pid: string; rows: RecordFeedRows } | null> => {
    if (!recordPid || workspaceId == null) return Promise.resolve(null);
    const pid = recordPid;
    return loadRecordFeedRows(workspaceId, dbId(pid), recordDealKey ? recordDealKey.split(',').map(Number) : [])
      .then((rows) => (rows ? { pid, rows } : null), () => null);
  }, [recordPid, workspaceId, recordDealKey]);
  // Rows that read back as what is already shown are left alone: the seller slice
  // refresh after a send and the realtime bump for its row each re-read the feed,
  // and setting the same rows again rebuilt the whole view for nothing.
  const applyFeedRows = useCallback((pid: string, rows: RecordFeedRows) => {
    setRecordFeedRows((cur) => (cur && cur.pid === pid && sameRows(cur.rows.acts, rows.acts) && sameRows(cur.rows.comms, rows.comms) ? cur : { pid, rows }));
  }, []);
  // Not on s.newComms: an optimistic row's arrival and departure were two more
  // reads per send. A send reads the feed itself once the row is saved.
  useEffect(() => {
    if (!recordPid || workspaceId == null) return;
    let alive = true;
    void loadFeed().then((r) => { if (alive && r) applyFeedRows(r.pid, r.rows); });
    return () => { alive = false; };
  }, [recordPid, workspaceId, loadFeed, applyFeedRows, recordPerson, recordDealStages, feedNonce]);

  return { recordFeedRows, setRecordFeedRows, loadFeed, applyFeedRows };
}
