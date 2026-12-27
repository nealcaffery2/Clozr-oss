import { useEffect, useState } from 'react';
import { loadPhoneTexts, type PhoneText } from '@/lib/crm';

/**
 * The open thread's number's texts outside Talkr (smrtPhone via Podio): our side of
 * those conversations, read for the active number. Carved out of useClozr (#6-C); the
 * caller derives activeNumber and reads phoneTexts. Nothing here writes the master state.
 */
export function useRecordTexts(opts: { activeNumber: string | null; workspaceId: number | null }) {
  const { activeNumber, workspaceId } = opts;
  const [phoneTexts, setPhoneTexts] = useState<{ num: string; rows: PhoneText[] } | null>(null);
  useEffect(() => {
    if (!activeNumber || workspaceId == null) return;
    let alive = true;
    void loadPhoneTexts(workspaceId, activeNumber).then((rows) => { if (alive && rows) setPhoneTexts({ num: activeNumber, rows }); });
    return () => { alive = false; };
  }, [activeNumber, workspaceId]);
  return { phoneTexts, setPhoneTexts };
}
