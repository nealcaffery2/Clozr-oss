// The offer email's Accept offer and Counter buttons land here:
// /offer/?t=<token>&a=accept|counter. No login: the token is one offer_links
// row (migration 500). The page asks before it acts, because mail scanners
// open links on their own; offer_link_respond then logs it on the deal,
// moves the stage and tells the rep.
'use client';

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { supabase } from '@/lib/supabase';
import { parseDollars } from '@/lib/money';

type View = { address: string; amount: number; company: string; rep: string; response: 'accepted' | 'countered' | null; counter_amount: number | null };

const money = (n: number) => '$' + Math.round(n).toLocaleString('en-US');
const read = () => { const q = new URLSearchParams(window.location.search); return `${q.get('t') ?? ''}|${q.get('a') ?? ''}`; };

export default function OfferPage() {
  const params = useSyncExternalStore(() => () => {}, read, () => null);
  const [token, wanted] = (params ?? '|').split('|');
  const [view, setView] = useState<View | null>(null);
  const [fetched, setLoad] = useState<'loading' | 'ready' | 'missing'>('loading');
  // No token in the link: nothing to fetch.
  const load = params !== null && (!supabase || !token) ? 'missing' : fetched;
  const [mode, setMode] = useState<'accept' | 'counter' | null>(null);
  const [counter, setCounter] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (params === null || !supabase || !token) return;
    let on = true;
    void supabase.rpc('offer_link_view' as never, { p_token: token } as never).then(({ data, error }) => {
      if (!on) return;
      if (error || !data) { setLoad('missing'); return; }
      setView(data as unknown as View);
      setLoad('ready');
      setMode(wanted === 'counter' ? 'counter' : wanted === 'accept' ? 'accept' : null);
    });
    return () => { on = false; };
  }, [params, token, wanted]);

  const respond = async (action: 'accept' | 'counter') => {
    if (!supabase || !view) return;
    let amount: number | null = null;
    if (action === 'counter') {
      const typed = parseDollars(counter);
      if (typed.error || !typed.value) { setErr(typed.error ?? 'Type your counter, for example 185,000.'); return; }
      amount = typed.value;
    }
    setBusy(true); setErr(null);
    const { data, error } = await supabase.rpc('offer_link_respond' as never, { p_token: token, p_action: action, p_amount: amount, p_note: note.trim() || null } as never);
    setBusy(false);
    if (error || !data) { setErr('That did not go through. Try again, or reply to the email.'); return; }
    setView(data as unknown as View);
    setMode(null);
  };

  const done = view?.response === 'accepted'
    ? `You accepted ${money(view.amount)} for ${view.address}. ${view.rep} will send the contract shortly.`
    : view?.response === 'countered' && view.counter_amount != null && mode === null
      ? `Your counter of ${money(view.counter_amount)} for ${view.address} went to ${view.rep}. They will get back to you shortly.`
      : null;

  return (
    <main style={S.main}>
      <div style={S.card}>
        {load === 'loading' ? <p style={S.p} aria-live="polite">Loading your offer…</p>
          : load === 'missing' || !view ? (
            <>
              <h1 style={S.h1}>Offer not found</h1>
              <p style={S.p}>This link is incomplete or no longer works. Reply to the email and we will sort it out.</p>
            </>
          ) : (
            <>
              <p style={S.kicker}>{view.company} · offer</p>
              <h1 style={S.h1}>{view.address}</h1>
              <div style={S.amount} data-testid="offer-amount">{money(view.amount)}</div>
              <p style={{ ...S.p, marginTop: 0 }}>Cash, as is, 21 day close. From {view.rep}.</p>
              {done ? <p role="status" style={S.done} data-testid="offer-done">{done}</p> : null}
              {view.response !== 'accepted' ? (
                mode === 'accept' ? (
                  <div style={S.box}>
                    <p style={{ ...S.p, margin: '0 0 12px' }}>Accept {money(view.amount)} for {view.address}?</p>
                    <Note value={note} onChange={setNote} />
                    <div style={S.row}>
                      <button type="button" style={S.primary} disabled={busy} onClick={() => void respond('accept')}>{busy ? 'Accepting…' : 'Yes, accept the offer'}</button>
                      <button type="button" style={S.ghost} disabled={busy} onClick={() => setMode(null)}>Back</button>
                    </div>
                  </div>
                ) : mode === 'counter' ? (
                  <div style={S.box}>
                    <label htmlFor="offer-counter" style={S.label}>Your counter</label>
                    <input id="offer-counter" inputMode="decimal" autoComplete="off" value={counter} onChange={(e) => setCounter(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') void respond('counter'); }} placeholder="$" style={S.input} />
                    <Note value={note} onChange={setNote} />
                    <div style={S.row}>
                      <button type="button" style={S.primary} disabled={busy} onClick={() => void respond('counter')}>{busy ? 'Sending…' : 'Send counter'}</button>
                      <button type="button" style={S.ghost} disabled={busy} onClick={() => setMode(null)}>Back</button>
                    </div>
                  </div>
                ) : (
                  <div style={S.row}>
                    <button type="button" style={S.primary} onClick={() => setMode('accept')}>Accept offer</button>
                    <button type="button" style={S.ghost} onClick={() => setMode('counter')}>{view.response === 'countered' ? 'Counter again' : 'Counter'}</button>
                  </div>
                )
              ) : null}
              {err ? <p role="alert" style={S.err}>{err}</p> : null}
            </>
          )}
      </div>
    </main>
  );
}

function Note({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <>
      <label htmlFor="offer-note" style={S.label}>Note (optional)</label>
      <textarea id="offer-note" rows={2} maxLength={1000} value={value} onChange={(e) => onChange(e.target.value)} style={{ ...S.input, height: 'auto', padding: '8px 12px', resize: 'vertical' }} />
    </>
  );
}

const FONT = 'var(--font-inter), Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const btn: React.CSSProperties = { minHeight: '44px', padding: '0 20px', borderRadius: '10px', fontSize: '15px', fontWeight: 600, cursor: 'pointer', fontFamily: FONT };
const S: Record<string, React.CSSProperties> = {
  main: { minHeight: '100vh', display: 'grid', placeItems: 'center', background: '#fafafa', fontFamily: FONT, padding: '24px 16px', color: '#18181b' },
  card: { maxWidth: '460px', width: '100%', background: '#fff', border: '1px solid #e4e4e7', borderRadius: '14px', padding: '28px' },
  kicker: { margin: '0 0 6px', fontSize: '12px', fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#71717a' },
  h1: { margin: '0 0 12px', fontSize: '20px', lineHeight: 1.3, textWrap: 'balance' },
  amount: { fontSize: '34px', fontWeight: 700, letterSpacing: '-0.02em', fontVariantNumeric: 'tabular-nums', margin: '0 0 4px' },
  p: { margin: '0 0 18px', fontSize: '14px', color: '#52525b', lineHeight: 1.5 },
  done: { margin: '0 0 18px', padding: '12px 14px', borderRadius: '10px', background: '#ecfdf5', color: '#065f46', fontSize: '14px', lineHeight: 1.5 },
  box: { borderTop: '1px solid #f0f0f1', paddingTop: '16px' },
  row: { display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '4px' },
  primary: { ...btn, border: 0, background: '#0A8560', color: '#fff' },
  ghost: { ...btn, border: '1px solid #d4d4d8', background: '#fff', color: '#18181b' },
  label: { display: 'block', fontSize: '13px', fontWeight: 600, margin: '0 0 6px' },
  input: { display: 'block', width: '100%', boxSizing: 'border-box', height: '44px', padding: '0 12px', borderRadius: '10px', border: '1px solid #d4d4d8', fontSize: '16px', margin: '0 0 12px', fontFamily: FONT },
  err: { margin: '12px 0 0', fontSize: '13px', color: '#b91c1c' },
};
