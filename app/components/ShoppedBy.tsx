// "Also shopped by": every other deal on this deal's house (migration 506,
// deal_shop_history), so a wholesaler re-shopping someone else's deal shows
// on the deal team card with who, their ask, when, and where it stands.
'use client';

import React, { useEffect, useState } from 'react';
import { supabase } from '@/lib/supabase';
import { shopLine, type ShopRow } from '@/lib/shopped-by';

export function ShoppedBy({ dealId, sellerId, onOpenSeller }: { dealId: number; sellerId?: number | null; onOpenSeller?: (sellerId: number) => void }) {
  const [rows, setRows] = useState<{ dealId: number; list: ShopRow[] } | null>(null);
  useEffect(() => {
    if (!supabase) return;
    let live = true;
    void supabase.rpc('deal_shop_history' as never, { p_deal_id: dealId } as never).then(({ data, error }) => {
      if (live) setRows({ dealId, list: error ? [] : ((data ?? []) as ShopRow[]) });
    });
    return () => { live = false; };
  }, [dealId]);

  const list = rows?.dealId === dealId ? rows.list : [];
  if (!list.length) return null;
  return (
    <div data-testid="shopped-by" style={{ marginTop: '12px' }}>
      <div style={{ fontSize: '12px', fontWeight: 650, color: 'var(--tx-amber-deep, #92400e)' }}>
        Also shopped by {list.length === 1 ? '1 other' : `${list.length} others`}
      </div>
      {list.map((r) => {
        const l = shopLine(r);
        const open = r.seller_id && onOpenSeller && r.seller_id !== sellerId ? () => onOpenSeller(r.seller_id!) : null;
        return (
          <div key={r.deal_id} style={{ padding: '6px 0', borderBottom: '1px solid var(--divider-2, #f0f0f1)', fontSize: '12.5px' }}>
            {open
              ? <button type="button" onClick={open} title="Open their submission" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', fontWeight: 600, color: 'var(--ink, #18181b)', textDecoration: 'underline', textDecorationColor: 'var(--line, #d4d4d8)', textUnderlineOffset: '2px', fontSize: 'inherit' }}>{l.who}</button>
              : <span style={{ fontWeight: 600 }}>{l.who}</span>}
            <span style={{ color: 'var(--meta, #71717a)' }}> · {l.detail}</span>
            {l.status ? <span style={{ display: 'block', color: 'var(--meta, #71717a)', fontSize: '11.5px' }}>{l.status}</span> : null}
          </div>
        );
      })}
    </div>
  );
}
