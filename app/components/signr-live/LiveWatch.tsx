// Watch a signer live: which page and field they are on right now, how long
// they have been stuck on one field, time per page, and this visit step by
// step. Reads contract_signers.live_* (migration 547, written by the esign
// heartbeat) every 5 seconds and the 'page' / 'field' events from docs-plus
// timeline. Never the screen or keystrokes: only page and field.
'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { docsPlus } from '@/lib/contracts';
import { supabase } from '@/lib/supabase';
import { liveRead, STUCK_MS } from '@/supabase/functions/_shared/signr-live';
import './signr-live.css';

type LiveSigner = {
  id: number; name: string | null; label: string | null; role: string; phone: string | null; email: string | null; status: string;
  live_page: number | null; live_field: string | null; live_field_since: string | null; live_at: string | null; view_seconds: number | null;
};
type Ev = { id: number; event: string; created_at: string; signer_id: number | null; payload: { page?: number; field?: string } | null; user_agent?: string | null };

const POLL_MS = 5000;
const COLS = 'id, name, label, role, phone, email, status, live_page, live_field, live_field_since, live_at, view_seconds';
const clock = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const hm = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
const device = (ua?: string | null) => (!ua ? null : /iphone/i.test(ua) ? 'iPhone' : /android/i.test(ua) ? 'Android' : /ipad/i.test(ua) ? 'iPad' : /mac/i.test(ua) ? 'Mac' : /windows/i.test(ua) ? 'Windows' : null);

/** Minutes on each page this visit, from the page events (the last page runs to now). */
export function pageTimes(events: Ev[], nowMs: number) {
  const pages = events.filter((e) => e.event === 'page' && e.payload?.page);
  const out = new Map<number, number>();
  pages.forEach((e, i) => {
    const end = i + 1 < pages.length ? Date.parse(pages[i + 1].created_at) : nowMs;
    const p = e.payload!.page!;
    out.set(p, (out.get(p) ?? 0) + Math.max(0, end - Date.parse(e.created_at)));
  });
  return out;
}

/** The demo desk's signer being watched. */
export type SampleSigner = { name: string; label: string; role: string; opened: boolean };

/**
 * Sample visit for the demo desk: the watched signer stuck on the earnest money
 * initials (Maria on page 3 by default). A signer who has not opened their link
 * shows no visit, and a short document keeps the visit on its last page.
 */
function demoState(now: number, who?: SampleSigner, pages?: number): { signers: LiveSigner[]; events: Ev[] } {
  const ago = (m: number) => new Date(now - m * 60e3).toISOString();
  if (who) {
    const last = Math.max(1, Math.min(3, pages ?? 3));
    const base = demoState(now);
    const s = base.signers[0];
    if (!who.opened) return { signers: [{ ...s, name: who.name, label: who.label, role: who.role, status: 'sent', live_page: null, live_field: null, live_field_since: null, live_at: null, view_seconds: 0 }], events: [] };
    return {
      signers: [{ ...s, name: who.name, label: who.label, role: who.role, live_page: last }],
      events: base.events.filter((e) => (e.payload?.page ?? 1) <= last).map((e) => (e.id === 7 ? { ...e, payload: { page: last, field: 'Earnest money initials' } } : e)),
    };
  }
  return {
    signers: [{ id: 1, name: 'Maria Delgado', label: 'Seller', role: 'seller', phone: '+12105550142', email: 'maria.delgado@example.com', status: 'viewed', live_page: 3, live_field: 'Earnest money initials', live_field_since: ago(2.7), live_at: ago(0.05), view_seconds: 380 }],
    events: [
      { id: 1, event: 'viewed', created_at: ago(9), signer_id: 1, payload: null, user_agent: 'iPhone' },
      { id: 2, event: 'page', created_at: ago(8.9), signer_id: 1, payload: { page: 1 } },
      { id: 3, event: 'page', created_at: ago(8.2), signer_id: 1, payload: { page: 2 } },
      { id: 4, event: 'field', created_at: ago(5), signer_id: 1, payload: { page: 2, field: 'Seller mailing address' } },
      { id: 5, event: 'field', created_at: ago(4.4), signer_id: 1, payload: { page: 2, field: 'Price initials' } },
      { id: 6, event: 'page', created_at: ago(4.1), signer_id: 1, payload: { page: 3 } },
      { id: 7, event: 'field', created_at: ago(2.7), signer_id: 1, payload: { page: 3, field: 'Earnest money initials' } },
    ],
  };
}

export function LiveWatch({ workspaceId, contractId, title, pages, sample, onClose }: {
  /** Null on the demo desk: shows the sample visit. */
  workspaceId: number | null; contractId: number; title: string;
  /** Page count when the caller knows it; else the highest page seen. */
  pages?: number; onClose: () => void;
  /** Demo desk only: who is being watched, so the sample visit names them. */
  sample?: SampleSigner;
}) {
  // The demo signer as plain values, so the poll restarts only when the person changes.
  const sName = sample?.name, sLabel = sample?.label, sRole = sample?.role, sOpened = sample?.opened;
  const [signers, setSigners] = useState<LiveSigner[] | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [missing, setMissing] = useState(false);

  useEffect(() => {
    let live = true;
    const tick = async () => {
      const t = Date.now();
      if (!workspaceId || !supabase) {
        const d = demoState(t, sName ? { name: sName, label: sLabel ?? '', role: sRole ?? '', opened: !!sOpened } : undefined, pages);
        if (live) { setSigners(d.signers); setEvents(d.events); setNow(t); }
        return;
      }
      const [s, tl] = await Promise.all([
        supabase.from('contract_signers').select(COLS as '*').eq('contract_id', contractId).order('sort'),
        docsPlus<{ events: Ev[] }>(workspaceId, 'timeline', { contract_id: contractId }),
      ]);
      if (!live) return;
      // Before migration 547 the live columns do not exist yet.
      if (s.error) setMissing(true);
      else setSigners(((s.data ?? []) as unknown as LiveSigner[]).filter((x) => x.status !== 'delegated'));
      if (tl.ok) setEvents(tl.data.events ?? []);
      setNow(t);
    };
    void tick();
    const id = window.setInterval(() => { if (document.visibilityState === 'visible') void tick(); }, POLL_MS);
    return () => { live = false; window.clearInterval(id); };
  }, [workspaceId, contractId, sName, sLabel, sRole, sOpened, pages]);

  const reads = useMemo(() => (signers ?? []).map((s) => ({ s, r: liveRead(s, now) })), [signers, now]);
  const focus = reads.find((x) => x.r.live) ?? reads.find((x) => x.s.status !== 'signed') ?? reads[0] ?? null;
  const mine = useMemo(() => {
    if (!focus) return [];
    const all = events.filter((e) => e.signer_id === focus.s.id);
    // This visit: from the last 'viewed' on.
    const lastOpen = all.map((e) => e.event).lastIndexOf('viewed');
    return lastOpen >= 0 ? all.slice(lastOpen) : all;
  }, [events, focus]);
  const times = useMemo(() => pageTimes(mine, focus?.r.live ? now : (mine.length ? Date.parse(mine[mine.length - 1].created_at) : now)), [mine, now, focus]);
  const pageCount = Math.max(pages ?? 0, ...times.keys(), focus?.r.page ?? 0, 1);
  const first = focus ? (focus.s.name || focus.s.label || 'The signer').split(' ')[0] : '';
  const dev = device(mine.find((e) => e.user_agent)?.user_agent);
  const fieldEvents = mine.filter((e) => e.event === 'field');
  const doneFields = new Set(fieldEvents.slice(0, -1).map((e) => e.payload?.field)).size;
  const phone = focus?.s.phone ?? null;

  return (
    <div className="sl-watch" role="dialog" aria-modal="true" aria-labelledby="sl-watch-h">
      <header className="sl-bar">
        <button type="button" className="sl-back" onClick={onClose}>Back to {title}</button>
        {focus?.r.live ? <span className="sl-live"><i aria-hidden="true" />{first} is in the document now</span> : <span className="sl-dim">Not in the document right now</span>}
        <span className="sl-dim sl-push">Updates every 5 seconds</span>
      </header>
      <main className="sl-body">
        {missing ? <p className="sg-note" data-tone="warn">Live watch turns on once migration 547 is applied.</p> : null}
        {!signers ? <p className="sg-meta" aria-busy="true">Loading…</p> : !focus ? <p className="sg-meta">Nobody signs this document.</p> : (
          <>
            <section className="sl-now" aria-live="polite">
              <h1 id="sl-watch-h">{focus.r.live && focus.r.page ? `Page ${focus.r.page}${focus.r.field ? `, ${focus.r.field}` : ''}` : focus.s.status === 'signed' ? `${first} has signed` : `${first} last looked at page ${focus.s.live_page ?? 1}`}</h1>
              <span className="sl-dim">{[dev ? `on ${dev === 'iPhone' ? 'an iPhone' : dev === 'Android' ? 'an Android phone' : dev === 'iPad' ? 'an iPad' : 'a ' + dev}` : null,focus.s.view_seconds ? `${Math.max(1, Math.round(focus.s.view_seconds / 60))} minutes reading in all` : null, fieldEvents.length ? `${doneFields} field${doneFields === 1 ? '' : 's'} done` : null].filter(Boolean).join(' · ')}</span>
              {focus.r.stuck ? (
                <div className="sl-stuck" role="alert">
                  <b>{clock(focus.r.onFieldMs)}</b>
                  <span><b>{first} has been on {focus.r.field} for {clock(focus.r.onFieldMs)}.</b> More than {Math.round(STUCK_MS / 60000 * 10) / 10} minutes on one field usually means a question.</span>
                </div>
              ) : null}
              <div className="sl-acts">
                {phone ? <a className="sg-btn is-ink" href={`tel:${phone}`}>Call {first}</a> : null}
                {phone ? <a className="sg-btn is-quiet" href={`sms:${phone}`}>Text {first}</a> : null}
                {focus.s.email ? <a className="sg-btn is-quiet" href={`mailto:${focus.s.email}`}>Email {first}</a> : null}
              </div>
            </section>

            <section aria-labelledby="sl-pages-h" className="sl-sec">
              <h2 id="sl-pages-h">Time on each page, this visit</h2>
              <ol className="sl-pages">
                {Array.from({ length: pageCount }, (_, i) => i + 1).map((p) => {
                  const here = focus.r.live && focus.r.page === p;
                  const ms = times.get(p);
                  return (
                    <li key={p} data-here={here ? '1' : '0'} data-seen={ms ? '1' : '0'}>
                      <span className="sl-thumb">{here ? <i className="sl-dot" aria-hidden="true" /> : null}<b>{p}{here ? ' · now' : ''}</b></span>
                      <span className="sl-dim">{ms ? clock(ms) : 'not opened'}</span>
                    </li>
                  );
                })}
              </ol>
            </section>

            <section aria-labelledby="sl-steps-h" className="sl-sec">
              <h2 id="sl-steps-h">This visit, step by step</h2>
              {mine.length ? (
                <ol className="sl-steps">
                  {mine.map((e) => (
                    <li key={e.id}><span className="sl-dim">{hm(e.created_at)}</span><i data-ev={e.event} aria-hidden="true" /><span><b>{e.event === 'viewed' ? 'Opened' : e.event === 'page' ? `Page ${e.payload?.page}` : e.event === 'field' ? e.payload?.field : e.event === 'signed' ? 'Signed' : e.event.replace(/_/g, ' ')}</b>{e.event === 'field' && e.payload?.page ? <span className="sl-dim"> page {e.payload.page}</span> : null}</span></li>
                  ))}
                </ol>
              ) : <p className="sl-dim">{first} has not opened it since live watch turned on.</p>}
            </section>

            {reads.length > 1 ? (
              <section aria-labelledby="sl-others-h" className="sl-sec">
                <h2 id="sl-others-h">Everyone on this document</h2>
                <ul className="sl-others">
                  {reads.map(({ s, r }) => <li key={s.id}><b>{s.name || s.label || s.role}</b><span className="sl-dim">{s.status === 'signed' ? 'signed' : r.live ? `in it now, page ${r.page ?? '?'}` : s.live_at ? `last seen ${hm(s.live_at)}` : 'not opened'}</span></li>)}
                </ul>
              </section>
            ) : null}
            <p className="sl-dim sl-foot">Signr sees the page and the field the signer last touched. It never records their screen or keystrokes.</p>
          </>
        )}
      </main>
    </div>
  );
}
