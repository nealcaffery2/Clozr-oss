'use client';

// Dispo header: share the whole active inventory in one link.
//
// "Full inventory link" mints a signed link (14 days) to
// yourcompany.com/inventory that shows every deal on the marketplace with
// street address, photos and COMPR report, for pasting into a text, a group
// or an email. "Public marketplace" is the teaser page anyone can open.

import React, { useState } from 'react';
import { mintInventoryShare, SITE_INVENTORY_URL, SITE_MARKETPLACE_URL } from '@/lib/dispo';
import { keepInView } from '@/components/ds/keepInView';
import { Share2 } from '@/lib/icons';
import type { ToastTone } from '@/app/clozr/toastStore';

const INK = 'var(--ink, #18181b)';

async function copy(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

export function ShareInventoryButton({ toast, iconOnly }: { toast: (m: string, tone?: ToastTone) => void; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const shareFull = async () => {
    setOpen(false);
    setBusy(true);
    const r = await mintInventoryShare(14);
    setBusy(false);
    if (!r.ok) return toast(r.message || 'Could not make the inventory link.', 'error');
    const until = new Date(r.data.expiresAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    if (await copy(r.data.url)) toast(`Full inventory link copied. Works until ${until}.`, 'success');
    else window.prompt('Copy the full inventory link', r.data.url);
  };

  const sharePublic = async (url: string, label: string) => {
    setOpen(false);
    if (await copy(url)) toast(`${label} link copied.`, 'success');
    else window.prompt(`Copy the ${label.toLowerCase()} link`, url);
  };

  return (
    <div style={{ position: 'relative' }}>
      <button type="button" className="dc2 cz-menu-trigger" onClick={() => setOpen((o) => !o)} disabled={busy}
        title="Share every active deal in one link" aria-label={iconOnly ? 'Share inventory' : undefined} aria-expanded={open}
        style={{ height: iconOnly ? '36px' : '32px', width: iconOnly ? '36px' : undefined, padding: iconOnly ? 0 : '0 11px', justifyContent: 'center', borderRadius: '8px', border: '1px solid var(--c-btn-line, #e4e4e7)', background: 'var(--c-btn-bg, #fff)', color: INK, fontSize: '12.5px', fontWeight: 600, cursor: busy ? 'progress' : 'pointer', whiteSpace: 'nowrap', flex: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px', fontFamily: 'inherit' }}>
        <Share2 aria-hidden size={iconOnly ? 16 : 13} />
        {iconOnly ? null : busy ? 'Making link…' : 'Share inventory'}
      </button>
      {open ? (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 44 }} />
          <div ref={keepInView} className="cz-menu cz-menu--right" role="menu" style={{ top: '38px', minWidth: '264px' }}>
            <button type="button" role="menuitem" className="dc2 cz-menu-item" onClick={shareFull}
              style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '2px', height: 'auto', padding: '8px 10px' }}>
              <span>Copy full inventory link</span>
              <span style={{ fontSize: '11.5px', color: 'var(--meta, #71717a)', fontWeight: 400 }}>Addresses, photos, reports. Expires in 14 days.</span>
            </button>
            <button type="button" role="menuitem" className="dc2 cz-menu-item" onClick={() => sharePublic(SITE_INVENTORY_URL, 'Public inventory')}
              style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '2px', height: 'auto', padding: '8px 10px' }}>
              <span>Copy public inventory link</span>
              <span style={{ fontSize: '11.5px', color: 'var(--meta, #71717a)', fontWeight: 400 }}>City and numbers only. Join to unlock.</span>
            </button>
            <button type="button" role="menuitem" className="dc2 cz-menu-item" onClick={() => { setOpen(false); window.open(SITE_MARKETPLACE_URL, '_blank', 'noopener'); }}>
              Open the marketplace
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}
