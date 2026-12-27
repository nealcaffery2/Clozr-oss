// Buyer links prefer the Acme Homes marketplace for published inventory.
// Private and older listing pages still render from the listing function.
'use client';

import React, { useEffect, useSyncExternalStore } from 'react';
import { listingSourceUrl } from '@/lib/dispo';
import { sanitizeListing } from '@/lib/listing-html';

const noop = () => () => {};
const readQuery = () => window.location.search;

export default function DealPage() {
  const search = useSyncExternalStore(noop, readQuery, () => null);
  const q = new URLSearchParams(search ?? '');
  const slug = (q.get('s') ?? '').trim();
  const token = q.get('t');
  const valid = /^[a-z0-9_-]{1,64}$/i.test(slug);

  useEffect(() => {
    if (!valid) return;
    const src = listingSourceUrl(slug, token);
    let gone = false;
    void (async () => {
      try {
        const preferred = new URL(src, window.location.origin);
        preferred.searchParams.set('marketplace', '1');
        const r = await fetch(preferred, { headers: { accept: 'text/html, application/json' } });
        if (r.headers.get('content-type')?.includes('application/json')) {
          const { marketplace } = await r.json() as { marketplace?: unknown };
          if (typeof marketplace !== 'string') throw new Error('Missing marketplace destination');
          const dest = new URL(marketplace);
          if (dest.origin !== 'https://www.yourcompany.com' || dest.pathname !== '/marketplace/deal') {
            throw new Error('Invalid marketplace destination');
          }
          if (!gone) window.location.replace(dest.href);
          return;
        }
        const html = await r.text();
        if (gone) return;
        if (!/<html|<!doctype/i.test(html)) throw new Error('not a page');
        const doc = new DOMParser().parseFromString(html, 'text/html');
        sanitizeListing(doc, src);
        document.open();
        document.write(`<!doctype html>\n${doc.documentElement.outerHTML}`);
        document.close();
      } catch {
        if (!gone) window.location.replace(src);
      }
    })();
    return () => { gone = true; };
  }, [valid, slug, token]);

  const missing = search !== null && !valid;
  return (
    <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', background: 'var(--canvas, #fafafa)', fontFamily: 'var(--font-inter), Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif', padding: '24px', color: 'var(--ink, #18181b)' }}>
      <p role="status" style={{ margin: 0, fontSize: '14px', color: 'var(--meta, #71717a)' }}>
        {missing ? 'This deal link is incomplete. Ask whoever sent it for a fresh one.' : 'Loading the deal…'}
      </p>
    </main>
  );
}
