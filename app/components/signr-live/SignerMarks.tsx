// "Suggest a Change" for an outside signer: tap a spot on the document, pick
// a mark (strike, circle, question, note), say what you want, send. The
// signing page mounts this over its pages; each page element it renders must
// carry data-page="<1-based number>". Marks go to the esign 'suggest' action
// through `call`, so this component never knows the token transport.
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MARKS, type Mark, type SignerMark } from '@/supabase/functions/_shared/signr-live';
import './signr-live.css';

type Call = (body: Record<string, unknown>) => Promise<{ ok: boolean; error?: string; data?: unknown }>;
type Prior = { id: number; page: number | null; anchor: { mark?: Mark } | null; body: string; resolved_at: string | null };
type Reply = { id: number; parent_id: number; body: string };

const LABEL: Record<Mark, string> = { strike: 'Strike', circle: 'Circle', question: 'Question', note: 'Note' };
const HINT: Record<Mark, string> = { strike: 'What should it say instead?', circle: 'What about this part?', question: 'What do you want to ask?', note: 'What should change?' };

/** Fraction of the page element where the tap landed, clamped to 0..1. */
export function pagePoint(rect: { left: number; top: number; width: number; height: number }, x: number, y: number) {
  const fx = (x - rect.left) / Math.max(1, rect.width), fy = (y - rect.top) / Math.max(1, rect.height);
  return { x: Math.min(1, Math.max(0, fx)), y: Math.min(1, Math.max(0, fy)) };
}

export function SignerMarks({ target, call, senderName, onClose, onSent }: {
  /** The element that holds the rendered pages (each with data-page). */
  target: HTMLElement | null;
  call: Call; senderName: string; onClose: () => void; onSent: (count: number) => void;
}) {
  const [mark, setMark] = useState<Mark>('note');
  const [pins, setPins] = useState<(SignerMark & { key: number })[]>([]);
  const [sel, setSel] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [prior, setPrior] = useState<{ asks: Prior[]; replies: Reply[] } | null>(null);
  const seq = useRef(0);
  const markRef = useRef(mark);
  useEffect(() => { markRef.current = mark; }, [mark]);

  useEffect(() => { void call({ action: 'asks' }).then((r) => { if (r.ok && r.data) setPrior(r.data as { asks: Prior[]; replies: Reply[] }); }); }, [call]);

  // Taps on a page drop a pin there while marking is open.
  useEffect(() => {
    if (!target) return;
    target.classList.add('sl-marking');
    const onTap = (e: MouseEvent) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-page]');
      if (!el || !target.contains(el) || (e.target as HTMLElement).closest('.sl-pin-on')) return;
      e.preventDefault();
      e.stopPropagation();
      const p = pagePoint(el.getBoundingClientRect(), e.clientX, e.clientY);
      const key = ++seq.current;
      setPins((ps) => (ps.length >= 20 ? ps : [...ps, { key, page: Number(el.dataset.page) || 1, ...p, mark: markRef.current, body: '' }]));
      setSel(key);
    };
    target.addEventListener('click', onTap, true);
    return () => { target.removeEventListener('click', onTap, true); target.classList.remove('sl-marking'); };
  }, [target]);

  const cur = pins.find((p) => p.key === sel) ?? null;
  const edit = (patch: Partial<SignerMark>) => setPins((ps) => ps.map((p) => (p.key === sel ? { ...p, ...patch } : p)));
  const ready = pins.length > 0 && pins.every((p) => p.body.trim());
  const send = async () => {
    setBusy(true); setErr(null);
    const r = await call({ action: 'suggest', marks: pins.map(({ page, x, y, mark: m, body }) => ({ page, x, y, mark: m, body })) });
    setBusy(false);
    if (!r.ok) { setErr(r.error ?? 'Your marks did not send. Try again.'); return; }
    onSent(pins.length);
  };
  const pages = target ? Array.from(target.querySelectorAll<HTMLElement>('[data-page]')) : [];
  const first = senderName.split(' ')[0] || 'the sender';

  return (
    <>
      {pages.map((el) => createPortal(
        pins.filter((p) => String(p.page) === el.dataset.page).map((p) => (
          <button key={p.key} type="button" className="sl-pin sl-pin-on" data-mark={p.mark} data-on={p.key === sel ? '1' : '0'}
            style={{ left: `${p.x * 100}%`, top: `${p.y * 100}%` }} aria-label={`Mark ${pins.indexOf(p) + 1}, ${LABEL[p.mark]}`}
            onClick={(e) => { e.stopPropagation(); setSel(p.key); }}>{p.mark === 'question' ? '?' : pins.indexOf(p) + 1}</button>
        )), el, el.dataset.page,
      ))}
      <section className="sl-marks" aria-labelledby="sl-marks-h">
        <div className="sl-marks-head">
          <b id="sl-marks-h">Suggest a change</b>
          <button type="button" className="sl-text-btn" onClick={onClose}>Cancel</button>
        </div>
        <p className="sl-dim">{pins.length ? 'Tap another spot to add one more.' : 'Tap the spot in the document you want changed.'}</p>
        <div role="group" aria-label="Kind of mark" className="sl-mark-kinds">
          {MARKS.map((m) => (
            <button key={m} type="button" aria-pressed={mark === m} data-mark={m} onClick={() => { setMark(m); if (cur) edit({ mark: m }); }}>{LABEL[m]}</button>
          ))}
        </div>
        {cur ? (
          <label className="sg-label">Mark {pins.indexOf(cur) + 1}, page {cur.page}: {HINT[cur.mark].toLowerCase()}
            <textarea className="sg-input sl-area" rows={3} value={cur.body} onChange={(e) => edit({ body: e.target.value })} placeholder="Can we close on Dec 30…" />
          </label>
        ) : null}
        {pins.length > 1 ? (
          <ol className="sl-mark-list">
            {pins.map((p, i) => <li key={p.key}><button type="button" className="sl-text-btn" onClick={() => setSel(p.key)}><b>{i + 1}</b> {p.body.trim() || <span className="sl-dim">say what you want</span>}</button></li>)}
          </ol>
        ) : null}
        {cur ? <button type="button" className="sl-text-btn sl-bad" onClick={() => { setPins((ps) => ps.filter((p) => p.key !== sel)); setSel(null); }}>Remove This Mark</button> : null}
        {err ? <p className="sg-note" data-tone="bad" role="alert">{err}</p> : null}
        <button type="button" className="sg-btn is-ink is-wide" disabled={!ready || busy} onClick={() => void send()}>
          {busy ? 'Sending…' : pins.length ? `Send ${pins.length} Change${pins.length === 1 ? '' : 's'} to ${first}` : 'Send Changes'}
        </button>
        <p className="sl-dim">{first} sees exactly where you marked. You can still sign it as it is.</p>
        {prior?.asks.length ? (
          <div className="sl-prior">
            <b>Asked before</b>
            {prior.asks.map((a) => (
              <p key={a.id}><span className="sl-dim">Page {a.page ?? '?'}{a.resolved_at ? ' · answered' : ''}:</span> {a.body}
                {prior.replies.filter((r) => r.parent_id === a.id).map((r) => <span key={r.id} className="sl-reply"><b>{first}:</b> {r.body}</span>)}</p>
            ))}
          </div>
        ) : null}
      </section>
    </>
  );
}
