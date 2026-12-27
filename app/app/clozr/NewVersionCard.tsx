'use client';

// "CLOZR was updated": a tab on an older build than the site offers a reload,
// so nothing is saved with code that has since been fixed (lib/build-version).
// Checked when the tab comes back into view and every five minutes while it is
// in view. Not automatic: a reload would drop a half-typed form.

import React, { useEffect, useState } from 'react';
import { RefreshCw, X } from '@/lib/icons';
import { BUILD, isStale, servedBuild } from '@/lib/build-version';

const EVERY_MS = 5 * 60_000;

export function NewVersionCard() {
  const [stale, setStale] = useState(false);
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!BUILD || stale) return;
    let live = true;
    const check = () => {
      if (document.visibilityState !== 'visible') return;
      void servedBuild().then((s) => { if (live && isStale(BUILD, s)) setStale(true); });
    };
    const t = setInterval(check, EVERY_MS);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    return () => { live = false; clearInterval(t); document.removeEventListener('visibilitychange', check); window.removeEventListener('focus', check); };
  }, [stale]);
  if (!stale || closed) return null;
  return (
    <div role="status" className="sms-banner" style={{ position: 'relative', pointerEvents: 'auto' }}>
      <button type="button" aria-label="Dismiss" title="Dismiss until the next reload" onClick={() => setClosed(true)}
        style={{ position: 'absolute', top: 2, right: 2, zIndex: 1, width: 32, height: 32, display: 'grid', placeItems: 'center', border: 0, borderRadius: 8, background: 'transparent', color: 'var(--meta, #71717a)', cursor: 'pointer' }}>
        <X aria-hidden size={14} />
      </button>
      <button type="button" onClick={() => window.location.reload()}
        style={{ width: '100%', display: 'grid', gridTemplateColumns: '28px minmax(0, 1fr)', gap: '10px', alignItems: 'start', textAlign: 'left', border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', borderRadius: 'var(--r-card, 12px)', padding: '10px 36px 10px 10px', boxShadow: 'var(--shadow-md)', cursor: 'pointer', color: 'var(--ink, #18181b)', font: 'inherit' }}>
        <span aria-hidden style={{ width: 28, height: 28, borderRadius: 8, display: 'grid', placeItems: 'center', background: 'var(--tx-mint, #0a8560)', color: '#fff' }}>
          <RefreshCw size={15} />
        </span>
        <span style={{ minWidth: 0, display: 'block' }}>
          <span style={{ display: 'block', fontSize: '13.5px', fontWeight: 650, lineHeight: 1.3 }}>CLOZR was updated</span>
          <span style={{ display: 'block', marginTop: '2px', fontSize: '12.5px', fontWeight: 500, lineHeight: 1.4, color: 'var(--ink-3, #3f3f46)' }}>
            Reload to get the latest. Until you do, this tab runs the old version.
          </span>
        </span>
      </button>
    </div>
  );
}
