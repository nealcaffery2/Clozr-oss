'use client';

/**
 * Silent mode on and off (lib/silent-mode): at the top of the bell panel and
 * in Settings > Audio & sounds. Off, it is a "Go silent" picker; on, it says
 * until when and offers the way back.
 */

import type { CSSProperties } from 'react';
import { BellOff } from '@/lib/icons';
import { SILENT_CHOICES, setSilentUntil, silentEnd, silentUntilText, useSilentUntil, type SilentChoice } from '@/lib/silent-mode';

const ROW: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap',
  font: '500 12px/1.4 var(--sans)', color: 'var(--muted, #52525b)',
};

export function SilentModeControl({ style }: { style?: CSSProperties }) {
  const until = useSilentUntil();
  if (until) {
    return (
      <div role="status" data-testid="silent-on" style={{ ...ROW, ...style }}>
        <BellOff aria-hidden size={14} style={{ color: 'var(--tx-red, #b91c1c)' }} />
        <span style={{ flex: '1 1 180px', minWidth: 0 }}>
          <strong style={{ color: 'var(--ink, #18181b)' }}>Silent {silentUntilText(until)}.</strong>{' '}
          Calls go to voicemail or the next rep. No ringing, pop-ups or alert sounds.
        </span>
        <button type="button" data-testid="silent-off" onClick={() => setSilentUntil(null)}
          style={{ background: 'none', border: 0, padding: 0, color: 'var(--tx-mint, #0a8560)', font: '600 12px/1 var(--sans)', cursor: 'pointer' }}>
          Turn off
        </button>
      </div>
    );
  }
  return (
    <label style={{ ...ROW, ...style }}>
      <BellOff aria-hidden size={14} />
      <span style={{ flex: '1 1 auto' }}>Silent mode is off</span>
      <select
        data-testid="silent-pick"
        aria-label="Go silent for"
        value=""
        onChange={(e) => { if (e.target.value) setSilentUntil(silentEnd(e.target.value as SilentChoice)); }}
        style={{ height: 28, padding: '0 6px', borderRadius: 7, border: '1px solid var(--divider, #e4e4e7)', background: 'var(--surface, #fff)', color: 'var(--ink, #18181b)', font: '600 12px/1 var(--sans)', cursor: 'pointer' }}
      >
        <option value="">Go silent…</option>
        {SILENT_CHOICES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
      </select>
    </label>
  );
}
