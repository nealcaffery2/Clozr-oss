// Where the signer is in the document, for Signr's live watch: the most
// visible [data-page] under `root`, and the field they last focused (its
// aria-label). Sends it with the esign heartbeat every 5 seconds while the tab
// is visible, and within a second of a page or field change. Only page and
// field leave the browser: never text, keys or the screen.
'use client';

import { useEffect, useRef } from 'react';

const BEAT_MS = 5000;

export function useLivePosition(root: HTMLElement | null, beat: ((at: { page: number | null; field: string | null }) => void) | null) {
  const at = useRef<{ page: number | null; field: string | null }>({ page: null, field: null });
  const beatRef = useRef(beat);
  useEffect(() => { beatRef.current = beat; }, [beat]);

  useEffect(() => {
    if (!root || !beat) return;
    let soon: number | null = null;
    const send = () => { if (document.visibilityState === 'visible') beatRef.current?.({ ...at.current }); };
    const nudge = () => { if (soon) window.clearTimeout(soon); soon = window.setTimeout(send, 1000); };

    const seen = new Map<Element, number>();
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) seen.set(e.target, e.intersectionRatio);
      let best: Element | null = null, max = 0;
      for (const [el, r] of seen) if (r > max) { max = r; best = el; }
      const page = best ? Number((best as HTMLElement).dataset.page) || null : null;
      if (page && page !== at.current.page) { at.current = { page, field: null }; nudge(); }
    }, { threshold: [0, 0.25, 0.5, 0.75, 1] });
    const watchPages = () => root.querySelectorAll('[data-page]').forEach((el) => { if (!seen.has(el)) { seen.set(el, 0); io.observe(el); } });
    watchPages();
    // PDF pages render after the file loads: pick them up as they appear.
    const mo = new MutationObserver(watchPages);
    mo.observe(root, { childList: true, subtree: true });

    const onFocus = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      const field = (el.getAttribute('aria-label') || el.getAttribute('name') || el.getAttribute('placeholder') || '').trim().slice(0, 120) || null;
      const pageEl = el.closest<HTMLElement>('[data-page]');
      const page = pageEl ? Number(pageEl.dataset.page) || at.current.page : at.current.page;
      if (field && (field !== at.current.field || page !== at.current.page)) { at.current = { page, field }; nudge(); }
    };
    root.addEventListener('focusin', onFocus);
    const id = window.setInterval(send, BEAT_MS);
    send();
    return () => { io.disconnect(); mo.disconnect(); root.removeEventListener('focusin', onFocus); window.clearInterval(id); if (soon) window.clearTimeout(soon); };
  }, [root, beat]);
}
