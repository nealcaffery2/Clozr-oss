'use client';

// Phosphor fill icons (MIT) for the marks that used to be 6px squares.
// The path data lives in lib/stage-mark.ts.

import { STAGE_GLYPHS, markGlyph } from '@/lib/stage-mark';
import { FLYING_DUTCHMAN, FLYING_DUTCHMAN_COLOR } from '@/lib/stages';

export function Mark({ label, size = 13 }: { label: string; size?: number }) {
  const name = markGlyph(label);
  const viewBox = name === 'tire' ? '0 0 24 24' : '0 0 256 256';
  // Flying Dutchman (migration 476) keeps its own colour wherever its mark sits, so the bucket reads apart.
  const color = label.trim() === FLYING_DUTCHMAN ? FLYING_DUTCHMAN_COLOR : undefined;
  return (
    <svg width={size} height={size} viewBox={viewBox} aria-hidden focusable="false" style={{ flex: 'none', display: 'block', ...(color ? { color } : {}) }}>
      <path fill="currentColor" d={STAGE_GLYPHS[name]} />
    </svg>
  );
}

/** Buyers who reply rarely, or who offer and never close. */
export function TireChip() {
  return (
    <span title="Answers 25% or less of what the team sends, or makes offers and never closes" style={{ display: 'inline-flex', alignItems: 'center', gap: 4, height: 20, padding: '0 7px', borderRadius: 999, background: 'var(--tint-red, #fef2f2)', color: 'var(--tx-red, #b91c1c)', border: '1px solid var(--tint-red-2, #fecaca)', fontSize: 11, fontWeight: 600, whiteSpace: 'nowrap', flex: 'none' }}>
      <Mark label="Tire kicker" size={13} />
      Tire kicker
    </span>
  );
}
