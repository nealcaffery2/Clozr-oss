import { useEffect, useRef, useState } from 'react';
import { todayCandidates, type TodayAiRank, type TodayRow } from '@/lib/today';
import { rankToday } from '@/lib/today-ai';

/**
 * Clozr AI's order for Today (lib/today-ai): the rules' list shows first, the ranked
 * order swaps in when it lands, once per workspace, rep and day. No key or any failure
 * leaves the rules' order. Carved out of useClozr (#6-F); the caller derives the cache
 * key and name and reads todayAiNow. Nothing here writes the master state.
 */
export function useTodayAi(opts: {
  todayAiCacheKey: string | null;
  workspaceId: number | null;
  todayAiName: string;
  todayRules: { rows: TodayRow[] };
}) {
  const { todayAiCacheKey, workspaceId, todayAiName, todayRules } = opts;
  const [todayAi, setTodayAi] = useState<{ key: string; rank: TodayAiRank } | null>(null);
  // The latest rules read at fire time, so a rules change does not re-rank on its own.
  const todayRulesRef = useRef(todayRules);
  useEffect(() => { todayRulesRef.current = todayRules; }, [todayRules]);
  useEffect(() => {
    if (!todayAiCacheKey || workspaceId == null) return;
    let cancel = false;
    void rankToday(todayAiCacheKey, workspaceId, todayAiName, todayCandidates(todayRulesRef.current.rows)).then((rank) => {
      if (!cancel && rank) setTodayAi({ key: todayAiCacheKey, rank });
    });
    return () => { cancel = true; };
  }, [todayAiCacheKey, workspaceId, todayAiName]);
  const todayAiNow = todayAi && todayAi.key === todayAiCacheKey ? todayAi.rank : null;
  return { todayAiNow, setTodayAi };
}
