// A seller's counter or accept, big in the middle. offer_link_respond (migration 500) and the
// accepted-offer trigger (509) file an 'Offer' notification to the rep and the workspace owner;
// this listens for the INSERT addressed to the signed-in member and opens a centred alert on
// whatever screen they are on, with its own sound (Settings, Sounds: "Offer counter or accept").
// Unread ones from the last two hours show when the app opens. Later leaves it unread in the bell.
'use client';

import { useEffect, useId, useState } from 'react';
import type { ClozrView } from '@/app/clozr/view';
import { supabase } from '@/lib/supabase';
import { playEvent } from '@/lib/phone-audio';
import { markNotificationRead } from '@/lib/crm-write';
import { C, Dialog, Glyph, btn } from './parts';

type OfferNote = { id: number; user_id: string | null; category: string; title: string; body: string | null; seller_id: number | null; created_at: string };

const LATER_KEY = 'clozr:offer-alert-later';
const readLater = (): number[] => { try { return JSON.parse(sessionStorage.getItem(LATER_KEY) || '[]') as number[]; } catch { return []; } };
const rememberLater = (id: number) => { try { sessionStorage.setItem(LATER_KEY, JSON.stringify([...readLater(), id].slice(-50))); } catch { /* private mode */ } };

export function OfferAlertHost({ V }: { V: ClozrView }) {
  const ws = V.liveIds?.workspaceId ?? null;
  const me = V.liveIds?.userId ?? null;
  const [queue, setQueue] = useState<OfferNote[]>([]);
  const push = (n: OfferNote) => setQueue((q) => (q.some((x) => x.id === n.id) ? q : [...q, n]));
  const drop = (id: number) => setQueue((q) => q.filter((x) => x.id !== id));

  useEffect(() => {
    const db = supabase;
    if (!db || !ws || !me) return;
    let live = true;
    const since = new Date(Date.now() - 2 * 3600_000).toISOString();
    void db.from('notifications').select('id, user_id, category, title, body, seller_id, created_at')
      .eq('workspace_id', ws).eq('user_id', me).eq('category', 'Offer').is('read_at', null).gte('created_at', since)
      .order('created_at', { ascending: true }).limit(10)
      .then(({ data }) => {
        if (!live) return;
        const later = readLater();
        for (const n of (data ?? []) as OfferNote[]) if (!later.includes(n.id)) push(n);
      });
    const ch = db
      .channel(`offer-alerts:${ws}:${me}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `workspace_id=eq.${ws}` }, (m) => {
        const n = m.new as OfferNote;
        if (n.user_id === me && n.category === 'Offer') push(n);
      })
      .subscribe();
    return () => { live = false; void db.removeChannel(ch); };
  }, [ws, me]);

  const head = queue[0];
  if (!head) return null;
  return <OfferAlert key={head.id} V={V} n={head} total={queue.length}
    done={() => { void markNotificationRead(`n${head.id}`); drop(head.id); }}
    later={() => { rememberLater(head.id); drop(head.id); }} />;
}

function OfferAlert({ V, n, total, done, later }: { V: ClozrView; n: OfferNote; total: number; done: () => void; later: () => void }) {
  const titleId = useId();
  const counter = /^counter/i.test(n.title);
  useEffect(() => { playEvent('offer', n.title); }, [n.title]);
  const open = () => {
    done();
    if (n.seller_id != null) V.runCommand({ t: 'open', rec: 'person', id: 's' + n.seller_id });
  };
  return (
    <Dialog labelledBy={titleId} onClose={later} width={500} z={140} scrimClose={false}>
      <div role="alert" aria-live="assertive" style={{ padding: '18px 20px 6px', display: 'grid', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, height: 24, padding: '0 9px', borderRadius: 6, background: C.tint, color: C.accentHover, fontSize: 11.5, fontWeight: 650 }}>
            <Glyph name={counter ? 'transfer' : 'check'} size={13} />
            {counter ? 'Seller countered' : 'Offer accepted'}
          </span>
          {total > 1 ? <span style={{ marginLeft: 'auto', fontSize: 11.5, color: C.muted, fontVariantNumeric: 'tabular-nums' }}>1 of {total}</span> : null}
        </div>
        <h2 id={titleId} style={{ margin: 0, fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', lineHeight: 1.2, textWrap: 'balance', fontVariantNumeric: 'tabular-nums' }}>{n.title}</h2>
        {n.body ? <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: C.ink2, overflowWrap: 'anywhere' }}>{n.body}</p> : null}
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, padding: '12px 20px 18px', flexWrap: 'wrap' }}>
        <button type="button" style={btn('ghost', 36)} onClick={later}>Later</button>
        {n.seller_id != null ? <button type="button" style={btn('primary', 36)} onClick={open}>Open record</button>
          : <button type="button" style={btn('primary', 36)} onClick={done}>Got it</button>}
      </div>
    </Dialog>
  );
}
