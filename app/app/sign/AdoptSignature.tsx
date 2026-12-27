// Adopting a signature, the way a signer expects it: type your name and pick a
// hand, or draw one.
//
// Both paths end in a PNG. A typed signature is rendered to a canvas in the
// chosen face rather than sent as plain text, because the PDF is stamped with
// Helvetica — a typed name sent as text would come back on the signed document
// in a typeface the signer never saw. Drawing it to an image means what they
// adopt here is exactly what appears on the paper.
'use client';

import React, { useEffect, useRef, useState } from 'react';
import { SignaturePad } from '@/components/SignaturePad';

/** The hands on offer. `css` is the family as the loaded webfont names it. */
export const HANDS = [
  { id: 'dancing', label: 'Dancing Script', css: "'Dancing Script'", weight: 600, scale: 1 },
  { id: 'vibes', label: 'Great Vibes', css: "'Great Vibes'", weight: 400, scale: 1.05 },
  { id: 'caveat', label: 'Caveat', css: "'Caveat'", weight: 600, scale: 1.05 },
  { id: 'apple', label: 'Homemade Apple', css: "'Homemade Apple'", weight: 400, scale: 0.78 },
] as const;
export type HandId = (typeof HANDS)[number]['id'];

/**
 * Draw `name` in `hand` onto a transparent PNG at print resolution.
 *
 * Waits on the face first: a canvas asked for a font the browser has not
 * finished fetching silently falls back to the default sans, which is exactly
 * the substitution this whole approach exists to avoid.
 */
export async function handToPng(name: string, hand: HandId): Promise<string | null> {
  const h = HANDS.find((x) => x.id === hand) ?? HANDS[0];
  const text = name.trim();
  if (!text) return null;
  const size = 96 * h.scale;
  const font = `${h.weight} ${size}px ${h.css}`;
  try { await document.fonts.load(font, text); await document.fonts.ready; } catch { /* draw with what we have */ }

  const measure = document.createElement('canvas').getContext('2d');
  if (!measure) return null;
  measure.font = font;
  const w = Math.ceil(measure.measureText(text).width) + 48;
  const height = Math.ceil(size * 1.9);

  const c = document.createElement('canvas');
  const ratio = 2;
  c.width = w * ratio; c.height = height * ratio;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.scale(ratio, ratio);
  ctx.font = font;
  ctx.fillStyle = '#1d2a6b';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 24, height / 2);
  return trimPng(c.toDataURL('image/png'));
}

/**
 * Crop a signature PNG to its ink, a few pixels of margin kept. The canvas a
 * signature is typed or drawn on is mostly empty, and a box scales the whole
 * image, so untrimmed ink came out a fraction of the box's height.
 */
export async function trimPng(src: string | null): Promise<string | null> {
  if (!src) return src;
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = src; });
    const c = document.createElement('canvas');
    c.width = img.naturalWidth; c.height = img.naturalHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx || !c.width || !c.height) return src;
    ctx.drawImage(img, 0, 0);
    const { data } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) {
      if (data[(y * c.width + x) * 4 + 3] > 16) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return src;
    const pad = 4;
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(c.width - 1, x1 + pad); y1 = Math.min(c.height - 1, y1 + pad);
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
    out.getContext('2d')?.drawImage(c, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  } catch { return src; }
}

/**
 * A photo or scan of a signature as a clean PNG: no wider than 900px, the
 * paper made transparent (light pixels clear, mid tones fade) unless `keepBg`,
 * cropped to the ink. Null when the file is not an image.
 */
export async function imageToSignature(file: Blob, keepBg = false): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = bad; i.src = url; });
    const k = Math.min(1, 900 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, c.width, c.height);
    if (!keepBg) {
      const d = ctx.getImageData(0, 0, c.width, c.height);
      const px = d.data;
      for (let i = 0; i < px.length; i += 4) {
        const lum = 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
        // ponytail: a fixed paper threshold; a shaded photo may need Otsu if this leaves grey patches.
        px[i + 3] = Math.round(px[i + 3] * (lum >= 200 ? 0 : lum <= 140 ? 1 : (200 - lum) / 60));
      }
      ctx.putImageData(d, 0, 0);
    }
    return trimPng(c.toDataURL('image/png'));
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

/** Signatures and initials adopted before, kept in this browser for one person (newest first, at most 50). */
export type SavedMark = { png: string; kind: 'signature' | 'initials' };
const SAVED_MAX = 50;
const savedKey = (owner: string) => `clozr:signatures:${owner.trim().toLowerCase()}`;
export function savedMarks(owner: string | null | undefined): SavedMark[] {
  if (!owner || typeof window === 'undefined') return [];
  try { const v = JSON.parse(window.localStorage.getItem(savedKey(owner)) ?? '[]'); return Array.isArray(v) ? v.filter((x) => typeof x?.png === 'string') : []; } catch { return []; }
}
function writeMarks(owner: string, list: SavedMark[]) {
  // A full store drops the oldest until it fits.
  for (let xs = list.slice(0, SAVED_MAX); xs.length; xs = xs.slice(0, -1)) {
    try { window.localStorage.setItem(savedKey(owner), JSON.stringify(xs)); return; } catch { /* too big: try with one fewer */ }
  }
}
export function keepMark(owner: string | null | undefined, m: SavedMark) {
  if (owner && m.png) writeMarks(owner, [m, ...savedMarks(owner).filter((x) => x.png !== m.png)]);
}
export function forgetMark(owner: string | null | undefined, png: string) {
  if (owner) writeMarks(owner, savedMarks(owner).filter((x) => x.png !== png));
}

/** Saved signatures (or initials) to pick from, each with a button to forget it. */
export function SavedMarks({ owner, kind, onPick }: { owner: string | null | undefined; kind: SavedMark['kind']; onPick: (png: string) => void }) {
  const [list, setList] = useState<SavedMark[]>(() => savedMarks(owner).filter((m) => m.kind === kind));
  if (!list.length) return null;
  return (
    <div className="cz-saved" role="group" aria-label={`Saved ${kind === 'initials' ? 'initials' : 'signatures'}`}>
      {list.map((m) => (
        <span key={m.png.slice(-48)} className="cz-saved-one">
          <button type="button" onClick={() => onPick(m.png)} aria-label={`Use this saved ${kind}`}><img src={m.png} alt="" width={120} height={44} /></button>
          <button type="button" className="cz-saved-x" aria-label={`Forget this saved ${kind}`} title="Forget it"
            onClick={() => { if (!window.confirm(`Forget this saved ${kind}? It is removed from this browser.`)) return; forgetMark(owner, m.png); setList((xs) => xs.filter((x) => x.png !== m.png)); }}>×</button>
        </span>
      ))}
    </div>
  );
}
/** The saved-signature strip's look, for the pages that show it. */
export const SAVED_CSS = `
.cz-saved{display:flex;gap:8px;overflow-x:auto;padding:2px 0 10px}
.cz-saved-one{position:relative;flex:none}
.cz-saved-one>button:first-child{display:grid;place-items:center;width:132px;height:56px;padding:6px;border:1px solid #d4d4d8;border-radius:10px;background:#fff;cursor:pointer}
.cz-saved-one>button:first-child:hover,.cz-saved-one>button:first-child:focus-visible{border-color:#1f3fff;box-shadow:0 0 0 2px #1f3fff33}
.cz-saved-one img{max-width:100%;max-height:100%;object-fit:contain}
.cz-saved-x{position:absolute;top:-6px;right:-6px;width:20px;height:20px;border-radius:10px;border:1px solid #d4d4d8;background:#fff;color:#b42318;font-size:13px;line-height:1;cursor:pointer;padding:0}
`;

/** Upload a picture of a signature; the paper comes out transparent unless the box is unticked. */
export function UploadMark({ onPng, label = 'Upload a picture of your signature' }: { onPng: (png: string | null) => void; label?: string }) {
  const [file, setFile] = useState<File | null>(null);
  const [keepBg, setKeepBg] = useState(false);
  const [png, setPng] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  useEffect(() => {
    if (!file) return;
    let live = true;
    void imageToSignature(file, keepBg).then((p) => { if (!live) return; setPng(p); setBad(!p); onPng(p); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onPng is a setter
  }, [file, keepBg]);
  return (
    <div style={{ display: 'grid', gap: '8px' }}>
      <label className="cz-upload">
        {png ? <img src={png} alt="Your uploaded signature" style={{ maxWidth: '100%', maxHeight: '120px', objectFit: 'contain' }} /> : <span>{label}<small>PNG or JPG, a photo of it on white paper works</small></span>}
        <input type="file" accept="image/png,image/jpeg,image/webp" className="cz-upload-file" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) setFile(f); }} />
      </label>
      {bad ? <div className="cz-err" role="alert">That file is not an image we can read. Pick a PNG or JPG.</div> : null}
      <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12.5px' }}>
        <input type="checkbox" checked={!keepBg} onChange={(e) => setKeepBg(!e.target.checked)} /> Remove the background
      </label>
    </div>
  );
}
export const UPLOAD_CSS = `
.cz-upload-file{position:absolute;width:1px;height:1px;opacity:0;overflow:hidden}
.cz-upload{position:relative;display:grid;place-items:center;min-height:120px;padding:12px;border:1px dashed #c4c4c8;border-radius:10px;background:#f4f4f5;cursor:pointer;text-align:center;font-size:13px;font-weight:600;color:#26262c}
.cz-upload small{display:block;font-weight:400;color:#6b6b74;margin-top:2px}
.cz-upload:hover,.cz-upload:focus-within{border-color:#1f3fff}
`;

type Props = {
  /** Prefilled from the record; the signer can correct it. */
  initialName: string;
  role: string;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onAdopt: (v: { name: string; png: string | null }) => void;
  /** Whose saved signatures to offer and keep (the signer's email); none keeps nothing. */
  savedFor?: string | null;
};

// `flex-end` puts the sheet on the bottom edge of a phone; the stylesheet's
// desktop query re-centres it with `margin: auto 0`.
const overlay: React.CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 300, background: 'rgba(16,16,20,.55)',
  display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: 0,
  backdropFilter: 'blur(2px)',
};

export function AdoptSignature({ initialName, role, busy, error, onClose, onAdopt, savedFor = null }: Props) {
  const [name, setName] = useState(initialName);
  const [mode, setMode] = useState<'type' | 'draw' | 'upload'>('type');
  const [hand, setHand] = useState<HandId>('dancing');
  const [drawn, setDrawn] = useState<string | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const firstField = useRef<HTMLInputElement | null>(null);

  useEffect(() => { firstField.current?.focus(); }, []);
  // Escape closes, and the page behind must not scroll under the sheet.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  const clean = name.trim();
  const ready = clean.length >= 2 && (mode === 'type' || !!drawn);

  async function adopt(saved?: string) {
    setLocal(null);
    if (clean.length < 2) return setLocal('Type your full legal name.');
    if (!saved && mode === 'draw' && !drawn) return setLocal('Draw your signature, or switch to typing it.');
    if (!saved && mode === 'upload' && !drawn) return setLocal('Upload a picture of your signature, or switch to typing it.');
    setWorking(true);
    const png = saved ?? (mode === 'draw' ? await trimPng(drawn) : mode === 'upload' ? drawn : await handToPng(clean, hand));
    setWorking(false);
    if (png) keepMark(savedFor, { png, kind: 'signature' });
    onAdopt({ name: clean, png });
  }

  return (
    <div style={overlay} onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label="Adopt your signature" className="cz-sheet">
        <div className="cz-sheet-grab" />
        <header style={{ padding: '4px 22px 0' }}>
          <h2 style={{ margin: 0, fontSize: '18px', letterSpacing: '-0.015em' }}>Adopt your signature</h2>
          <p style={{ margin: '4px 0 0', fontSize: '13.5px', color: '#6b6b74' }}>
            Confirm your name and choose how it should look. This is what goes on the {role.toLowerCase()} line.
          </p>
        </header>

        <div style={{ padding: '16px 22px 0' }}>
          <label className="cz-label" htmlFor="cz-legal-name">Full legal name</label>
          <input
            id="cz-legal-name" ref={firstField} value={name} onChange={(e) => setName(e.target.value)}
            placeholder="First Last" autoComplete="name" className="cz-input"
          />

          <style>{SAVED_CSS + UPLOAD_CSS}</style>
          {savedFor && savedMarks(savedFor).some((m) => m.kind === 'signature') ? (
            <>
              <div className="cz-label" style={{ marginTop: '14px' }}>Use a saved signature</div>
              <SavedMarks owner={savedFor} kind="signature" onPick={(png) => void adopt(png)} />
            </>
          ) : null}
          <div className="cz-seg" role="tablist" aria-label="Signature style">
            {(['type', 'draw', 'upload'] as const).map((m) => (
              <button
                key={m} type="button" role="tab" aria-selected={mode === m}
                onClick={() => { if (m !== mode) { setMode(m); setDrawn(null); } }} className={`cz-seg-btn${mode === m ? ' is-on' : ''}`}
              >{m === 'type' ? 'Choose a style' : m === 'draw' ? 'Draw it' : 'Upload'}</button>
            ))}
          </div>

          {mode === 'type' ? (
            <div className="cz-hands">
              {HANDS.map((h) => (
                <button
                  key={h.id} type="button" onClick={() => setHand(h.id)}
                  aria-pressed={hand === h.id}
                  className={`cz-hand${hand === h.id ? ' is-on' : ''}`}
                >
                  <span
                    className="cz-hand-ink"
                    style={{ fontFamily: `${h.css}, cursive`, fontWeight: h.weight, fontSize: `${28 * h.scale}px` }}
                  >{clean || 'Your name'}</span>
                  {hand === h.id ? <span className="cz-hand-tick" aria-hidden>✓</span> : null}
                </button>
              ))}
            </div>
          ) : mode === 'draw' ? (
            <div style={{ marginTop: '12px' }}>
              <SignaturePad onChange={setDrawn} height={170} />
            </div>
          ) : (
            <div style={{ marginTop: '12px' }}><UploadMark onPng={setDrawn} /></div>
          )}

          <p style={{ margin: '14px 0 0', fontSize: '12.5px', lineHeight: 1.55, color: '#6b6b74' }}>
            By selecting <strong style={{ color: '#26262c' }}>Adopt and sign</strong> you agree that this signature and
            initials will be the electronic representation of your signature for all purposes when you use them on
            documents, including legally binding contracts — just the same as a pen-and-paper signature.
          </p>

          {(local || error) ? <div className="cz-err" role="alert">{local || error}</div> : null}
        </div>

        <div className="cz-sheet-foot">
          <button type="button" onClick={onClose} className="cz-btn cz-btn-ghost">Cancel</button>
          <button
            type="button" onClick={() => void adopt()} disabled={!ready || busy || working}
            className="cz-btn cz-btn-primary" style={{ flex: 1 }}
          >{busy || working ? 'Signing…' : 'Adopt and sign'}</button>
        </div>
      </div>
    </div>
  );
}
