// PLAYGROUND: the new-text banner with sample texts, so it can be seen and
// screenshotted without a workspace or a phone line. "Send a text" raises one
// as the live feed would; nothing is written. The deal sheet reminder shows
// how the two share the bottom corner. Add ?show to the address to hold
// three on screen.
'use client';

import React, { useEffect, useState } from 'react';
import { Button } from '@/components/ds/Button';
import type { ClozrView } from '../../clozr/view';
import { CornerStack } from '../../clozr/SmsBanners';
import '../../clozr/tokens.css';
import '../../clozr/chrome.css';

const SAMPLES: [string, string][] = [
  ['Maria Garza', 'Hey I got your message about the house on Barrow Path. Can you call me after 5 today? My husband wants to be on the phone too'],
  ['Darnell Whitfield', 'Whats the offer'],
  ['+1 (210) 555-0147', 'Who is this'],
  ['Lorraine Hayes', 'I am not ready to sell yet but check back with me in January, the sale date got pushed and my son is helping me figure out the loan'],
];

type Banner = ClozrView['smsBanners'][number];

export default function SmsBannerPlayground() {
  const [banners, setBanners] = useState<Banner[]>([]);
  const [opened, setOpened] = useState('');
  const [reminder, setReminder] = useState(true);
  const [loadedAt, setLoadedAt] = useState(() => Date.now());
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 760px)');
    const apply = () => setPhone(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  // ?show keeps three on screen for ten minutes, for a screenshot or a design check.
  useEffect(() => {
    if (!new URLSearchParams(window.location.search).has('show')) return;
    const t = setTimeout(() => {
      const later = Date.now() + 10 * 60_000;
      setBanners(SAMPLES.slice(0, 3).map(([who, preview], i) => ({ id: 'n' + (i + 1), who, preview, arrivedAt: later - i, open: () => setOpened(who) })));
    }, 0);
    return () => clearTimeout(t);
  }, []);
  const send = () => setBanners((list) => {
    const [who, preview] = SAMPLES[list.length % SAMPLES.length];
    const id = 'n' + (list.length + 1);
    return [{ id, who, preview, arrivedAt: Date.now(), open: () => { setOpened(who); setBanners((l) => l.filter((b) => b.id !== id)); } }, ...list];
  });
  const V = {
    talkrPhone: { data: { me: null } }, smsBanners: banners, dealCards: [], isMobile: phone, sectionGapMore: 0, dismissSectionGaps: () => setReminder(false),
    // The id ends in the reminder's day (once a day per browser); a fresh stamp stands in so it shows on every visit and every press here.
    sectionGapPops: reminder ? [{ id: `g1:${loadedAt}`, cat: 'Acquisitions', text: '8855 Barrow Path has no asking price on its deal sheet.', open: () => setReminder(false), dismiss: () => setReminder(false) }] : [],
  } as unknown as ClozrView;
  return (
    <main style={{ minHeight: '100dvh', background: 'var(--canvas, #fafafa)', padding: '24px 16px', fontFamily: 'var(--font-sans, Inter, system-ui, sans-serif)' }}>
      <div style={{ maxWidth: '560px', margin: '0 auto', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <h1 style={{ margin: 0, fontSize: '16px', fontWeight: 700, color: 'var(--ink, #18181b)' }}>New-text banner</h1>
        <p style={{ margin: 0, fontSize: '13px', lineHeight: 1.5, color: 'var(--muted, #52525b)', maxWidth: '60ch' }}>
          A text that comes in while CLOZR is open shows in the bottom corner for seven seconds. Press it to open the thread. Close it and it stays unread in the bell. It waits while the pointer is on it.
        </p>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <Button kind="primary" onClick={send}>Send a text</Button>
          <Button kind="ghost" onClick={() => { setLoadedAt(Date.now()); setReminder((r) => !r); }}>{reminder ? 'Hide the deal sheet reminder' : 'Show a deal sheet reminder'}</Button>
        </div>
        <p role="status" style={{ margin: 0, fontSize: '12.5px', color: 'var(--ink-3, #3f3f46)' }}>{opened ? `Opened the thread with ${opened}.` : 'No thread opened yet.'}</p>
      </div>
      <CornerStack V={V} />
    </main>
  );
}
