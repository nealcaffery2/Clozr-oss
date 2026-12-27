'use client';

// The light/dark switch: a row in the account menu (ThemeMenuItem). Light is the default; Settings → Theme
// still offers System.

import { useSyncExternalStore } from 'react';
import { isDark, subscribeTheme, toggleTheme } from '@/lib/theme';
import { Moon, Sun } from '@/lib/icons';

/** The switch as a row in the account menu. It used to float over the screens. */
export function ThemeMenuItem({ onDone }: { onDone?: () => void }) {
  const dark = useSyncExternalStore(subscribeTheme, isDark, () => false);
  return (
    <button
      type="button"
      role="menuitem"
      className="dc2"
      data-theme-bubble
      onClick={() => { toggleTheme(); onDone?.(); }}
      style={{ display: 'flex', alignItems: 'center', gap: '8px', width: '100%', textAlign: 'left', height: '34px', padding: '0 10px', border: 0, borderRadius: '8px', background: 'none', cursor: 'pointer', fontSize: '13px', color: 'var(--ink, #18181b)' }}
    >
      {dark ? <Sun size={15} aria-hidden="true" style={{ color: 'var(--meta, #71717a)' }} /> : <Moon size={15} aria-hidden="true" style={{ color: 'var(--meta, #71717a)' }} />}
      {dark ? 'Light mode' : 'Dark mode'}
    </button>
  );
}
