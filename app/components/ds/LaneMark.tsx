// Lane's mark (Sam's pick, 2026-11-26): an L whose foot turns into a check,
// white on a pink tile. The file run top to bottom and ticked off.
// High-res files: public/brand/lane.

export function LaneMark({ size = 16, title }: { size?: number; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true} focusable="false" style={{ flex: 'none', display: 'block' }}>
      <rect width="64" height="64" rx="15" fill="#db2777" />
      <path d="M20 14 L20 44 Q20 48 24 48 L30 48 L36 54 L48 30" fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
