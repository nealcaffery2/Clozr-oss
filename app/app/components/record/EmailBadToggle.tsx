'use client';

// One email's bad mark on the record (migration 475): marked bad, it is
// suppressed as invalid and every sender skips it; marked good, it goes back
// to unverified. Seller and buyer records both draw it beside the address.

import React, { useState } from 'react';
import { setEmailBad } from '@/lib/seller-phones';

const badEmail = (status: string | null | undefined) => ['invalid', 'disposable'].includes((status ?? '').trim().toLowerCase());

export function EmailBadToggle({ kind, personId, email, status, canWrite, onToast, onChanged }: {
  kind: 'seller' | 'buyer'; personId: number; email: string; status: string | null | undefined; canWrite: boolean;
  onToast?: (m: string) => void; onChanged?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const bad = badEmail(status);
  const flip = async () => {
    setBusy(true);
    const r = await setEmailBad(kind, personId, email, !bad);
    setBusy(false);
    if (!r.ok) return onToast?.(r.message || 'That email was not updated.');
    onToast?.(bad ? `${email} marked good` : `${email} marked bad. No more emails go to it`);
    onChanged?.();
  };
  if (!bad && !canWrite) return null;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', marginTop: '2px', fontSize: '12px', fontWeight: 400 }}>
      {bad ? (
        <span title="Bounced or marked bad: no plan, campaign or agent emails it"
          style={{ fontSize: '11px', fontWeight: 700, color: '#b45309', background: 'var(--tint-amber, #fffbeb)', borderRadius: '5px', padding: '1px 5px', letterSpacing: '0.02em' }}>Bad</span>
      ) : null}
      {canWrite ? (
        <button type="button" onClick={() => void flip()} disabled={busy}
          aria-label={bad ? `Mark ${email} good` : `Mark ${email} as a bad email`}
          style={{ border: 0, background: 'none', color: bad ? 'var(--tx-mint, #0a8560)' : 'var(--meta, #71717a)', cursor: 'pointer', fontSize: '11.5px', padding: 0, minHeight: '24px' }}>
          {busy ? 'Saving…' : bad ? 'Not bad' : 'Bad email'}
        </button>
      ) : null}
    </span>
  );
}
