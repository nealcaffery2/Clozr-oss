// Place fields on an uploaded PDF: drag a field type from the palette onto
// the page, drag it to move, pull the corner to resize. Every field belongs to
// one recipient and is drawn in that recipient's color, so it is obvious at a
// glance who fills what. A field can be bound to a Clozr Docs variable
// (deal.purchase_price …), which fills it from the record and locks it.
//
// Opens full-screen, every page in one scroll with the recipients, the field
// palette and the selected field on the right, the way PandaDoc lays it out.
// Positions are kept as fractions of the page
// (supabase/functions/_shared/pdf-fields.ts), so zoom never changes them.
//
// Prepare mode (a draft contract about to go out, PandaDoc's "prepare
// document" step): every box shows what it holds, filled from the record,
// and the sender types straight onto the page to change it. Signature,
// initials and date-signed boxes show who signs there. Send saves and sends.
//
// A document with no fields yet asks first: auto-map it (lib/pdf-autodetect:
// signatures, initials and dates go to the right recipient and values the
// record holds are bound to it), or start blank and place every box by hand.
// Fields can be cleared a page at a time or all at once, and a one-off
// document can be kept as a template with the fields as placed.
//
// Fill-only mode (an offer emailed to a listing agent, not e-signed): one
// person, every box typed straight onto the page, and Download PDF draws the
// values onto the document (shared/offer-pdf, the offer bot's routine).
// A fillable PDF opens with its own boxes ready, holding what they hold, and a
// tool bar places text, a check, a cross, a dot, today's date, a signature or
// initials anywhere with one click, the way a PDF reader's fill tools work.
'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PdfPageCanvas, usePdf, useWidth } from '@/components/PdfPages';
import { VAR_HELP } from '@/supabase/functions/_shared/doc-vars';
import { assignRoles, detectFields, formFieldsOf, withFormFields } from '@/lib/pdf-autodetect';
import { readFormFields, readLayout } from '@/lib/pdf-shapes';
import {
  FIELD_META, FIELD_TYPES, type FieldDef, type FieldType, clampRect, fieldAllowedFor, newField, normalizeField, DEFAULT_FONT_PT, FONT_CSS, FONT_FAMILIES, type FontFamily, LINE_HEIGHT, isMultiline,
  DATE_FORMATS, type DateFormat, type Mark, formatDay, pageRange, signingDay } from '@/supabase/functions/_shared/pdf-fields';
import { DayInput } from '@/components/DayInput';
import { SignaturePad } from '@/components/SignaturePad';
import { SAVED_CSS, SavedMarks, UPLOAD_CSS, UploadMark, handToPng, keepMark, trimPng } from '@/app/sign/AdoptSignature';
import { setUnsavedWork } from '@/lib/chunk-reload';
import { type ConditionOp, type LogicField, computeFormulas } from '@/supabase/functions/_shared/parity/field-logic';
import {
  AtSign, Calendar, CalendarCheck, CaseUpper, Check, ChevronDown, CircleDot, DollarSign, Hash, type LucideIcon, Paperclip, PenLine, Phone, Sigma, SquareCheck, Stamp, Type, X,
} from '@/lib/icons';

/** `party` (seller, seller2, buyer, company, other) is who the role is, for auto-mapping. */
export type EditorRole = { role: string; label: string; recipient_type?: string | null; party?: string | null };
type Props = {
  title: string;
  /** A signed URL, or a dropped file's bytes (a copy: pdf.js takes the buffer over). */
  sourceUrl: string | Uint8Array | null;
  roles: EditorRole[];
  initial: FieldDef[];
  onSave: (fields: FieldDef[]) => Promise<{ ok: true } | { ok: false; message: string }>;
  onClose: () => void;
  /** A sent contract: look, but do not move anything. */
  readOnly?: boolean;
  note?: string | null;
  /** The document's name and contract kind: they say which side of the deal it is, and so who "Buyer" is. Null turns auto-mapping off. */
  autoMap?: { name: string; kind: string } | null;
  /** Keep this document and its fields as a template; asks for the template's name. */
  onSaveAsTemplate?: ((fields: FieldDef[], name: string, pdf: Uint8Array | null) => Promise<{ ok: true } | { ok: false; message: string }>) | null;
  /** The name in the top bar can be changed; this keeps the new one. */
  onRename?: ((name: string) => Promise<{ ok: true } | { ok: false; message: string }>) | null;
  /** Build the document here: add files or templates between pages, drag a page to move it, remove one. */
  stack?: DocStack | null;
  /** Fill-only: type every box on the page and download the filled PDF; nothing is sent or kept. */
  fillOnly?: { fileName: string } | null;
  /** Prepare mode: values editable on the page, and a Send button that saves then sends. */
  prepare?: { onSend: (fields: FieldDef[]) => Promise<{ ok: true } | { ok: false; message: string }> } | null;
  /** A draft: what is typed or moved saves on its own a moment later, and on close, so nothing is lost. */
  autosave?: ((fields: FieldDef[]) => Promise<{ ok: true } | { ok: false; message: string }>) | null;
  /** Names this document ("contract:320"): unsaved fields are mirrored in this browser under it, so a reload, a crash or a failed save brings them back. */
  draftKey?: string | null;
};
type Res = { ok: true } | { ok: false; message: string };
export type DocStack = {
  /** Keep the rebuilt PDF where the document lives (a contract or a template); fill-only has nowhere to keep it. */
  saveSource?: (pdf: Uint8Array) => Promise<Res>;
  templates: () => Promise<Array<{ id: number; name: string }>>;
  openTemplate: (id: number) => Promise<{ ok: true; pdf: Uint8Array; fields: FieldDef[] } | { ok: false; message: string }>;
};
type Item = FieldDef & { key: string };
/** A document inside the packet: a run of pages that came in together. */
type Run = { name: string; pages: number };
// ponytail: the packet's documents ride in the PDF's own Keywords, so they follow the file everywhere with no table; a column on contracts if anything else needs to query them.
const DOCS_TAG = 'clozr-docs:';
const toRuns = (names: string[]) => names.reduce<Run[]>((a, n) => { const l = a[a.length - 1]; if (l && l.name === n) l.pages++; else a.push({ name: n, pages: 1 }); return a; }, []);
/** Keys for fields that arrive with an added template: unique across additions. */
let stackSeq = 0;
type Rect = { x: number; y: number; w: number; h: number };
/** `starts`: every field that moves with this drag (the whole selection), where each began. */
type Drag = { key: string; mode: 'move' | 'resize' | 'resize-x' | 'resize-y'; px: number; py: number; starts: Map<string, Rect & { page: number }>; alt: boolean; moved: boolean };

/** Two typed boxes asking for the same thing: the same label, whatever page they are on. */
const twins = (a: FieldDef, b: FieldDef) => {
  const la = a.label?.trim().toLowerCase();
  return !!la && la === b.label?.trim().toLowerCase() && [a, b].every((f) => !FIELD_META[f.type].signs && !['checkbox', 'radio', 'attachment', 'formula'].includes(f.type));
};
/** Copied fields. Kept for the tab, so a field copied on one document pastes onto the next. */
let clipped: FieldDef[] = [];
const setClip = (xs: FieldDef[]) => { clipped = xs; };
const getClip = () => clipped;
const BACKUP_DAYS = 7;
const backupKey = (k: string) => `clozr:fields-backup:${k}`;
/** Fields left unsaved in this browser for this document (a reload, a crash, a save that failed). */
function readBackup(k: string | null | undefined): FieldDef[] | null {
  if (!k || typeof window === 'undefined') return null;
  try {
    const v = JSON.parse(window.localStorage.getItem(backupKey(k)) ?? 'null') as { at?: number; items?: FieldDef[] } | null;
    return v && Array.isArray(v.items) && Date.now() - (v.at ?? 0) < BACKUP_DAYS * 86_400_000 ? v.items : null;
  } catch { return null; }
}
function dropBackup(k: string | null | undefined) {
  try { if (k) window.localStorage.removeItem(backupKey(k)); } catch { /* storage off */ }
}

// Signr's tokens (components/signr/signr.css), with Clozr's as the fallback.
const INK = 'var(--sg-ink, var(--ink, #18181b))';
const PDF_INK = '#18181b';
const MUTED = 'var(--sg-meta, var(--meta, #71717a))';
const LINE = 'var(--sg-hair, var(--divider, #e4e4e7))';
/** Who fills what, in Signr's ink: blue, black, then greys (hex: fields add alpha to them). */
const ROLE_INKS = ['#1f3fff', '#0b0b0c', '#5d5d65', '#8a8a92', '#34343a'];
// Signr's ink: the editor lives inside Signr (components/signr/signr.css).
const GREEN = 'var(--sg-blue, #1f3fff)';
/** The snap grid: an eighth of an inch, in PDF points. */
const GRID_PT = 9;
const btn = (primary = false, disabled = false): React.CSSProperties => ({
  height: '30px', padding: '0 11px', borderRadius: '8px', fontSize: '12px', fontWeight: 600, cursor: disabled ? 'not-allowed' : 'pointer', whiteSpace: 'nowrap',
  border: `1px solid ${primary ? GREEN : LINE}`, background: primary ? GREEN : 'var(--surface, #fff)', color: primary ? 'var(--sg-blue-ink, #fff)' : INK, opacity: !primary && disabled ? 0.5 : 1, fontFamily: 'inherit',
});
const label: React.CSSProperties = { display: 'block', fontSize: '12px', color: MUTED, fontWeight: 500, margin: '16px 0 6px' };
const input: React.CSSProperties = { width: '100%', height: '30px', padding: '0 8px', border: `1px solid var(--sg-control-line, ${LINE})`, borderRadius: '7px', fontSize: '12.5px', background: 'var(--surface, #fff)', color: INK, boxSizing: 'border-box' };
const ICON_OF: Record<FieldType, LucideIcon> = {
  signature: PenLine, initials: CaseUpper, date_signed: CalendarCheck, text: Type, number: Hash, currency: DollarSign, date: Calendar, checkbox: SquareCheck, dropdown: ChevronDown,
  radio: CircleDot, attachment: Paperclip, stamp: Stamp, formula: Sigma, email: AtSign, phone: Phone,
};
/** The field type's icon, sized to the text beside it. */
function FieldIcon({ type, size = 12 }: { type: FieldType; size?: number }) {
  const I = ICON_OF[type];
  return <I size={size} strokeWidth={2} aria-hidden style={{ flex: 'none' }} />;
}
/** Operators a "show / require when" condition offers (parity/field-logic.ts). */
const OPS: Array<[ConditionOp, string]> = [['checked', 'is ticked'], ['unchecked', 'is not ticked'], ['filled', 'is filled'], ['empty', 'is empty'], ['eq', 'equals'], ['neq', 'does not equal'], ['gt', 'is more than'], ['lt', 'is less than']];
const needsValue = (op: ConditionOp) => ['eq', 'neq', 'gt', 'lt'].includes(op);
/** In prepare mode the sender types into these on the page; the rest are for the signer. */
const fillable = (t: FieldType) => !FIELD_META[t].signs;
/** Fill-only's tool bar: pick one, click the page, and it lands there already filled (a mark ticked, today's date, your signature). */
const TOOLS: Array<{ id: string; type: FieldType; mark?: Mark; label: string; icon: LucideIcon; tip: string }> = [
  { id: 'text', type: 'text', label: 'Text', icon: Type, tip: 'Type anywhere on the page' },
  { id: 'check', type: 'checkbox', mark: 'check', label: 'Check', icon: Check, tip: 'A check mark' },
  { id: 'x', type: 'checkbox', mark: 'x', label: 'Cross', icon: X, tip: 'An X' },
  { id: 'dot', type: 'checkbox', mark: 'dot', label: 'Dot', icon: CircleDot, tip: 'A filled dot' },
  { id: 'date', type: 'date', label: 'Date', icon: Calendar, tip: "Today's date (change the format on the right)" },
  { id: 'signature', type: 'signature', label: 'Signature', icon: PenLine, tip: 'Your signature: draw, type, upload or pick a saved one' },
  { id: 'initials', type: 'initials', label: 'Initials', icon: CaseUpper, tip: 'Your initials' },
];
/** Saved signatures in the editor belong to whoever is signed in on this browser. */
// ponytail: one shelf per browser, not per Clozr user; key it by user id if people share a computer.
const ME_MARKS = 'editor';
const signsLabel = (who: string, t: FieldType) => `${who} ${t === 'date_signed' ? 'dates' : t === 'initials' ? 'initials' : t === 'stamp' ? 'stamps' : 'signs'}`;

/**
 * A field's value on the page, editable in place: an input sized to the box,
 * a tick for checkboxes and radios, a menu for dropdowns, and a formula's
 * result shown read-only. Pointer-down stays here so typing never drags.
 */
function FillBox({ f, ph, pt, color, value, hint, onFocus, onChange, onSign, focus = false }: {
  f: FieldDef; ph: number; color: string; value: string; hint: string; onFocus: () => void; onChange: (v: string | null) => void;
  /** Just placed with the text tool: the cursor goes straight in. */
  focus?: boolean;
  /** Fill-only: a signature or initials box opens the pad instead of taking typed text. */
  onSign?: () => void;
  /** Screen pixels per PDF point: text shows at the size the signed PDF draws it. */
  pt: number;
}) {
  const h = f.h * ph;
  const font = Math.max(8, (f.font_size ?? DEFAULT_FONT_PT) * pt);
  const stop = (e: { stopPropagation: () => void }) => { e.stopPropagation(); onFocus(); };
  const base: React.CSSProperties = { width: '100%', height: '100%', border: 0, background: 'transparent', font: 'inherit', fontSize: `${font}px`, fontWeight: 500, color: PDF_INK, padding: '0 2px', minWidth: 0,
    fontFamily: f.font_family && f.font_family !== 'auto' ? FONT_CSS[f.font_family] : FONT_CSS.helvetica };
  if (f.type === 'checkbox' || f.type === 'radio') {
    const on = value === 'true';
    const dot = h * 0.5;
    const Tick = f.validation?.mark === 'x' ? X : Check;
    return (
      <button type="button" role={f.type} aria-checked={on} aria-label={f.label || hint} onPointerDown={stop} onClick={() => onChange(on ? null : 'true')}
        style={{ ...base, padding: 0, display: 'grid', placeItems: 'center', cursor: 'pointer', color }}>
        {on && f.type === 'radio' ? <span aria-hidden style={{ width: `${dot}px`, height: `${dot}px`, borderRadius: '50%', background: 'currentColor' }} /> : null}
        {on && f.type === 'checkbox' ? (f.validation?.mark === 'dot' ? <span aria-hidden style={{ width: `${dot}px`, height: `${dot}px`, borderRadius: '50%', background: 'currentColor' }} />
          : <Tick size={Math.max(9, h * 0.9)} strokeWidth={3} aria-hidden />) : null}
      </button>
    );
  }
  if (onSign && (f.type === 'signature' || f.type === 'initials')) {
    return (
      <button type="button" aria-label={f.label || hint} onPointerDown={stop} onClick={onSign} className="cz-fe-signbox"
        style={{ ...base, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color, fontSize: `${Math.max(8, Math.min(12, h * 0.55))}px`, fontWeight: 650 }}>
        {value.startsWith('data:image/') ? <img src={value} alt={f.type === 'initials' ? 'Your initials' : 'Your signature'} style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} /> : value || (f.type === 'initials' ? 'Initial' : 'Click to sign')}
      </button>
    );
  }
  if (f.type === 'formula') return <span title={`${hint}: ${f.formula ?? ''}`} style={{ ...base, display: 'flex', alignItems: 'center', fontVariantNumeric: 'tabular-nums' }}>{value}</span>;
  if (f.type === 'dropdown') {
    return (
      <select value={value} onPointerDown={stop} onFocus={onFocus} onChange={(e) => onChange(e.target.value || null)} aria-label={f.label || hint} style={{ ...base, padding: 0 }}>
        <option value="">{f.label || 'Choose'}</option>
        {(f.options ?? []).map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
  }
  if (f.type === 'attachment') return <span style={{ ...base, display: 'flex', alignItems: 'center', color, fontWeight: 650, fontSize: `${Math.min(12, font)}px` }}>{hint}: the signer uploads it</span>;
  if (f.type === 'date') return <DayInput value={value} onSet={onChange} label={f.label || hint} onFocus={onFocus} onPointerDown={stop} style={base} />;
  if (isMultiline(f.type, h / pt, f.font_size)) {
    return (
      <textarea value={value} autoFocus={focus} onPointerDown={stop} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} aria-label={f.label || hint} placeholder={hint}
        style={{ ...base, padding: '2px', lineHeight: LINE_HEIGHT, resize: 'none', overflowWrap: 'anywhere', alignSelf: 'stretch' }} />
    );
  }
  return (
    <input value={value} autoFocus={focus} onPointerDown={stop} onFocus={onFocus} onChange={(e) => onChange(e.target.value)} aria-label={f.label || hint} placeholder={hint}
      type={f.type === 'email' ? 'email' : f.type === 'phone' ? 'tel' : 'text'}
      inputMode={f.type === 'number' || f.type === 'currency' ? 'decimal' : undefined} style={base} />
  );
}

/** Draw, type or upload a signature or initials, or pick a saved one; what is used is saved for next time. Fill-only. */
function SignDialog({ type, has, onClose, onDone }: { type: FieldType; has: boolean; onClose: () => void; onDone: (png: string | null) => void }) {
  const what = type === 'initials' ? 'initials' : 'signature';
  const [mode, setMode] = useState<'draw' | 'upload'>('draw');
  const [drawn, setDrawn] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const pick = (png: string) => { keepMark(ME_MARKS, { png, kind: what }); onDone(png); };
  const done = async () => {
    setBusy(true);
    const png = mode === 'upload' ? uploaded : drawn ? await trimPng(drawn) : await handToPng(typed, 'dancing');
    setBusy(false);
    if (png) pick(png);
  };
  const ready = mode === 'upload' ? !!uploaded : !!drawn || typed.trim().length > 0;
  const tab = (m: 'draw' | 'upload'): React.CSSProperties => ({ ...btn(false), ...(mode === m ? { background: INK, color: 'var(--surface, #fff)', border: `1px solid ${INK}` } : {}) });
  return (
    <div onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(16,16,20,.55)', display: 'grid', placeItems: 'center', padding: '16px' }}>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Dancing+Script:wght@600&display=swap" />
      <style>{SAVED_CSS + UPLOAD_CSS}</style>
      <div role="dialog" aria-modal="true" aria-label={`Add your ${what}`} style={{ width: 'min(480px, 100%)', background: 'var(--surface, #fff)', color: INK, borderRadius: '14px', padding: '18px', boxShadow: '0 20px 60px rgba(0,0,0,.3)' }}>
        <div style={{ fontSize: '16px', fontWeight: 650 }}>Add your {what}</div>
        <div style={{ fontSize: '12.5px', color: 'var(--meta, #71717a)', margin: '2px 0 12px' }}>Pick a saved one, draw or type it, or upload a picture. It goes in every {what} box on this document.</div>
        <SavedMarks owner={ME_MARKS} kind={what} onPick={pick} />
        <div role="tablist" aria-label={`How to add your ${what}`} style={{ display: 'flex', gap: '6px', marginBottom: '10px' }}>
          <button type="button" role="tab" aria-selected={mode === 'draw'} style={tab('draw')} onClick={() => setMode('draw')}>Draw or type</button>
          <button type="button" role="tab" aria-selected={mode === 'upload'} style={tab('upload')} onClick={() => setMode('upload')}>Upload</button>
        </div>
        {mode === 'draw' ? (
          <>
            <SignaturePad onChange={setDrawn} height={150} />
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={type === 'initials' ? 'Or type your initials' : 'Or type your name'} aria-label={`Type your ${what}`} autoFocus
              style={{ width: '100%', marginTop: '10px', padding: '8px 10px', border: `1px solid ${LINE}`, borderRadius: '8px', fontFamily: "'Dancing Script', cursive", fontWeight: 600, fontSize: '22px', color: '#1d2a6b', background: 'transparent' }} />
          </>
        ) : <UploadMark onPng={setUploaded} label={`Upload a picture of your ${what}`} />}
        <div style={{ display: 'flex', gap: '8px', marginTop: '14px', justifyContent: 'flex-end' }}>
          {has ? <button type="button" style={{ ...btn(false), marginRight: 'auto' }} onClick={() => onDone(null)}>Remove</button> : null}
          <button type="button" style={btn(false)} onClick={onClose}>Cancel</button>
          <button type="button" style={btn(true, busy || !ready)} disabled={busy || !ready} onClick={() => void done()}>{what === 'initials' ? 'Use these initials' : 'Use this signature'}</button>
        </div>
      </div>
    </div>
  );
}

/** Between two pages: click to add a document there, or drop a file or a dragged page on it. */
function Gap({ g, over, onAdd, onOver, onDrop }: { g: number; over: boolean; onAdd: () => void; onOver: (on: boolean) => void; onDrop: (fromPage: number, fromDoc: number, file: File | null) => void }) {
  return (
    <button type="button" className={`cz-fe-gap${over ? ' is-over' : ''}`} aria-label={g === 0 ? 'Add a document at the start' : `Add a document after page ${g}`} title="Add a document here: click, or drop a file. Drag a page here to move it."
      onClick={onAdd} onDragOver={(e) => { e.preventDefault(); onOver(true); }} onDragLeave={() => onOver(false)}
      onDrop={(e) => { e.preventDefault(); const d = e.dataTransfer.getData('application/x-clozr-doc'); onDrop(Number(e.dataTransfer.getData('application/x-clozr-page')), d === '' ? -1 : Number(d), e.dataTransfer.files?.[0] ?? null); }}>+ Add</button>
  );
}

/** What goes in at a gap: a PDF or Word file, or one of the PDF templates with its fields. */
function AddDocDialog({ at, pages, stack, onClose, onPick }: { at: number; pages: number; stack: DocStack; onClose: () => void; onPick: (from: File | number, name: string) => void }) {
  const [list, setList] = useState<Array<{ id: number; name: string }> | null>(null);
  const [q, setQ] = useState('');
  useEffect(() => { let live = true; void stack.templates().then((t) => { if (live) setList(t); }).catch(() => { if (live) setList([]); }); return () => { live = false; }; }, [stack]);
  const shown = (list ?? []).filter((t) => !q.trim() || t.name.toLowerCase().includes(q.trim().toLowerCase()));
  const meta: React.CSSProperties = { fontSize: '13px', color: 'var(--meta, #71717a)', padding: '8px 2px' };
  return (
    <div onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') onClose(); }}
      style={{ position: 'fixed', inset: 0, zIndex: 200, background: 'rgba(16,16,20,.55)', display: 'grid', placeItems: 'center', padding: '16px' }}>
      <div role="dialog" aria-modal="true" aria-label="Add a document" style={{ width: 'min(460px, 100%)', maxHeight: '80vh', display: 'flex', flexDirection: 'column', background: 'var(--surface, #fff)', color: INK, borderRadius: '14px', padding: '18px', boxShadow: '0 20px 60px rgba(0,0,0,.3)' }}>
        <div style={{ fontSize: '16px', fontWeight: 650 }}>Add a document</div>
        <div style={{ fontSize: '12.5px', color: 'var(--meta, #71717a)', margin: '2px 0 12px' }}>It goes {at === 0 ? 'at the start' : at === pages ? 'at the end' : `after page ${at}`}. Recipients get everything as one packet.</div>
        <label style={{ ...btn(true), display: 'block', textAlign: 'center', cursor: 'pointer' }}>
          Upload a PDF or Word file
          <input type="file" accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document" style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; if (f) onPick(f, f.name); }} />
        </label>
        <div style={{ fontSize: '12px', fontWeight: 650, color: 'var(--meta, #71717a)', margin: '14px 0 6px' }}>Or a template (its fields come with it)</div>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search templates" aria-label="Search templates" style={{ padding: '7px 10px', border: `1px solid ${LINE}`, borderRadius: '8px', font: 'inherit', fontSize: '13px', background: 'transparent', color: 'inherit' }} />
        <div style={{ overflow: 'auto', marginTop: '6px', display: 'grid', gap: '4px' }}>
          {list == null ? <div style={meta}>Loading templates…</div>
            : !shown.length ? <div style={meta}>No PDF templates{q.trim() ? ' match' : ' yet'}.</div>
            : shown.map((t) => <button key={t.id} type="button" className="cz-fe-tpl" onClick={() => onPick(t.id, t.name)}>{t.name}</button>)}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}><button type="button" style={btn(false)} onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

export default function PdfFieldEditor({ title, sourceUrl, roles, initial, onSave, onClose, readOnly, note, autoMap, prepare: prepareMode, onSaveAsTemplate, fillOnly, autosave, draftKey = null, stack = null, onRename = null }: Props) {
  // Values are typed on the page in prepare mode and in fill-only mode; only prepare sends.
  const prepare = prepareMode ?? (fillOnly ? { onSend: async () => ({ ok: true as const }) } : null);
  // Fill-only: signature and date boxes take typed text too; no one else signs.
  const canType = (t: FieldType) => !!fillOnly || fillable(t);
  // The fill tools on a document being sent too: the sender's own text, marks and date land filled. Signing stays the signers'.
  const tools = fillOnly ? TOOLS : prepare && !readOnly ? TOOLS.filter((x) => !FIELD_META[x.type].signs) : [];
  // The document as it stands here: the file it opened with, or what it became after pages were added or moved.
  const [src, setSrc] = useState(sourceUrl);
  const [srcDirty, setSrcDirty] = useState(false);
  /** The gap (0 = before page 1) a document is being added at. */
  const [adding, setAdding] = useState<number | null>(null);
  const [dropGap, setDropGap] = useState<number | null>(null);
  const { doc, sizes, error: pdfError, loading } = usePdf(src);
  // The documents this packet was built from, as the file itself records them.
  const [runs, setRuns] = useState<Run[]>([]);
  useEffect(() => {
    if (!doc) return;
    let live = true;
    void doc.getMetadata().then((m) => {
      if (!live) return;
      const k = String((m.info as { Keywords?: string } | undefined)?.Keywords ?? '');
      let r: Run[] = [];
      try { if (k.startsWith(DOCS_TAG)) r = JSON.parse(k.slice(DOCS_TAG.length)) as Run[]; } catch { /* not ours */ }
      setRuns(Array.isArray(r) && r.reduce((a, x) => a + (x.pages || 0), 0) === doc.numPages ? r : []);
    }).catch(() => { if (live) setRuns([]); });
    return () => { live = false; };
  }, [doc]);
  const fromServer = () => initial.map((f, i) => ({ ...f, key: f.id != null ? `f${f.id}` : `i${i}` }));
  // What was on the page when it last reloaded or closed without saving comes back.
  const [restored, setRestored] = useState<FieldDef[] | null>(() => (readOnly ? null : readBackup(draftKey)));
  const [items, setItems] = useState<Item[]>(() => (restored ? restored.map((f, i) => ({ ...f, key: `r${i}` })) : fromServer()));
  const [selected, setSel] = useState<string | null>(null);
  /** Shift-clicked along with the selected one: they move, copy and delete together. */
  const [also, setAlso] = useState<string[]>([]);
  const setSelected = (k: string | null) => { setSel(k); setAlso([]); };
  const [activeRole, setActiveRole] = useState<string>(roles[0]?.role ?? '');
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [dirty, setDirty] = useState(!!restored);
  const [busy, setBusy] = useState(false);
  const [fileName, setFileName] = useState(fillOnly?.fileName ?? title.replace(/^(Fields|Review) · /, ''));
  const [keptName, setKeptName] = useState(fileName);
  const commitName = async () => {
    const next = fileName.trim();
    if (!onRename || next === keptName) return;
    if (!next) { setFileName(keptName); return; }
    const r = await onRename(next);
    if (r.ok) setKeptName(next); else { setErr(r.message); setFileName(keptName); }
  };
  /** Fill-only: the signature or initials pad is open for boxes of this type. */
  const [signing, setSigning] = useState<FieldType | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [paneRef, paneWidth] = useWidth<HTMLDivElement>();
  const drag = useRef<Drag | null>(null);
  const seq = useRef(0);
  const [mapping, setMapping] = useState(false);
  const [mapped, setMapped] = useState<{ n: number; bound: number; signers: number; signOnly: boolean } | null>(null);
  /** "Reading page 2 of 7…" while a form drawn as outlines is read with OCR. */
  const [reading, setReading] = useState<string | null>(null);
  /** A document with no fields: the sender chose to place them by hand. */
  const [blank, setBlank] = useState(false);
  /** A field type picked from the palette, waiting for a click on the page. */
  const [armed, setArmed] = useState<FieldType | null>(null);
  /** Fill-only: the tool bar button that armed it, so the box lands filled. */
  const [tool, setTool] = useState<string | null>(null);
  const disarm = () => { setArmed(null); setTool(null); };
  /** The field just placed with a tool: its text box takes the cursor. */
  const [justAdded, setJustAdded] = useState<string | null>(null);
  /** Fill-only: hide every box's outline to see the page as it will print. */
  const [bare, setBare] = useState(false);
  /** Fill-only: how many of the PDF's own fillable boxes came in (null until it has looked). */
  const [formN, setFormN] = useState<number | null>(() => (fillOnly && !items.length ? null : 0));
  const [formNote, setFormNote] = useState(false);
  /** Where the PDF's own boxes are: with outlines hidden, a field over one hides the box's own drawing, as the download does. */
  const [widgets, setWidgets] = useState<Array<Rect & { page: number }>>([]);
  const onWidget = (f: FieldDef) => widgets.some((w) => w.page === f.page
    && Math.max(0, Math.min(w.x + w.w, f.x + f.w) - Math.max(w.x, f.x)) * Math.max(0, Math.min(w.y + w.h, f.y + f.h) - Math.max(w.y, f.y)) > (w.w * w.h) / 2);
  /** Typing in a box fills every other box with the same label (the address on every page, the seller's name each time it is asked). */
  const [together, setTogether] = useState(true);
  /** The visible snap grid: fields land and move on eighth-inch steps. */
  const [grid, setGrid] = useState(false);

  // --- undo: a snapshot before each change; typing in one box or nudging counts as one step.
  const latest = useRef(items);
  useEffect(() => { latest.current = items; }, [items]);
  const past = useRef<Item[][]>([]);
  const future = useRef<Item[][]>([]);
  const lastMark = useRef({ tag: '', at: 0 });
  const mark = (tag = '') => {
    // eslint-disable-next-line react-hooks/purity -- only ever called from event handlers
    const now = Date.now();
    if (tag && lastMark.current.tag === tag && now - lastMark.current.at < 1500) { lastMark.current.at = now; return; }
    lastMark.current = { tag, at: now };
    past.current.push(latest.current);
    if (past.current.length > 100) past.current.shift();
    future.current = [];
  };
  const timeTravel = (from: React.MutableRefObject<Item[][]>, to: React.MutableRefObject<Item[][]>) => {
    const p = from.current.pop();
    if (!p) return;
    to.current.push(latest.current);
    lastMark.current = { tag: '', at: 0 };
    setItems(p); setSelected(null); setDirty(true);
  };
  const undo = () => timeTravel(past, future);
  const redo = () => timeTravel(future, past);


  /** Read the PDF's text and drawings and place every field it can find. */
  async function runAutoMap(replace: boolean) {
    if (!doc || !autoMap || readOnly || !roles.length) return;
    if (!replace && items.length) return;
    setMapping(true); setErr(null);
    try {
      const layout = await readLayout(doc, (p, of) => setReading(`Reading page ${Math.min(p + 1, of)} of ${of}…`));
      const detected = detectFields(layout.items, layout.pages, layout.shapes, { ...autoMap, outlined: layout.outlined });
      const { side, signOnly } = detected;
      // A fillable PDF's own boxes, exactly where it put them.
      const found = withFormFields(detected.found, layout.widgets, { side, kind: autoMap.kind, items: layout.items, pages: layout.pages });
      // Fill-only has no record behind it: every box is typed, none is bound.
      const fields = assignRoles(found, roles, side).map((f) => (fillOnly ? { ...f, variable_key: null } : f));
      mark();
      setItems(fields.map((f, i) => ({ ...f, key: `a${i}-${seq.current++}` })));
      setSelected(null); setDirty(true); setPage(1);
      setMapped({ n: fields.length, bound: fields.filter((f) => f.variable_key).length, signers: fields.filter((f) => FIELD_META[f.type].signs).length, signOnly });
      if (layout.ocrFailed) {
        // Nothing is placed on a page OCR could not read (lib/pdf-autodetect), so say which ones were skipped.
        setErr(fields.length ? `The words on page${layout.outlined.length === 1 ? '' : 's'} ${layout.outlined.join(', ')} are drawn as images and could not be read here, so nothing was placed there. Drag those fields on from the left.`
          : 'The words on this form are drawn as images and could not be read here. Drag fields on from the left.');
      } else if (!fields.length) {
        setErr(layout.items.length < 5 ? 'This looks like a scan, so there is no text to read fields from. Drag them on from the left.' : 'No blanks found to map. Drag fields on from the left.');
      }
    } catch (e) {
      setErr(`Could not read the document to map it: ${(e as Error).message}`);
    } finally { setMapping(false); setReading(null); }
  }
  // No fields yet: ask whether to map them or start blank, rather than filling the page unasked.
  const askStart = !readOnly && !!autoMap && !!roles.length && !items.length && !blank && !mapping && !mapped && !restored && formN === 0;
  // Fill-only: a fillable PDF opens with its own boxes, holding what they hold, ready to type in.
  useEffect(() => {
    if (!fillOnly || !doc || readOnly || formN != null) return;
    let live = true;
    void readFormFields(doc).then((ws) => {
      if (!live) return;
      const fs = formFieldsOf(ws, roles[0]?.role ?? 'signer');
      if (fs.length) { setItems(fs.map((f, i) => ({ ...f, key: `w${i}` }))); setFormNote(true); setWidgets(ws); }
      setFormN(fs.length);
    }).catch(() => { if (live) setFormN(0); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when the document opens
  }, [doc, fillOnly]);

  const colorOf = useMemo(() => {
    const m = new Map(roles.map((r, i) => [r.role, ROLE_INKS[i % ROLE_INKS.length]]));
    return (role: string) => m.get(role) ?? 'var(--subtle, #a1a1aa)';
  }, [roles]);
  const roleOf = (role: string) => roles.find((r) => r.role === role);
  const pages = sizes.length;
  // Every page at the same width, one under another (PandaDoc and DocuSign do it this way): fields are dragged on the page they sit on.
  const pw = Math.max(200, Math.round(Math.min(paneWidth - 48, 980) * zoom));
  const phOf = (n: number) => { const sz = sizes[n - 1] ?? { width: 612, height: 792 }; return Math.round(pw * sz.height / sz.width); };
  const cur = items.find((f) => f.key === selected) ?? null;
  const active = roleOf(activeRole);
  const pageEls = useRef(new Map<number, HTMLDivElement>());
  const scroller = useRef<HTMLDivElement | null>(null);

  /** The selection: the selected field and any shift-clicked with it. */
  const pickedKeys = selected ? [selected, ...also] : [];
  const isPicked = (key: string) => key === selected || also.includes(key);
  const change = (key: string, patch: Partial<FieldDef>) => { mark(`c:${key}:${Object.keys(patch).join()}`); setItems((xs) => xs.map((f) => (f.key === key ? { ...f, ...patch } : f))); setDirty(true); };
  const remove = (key: string) => { mark(); const gone = isPicked(key) ? pickedKeys : [key]; setItems((xs) => xs.filter((f) => !gone.includes(f.key))); setSelected(null); setDirty(true); };

  // --- copy, paste, duplicate
  /** A copy of a field as a new one: no row id, and no field name (two fields cannot share one). */
  const cloneOf = (f: FieldDef): FieldDef => { const { id: _id, key: _key, ...rest } = f as Item; void _id; void _key; return { ...rest, field_key: null }; };
  /** Where the pointer is on the pages, so a paste lands under it. */
  const hover = useRef<{ page: number; x: number; y: number } | null>(null);
  const pasteRun = useRef(0);
  const copy = () => { const xs = items.filter((f) => isPicked(f.key)); if (xs.length) { setClip(xs.map(cloneOf)); pasteRun.current = 0; } return xs.length; };
  /** Put fields on the pages as new ones and select them. */
  function insert(fields: FieldDef[]) {
    if (readOnly || !fields.length) return;
    const ok = fields.map((f) => {
      // Copied from another document: someone there may not be on this one.
      const role = roleOf(f.role) ? f.role : activeRole;
      return fieldAllowedFor(f.type, roleOf(role)?.recipient_type) ? { ...f, role } : null;
    }).filter((f): f is FieldDef => !!f && !!f.role);
    if (!ok.length) { setErr(activeRole ? 'Those fields are signature boxes, and this recipient only fills in fields.' : 'Add a recipient before placing fields: every box belongs to the person who fills or signs it.'); return; }
    mark();
    const made = ok.map((f) => ({ ...f, ...clampRect(f), key: `n${++seq.current}` }));
    setItems((xs) => [...xs, ...made]);
    setSel(made[0].key); setAlso(made.slice(1).map((f) => f.key)); setDirty(true); setErr(null);
  }
  /** Paste under the pointer; with the pointer off the pages, a step down and right of the last one, on the page in view. */
  function paste() {
    const clip = getClip();
    if (!clip.length) return;
    const first = Math.min(...clip.map((f) => f.page));
    const at = hover.current;
    const toPage = at?.page ?? page;
    const sz = sizes[toPage - 1] ?? { width: 612, height: 792 };
    const minX = Math.min(...clip.map((f) => f.x)), minY = Math.min(...clip.map((f) => f.y));
    const step = ++pasteRun.current * GRID_PT * 2;
    const dx = at ? at.x - minX : toPage === first ? step / sz.width : 0;
    const dy = at ? at.y - minY : toPage === first ? step / sz.height : 0;
    insert(clip.map((f) => ({ ...f, page: Math.min(Math.max(1, pages || 1), f.page - first + toPage), x: f.x + dx, y: f.y + dy })));
  }
  const duplicate = () => {
    const sz = sizes[(cur?.page ?? 1) - 1] ?? { width: 612, height: 792 };
    insert(items.filter((f) => isPicked(f.key)).map((f) => ({ ...cloneOf(f), x: f.x + (GRID_PT * 2) / sz.width, y: f.y + (GRID_PT * 2) / sz.height })));
  };
  /** The same box in the same spot on other pages (initials at the foot of each page): all of them, or a range. */
  const copyToPages = (f: Item) => {
    const raw = window.prompt('Copy it to which pages? “all”, or a range like 2-5, 8', 'all');
    if (raw == null) return;
    const want = pageRange(raw, sizes.length);
    if (!want) { setErr(`“${raw}” is not a page range. Type all, or a range like 2-5, 8.`); return; }
    insert(want.filter((n) => n !== f.page).map((n) => ({ ...cloneOf(f), page: n })));
  };
  /** Take every field off one page (or every page). Nothing is saved until Save. */
  const clearFields = (onPage: number | null) => {
    const n = items.filter((f) => onPage == null || f.page === onPage).length;
    if (!n || !window.confirm(`Remove ${onPage == null ? `all ${n}` : `the ${n}`} field${n === 1 ? '' : 's'}${onPage == null ? '' : ` on page ${onPage}`}? Undo brings them back.`)) return;
    mark();
    setItems((xs) => (onPage == null ? [] : xs.filter((f) => f.page !== onPage)));
    setSelected(null); setMapped(null); setBlank(true); setDirty(true);
  };
  const add = (type: FieldType, at: { x: number; y: number }, onPageNo: number = page, patch: Partial<FieldDef> = {}) => {
    if (readOnly) return;
    // Every field belongs to someone: say so instead of the drop doing nothing.
    if (!activeRole) { setErr('Add a recipient before placing fields: every box belongs to the person who fills or signs it.'); return; }
    if (!fieldAllowedFor(type, active?.recipient_type)) { setErr(`${active?.label ?? 'This recipient'} only fills in fields; give signature boxes to a signer.`); return; }
    mark();
    seq.current += 1;
    const key = `n${seq.current}`;
    // A radio joins the selected radio's question, so placing Yes / No / Unknown in a row is three clicks.
    const extra: Partial<FieldDef> = type === 'radio' ? { group_key: cur?.type === 'radio' && cur.group_key ? cur.group_key : `question_${seq.current}` } : {};
    setItems((xs) => [...xs, { ...newField(type, activeRole, onPageNo, at, sizes[onPageNo - 1] ?? { width: 612, height: 792 }), ...extra, ...patch, key }]);
    setSelected(key); setDirty(true); setErr(null); setJustAdded(key);
  };
  const goToPage = (n: number) => {
    setPage(n);
    pageEls.current.get(n)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // The page in view is the one a clicked palette field drops onto.
  const onScroll = () => {
    const sc = scroller.current;
    if (!sc) return;
    const mid = sc.getBoundingClientRect().top + sc.clientHeight / 3;
    for (const [n, el] of pageEls.current) {
      const r = el.getBoundingClientRect();
      if (r.top <= mid && r.bottom >= mid) { if (n !== page) setPage(n); break; }
    }
  };

  // --- dragging fields around the page (pointer events, so it works on touch too)
  const startDrag = (e: React.PointerEvent, f: Item, mode: Drag['mode']) => {
    e.stopPropagation();
    // Shift-click adds a field to the selection, or takes it back out.
    if (e.shiftKey && mode === 'move' && !readOnly) {
      if (f.key === selected) { setSel(also[0] ?? null); setAlso(also.slice(1)); }
      else if (also.includes(f.key)) setAlso(also.filter((k) => k !== f.key));
      else if (selected) setAlso([...also, f.key]);
      else setSel(f.key);
      return;
    }
    const group = mode === 'move' && isPicked(f.key) ? pickedKeys : [f.key];
    if (group.length === 1) setSelected(f.key);
    if (readOnly) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { key: f.key, mode, px: e.clientX, py: e.clientY, alt: e.altKey && mode === 'move', moved: false,
      starts: new Map(items.filter((x) => group.includes(x.key)).map((x) => [x.key, { x: x.x, y: x.y, w: x.w, h: x.h, page: x.page }])) };
  };
  const moveDrag = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dxPx = e.clientX - d.px, dyPx = e.clientY - d.py;
    if (!d.moved) {
      // A click is not a move: nothing changes until the pointer travels.
      if (Math.abs(dxPx) + Math.abs(dyPx) < 3) return;
      d.moved = true;
      mark();
      // Alt-drag pulls a copy off: the originals stay where they were.
      if (d.alt) setItems((xs) => [...xs, ...xs.filter((f) => d.starts.has(f.key)).map((f) => ({ ...cloneOf(f), key: `n${++seq.current}` }))]);
    }
    const dx = dxPx / pw;
    setItems((xs) => xs.map((f) => {
      const st = d.starts.get(f.key);
      if (!st) return f;
      const dy = dyPx / phOf(st.page);
      const r = d.mode === 'move' ? { ...st, x: st.x + dx, y: st.y + dy }
        : d.mode === 'resize-x' ? { ...st, w: st.w + dx }
        : d.mode === 'resize-y' ? { ...st, h: st.h + dy }
        : { ...st, w: st.w + dx, h: st.h + dy };
      const sz = sizes[st.page - 1] ?? { width: 612, height: 792 };
      const snap = (v: number, pts: number) => (grid ? Math.round((v * pts) / GRID_PT) * GRID_PT / pts : v);
      return { ...f, ...clampRect({ x: snap(r.x, sz.width), y: snap(r.y, sz.height), w: Math.max(snap(r.w, sz.width), GRID_PT / sz.width), h: Math.max(snap(r.h, sz.height), GRID_PT / sz.height) }) };
    }));
    setDirty(true);
  };
  const endDrag = () => { drag.current = null; };

  const onDrop = (n: number) => (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    const type = e.dataTransfer.getData('application/x-clozr-field') as FieldType;
    if (!FIELD_TYPES.includes(type)) return;
    const r = e.currentTarget.getBoundingClientRect();
    add(type, { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }, n);
  };
  /** Armed: the click on the page is where the field goes. Shift keeps the type armed for the next one. */
  const placeAt = (n: number) => (e: React.MouseEvent<HTMLDivElement>) => {
    if (!armed) return;
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    const t = tools.find((x) => x.id === tool && x.type === armed);
    const signs = t?.type === 'signature' || t?.type === 'initials';
    // A tool's box lands filled: the mark ticked, today's date, the signature already made here.
    const patch: Partial<FieldDef> = !t ? {} : t.type === 'checkbox' ? { value: 'true', required: false, validation: t.mark && t.mark !== 'check' ? { mark: t.mark } : null }
      : t.type === 'date' ? { value: signingDay(), required: false }
      : signs ? { value: items.find((x) => x.type === t.type && x.value)?.value ?? null }
      : { required: false };
    add(armed, { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }, n, patch);
    if (t && signs && !patch.value) setSigning(t.type);
    if (!e.shiftKey) disarm();
  };
  /** The last Ctrl+C took a box (not text), so Ctrl+V inside a box pastes it. */
  const boxClip = useRef(false);
  const onKey = (e: React.KeyboardEvent | KeyboardEvent) => {
    // Stop here: a sheet underneath (Signr's detail) listens for Escape on the document too.
    if (e.key === 'Escape') { e.stopPropagation(); if (armed) disarm(); else if (cur) setSelected(null); else void close(); return; }
    if (readOnly) return;
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
      // Typing in a box on the page: Ctrl+C with no text selected copies the box itself, and Ctrl+V then pastes that box. Selected text copies as text.
      const el = e.target as HTMLInputElement;
      const k = (e.ctrlKey || e.metaKey) && el.closest('[data-fk]') ? e.key.toLowerCase() : '';
      if (k === 'c') { boxClip.current = el.selectionStart === el.selectionEnd && copy() > 0; if (boxClip.current) e.preventDefault(); }
      else if (k === 'v' && boxClip.current) { e.preventDefault(); paste(); }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      const k = e.key.toLowerCase();
      const run: Record<string, () => void> = {
        z: () => (e.shiftKey ? redo() : undo()), y: redo, v: paste, d: duplicate,
        c: () => { boxClip.current = copy() > 0; }, x: () => { if (copy() && cur) remove(cur.key); },
        a: () => { const on = items.filter((f) => f.page === page).map((f) => f.key); setSel(on[0] ?? null); setAlso(on.slice(1)); },
      };
      if (run[k]) { e.preventDefault(); run[k](); }
      return;
    }
    if (!cur) return;
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(cur.key); return; }
    const step = e.shiftKey ? 10 : 1;
    const nudge: Record<string, [number, number]> = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const n = nudge[e.key];
    if (n) {
      e.preventDefault();
      mark('nudge');
      setItems((xs) => xs.map((f) => { if (!isPicked(f.key)) return f; const sz = sizes[f.page - 1] ?? { width: 612, height: 792 }; return { ...f, ...clampRect({ ...f, x: f.x + n[0] / sz.width, y: f.y + n[1] / sz.height }) }; }));
      setDirty(true);
    }
  };

  /** Every field, checked; in prepare mode with what it holds, so typed values save. */
  function collect(): FieldDef[] | null {
    setErr(null);
    const out: FieldDef[] = [];
    for (const f of items) {
      const n = normalizeField(f, pages || null);
      if (!n.ok) { setErr(`Page ${f.page}: ${n.error}`); setSelected(f.key); goToPage(f.page); return null; }
      out.push(prepare ? { ...n.field, value: f.value ?? null } : n.field);
    }
    return out;
  }
  /** The rebuilt PDF goes to the server before any fields that point at its new pages. */
  async function flushSource(): Promise<string | null> {
    if (!srcDirty || !stack?.saveSource) return null;
    if (!doc) return 'The document is still opening';
    const r = await stack.saveSource(await doc.getData());
    if (!r.ok) return r.message;
    setSrcDirty(false);
    return null;
  }
  /**
   * Rebuild the PDF. `order` lists the new pages by their old page number (0 = a
   * page of the incoming file); fields follow their page, and a dropped page takes its fields.
   */
  async function restack(order: number[], incoming?: { pdf: Uint8Array; fields: FieldDef[]; at: number; name: string }) {
    if (!doc || busy) return;
    setBusy(true); setErr(null);
    try {
      const { PDFDocument } = await import('pdf-lib');
      const old = await PDFDocument.load(await doc.getData(), { ignoreEncryption: true, updateMetadata: false });
      // Pages are moved inside the same file, so its form and fonts stay as they were.
      const have = old.getPages();
      for (let i = have.length - 1; i >= 0; i--) old.removePage(i);
      const extra = incoming ? await old.copyPages(await PDFDocument.load(incoming.pdf, { ignoreEncryption: true, updateMetadata: false }), [...Array(order.filter((n) => n === 0).length).keys()]) : [];
      let e = 0;
      order.forEach((n, i) => old.insertPage(i, n === 0 ? extra[e++] : have[n - 1]));
      const was = runs.length ? runs.flatMap((r) => Array<string>(r.pages).fill(r.name)) : have.map(() => keptName || 'Document');
      old.setKeywords([DOCS_TAG + JSON.stringify(toRuns(order.map((n) => (n === 0 ? incoming!.name : was[n - 1]))))]);
      const bytes = await old.save();
      const to = new Map(order.map((n, i) => [n, i + 1] as const).filter(([n]) => n > 0));
      const stamp = ++stackSeq;
      const mine = (r: string) => (roles.some((x) => x.role === r) ? r : activeRole || roles[0]?.role || r);
      past.current = []; future.current = [];
      setItems((xs) => [
        ...xs.flatMap((f) => { const p = to.get(f.page); return p ? [{ ...f, page: p }] : []; }),
        ...(incoming?.fields ?? []).map((f, i) => ({ ...f, id: null, role: mine(f.role), page: f.page + incoming!.at, key: `s${stamp}-${i}`, ...(fillOnly ? { variable_key: null } : {}) })),
      ]);
      setSrc(bytes); setSrcDirty(true); setDirty(true); setSel(null); setAlso([]);
    } catch (e) {
      setErr(`Could not change the document: ${(e as Error).message}`);
    } finally { setBusy(false); }
  }
  const pageList = () => sizes.map((_, i) => i + 1);
  /** A PDF or Word file, or a template with its fields, goes in at a gap. */
  async function addDoc(at: number, from: File | number, name: string) {
    setAdding(null); setErr(null);
    let pdf: Uint8Array; let fields: FieldDef[] = [];
    try {
      if (typeof from === 'number') {
        const t = await stack!.openTemplate(from);
        if (!t.ok) { setErr(t.message); return; }
        pdf = t.pdf; fields = t.fields;
      } else {
        const file = /\.pdf$/i.test(from.name) || from.type === 'application/pdf' ? from : await (await import('@/lib/docx-pdf')).docToPdf(from);
        pdf = new Uint8Array(await file.arrayBuffer());
      }
      const { PDFDocument } = await import('pdf-lib');
      const n = (await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false })).getPageCount();
      const cur = pageList();
      await restack([...cur.slice(0, at), ...Array<number>(n).fill(0), ...cur.slice(at)], { pdf, fields, at, name: name.replace(/\.(pdf|docx?)$/i, '') || 'Document' });
      goToPage(at + 1);
    } catch (e) { setErr(`Could not add that document: ${(e as Error).message || 'it is not a PDF or Word file we can read'}`); }
  }
  const movePage = (from: number, gap: number) => {
    if (gap === from - 1 || gap === from) return;
    const cur = pageList().filter((n) => n !== from);
    cur.splice(gap > from - 1 ? gap - 1 : gap, 0, from);
    void restack(cur);
  };
  /** A whole document (run `ri`) moves to a gap, or leaves with its fields. */
  const runSpan = (ri: number) => { const start = runs.slice(0, ri).reduce((a, r) => a + r.pages, 0); return [start, start + (runs[ri]?.pages ?? 0)] as const; };
  const moveRun = (ri: number, gap: number) => {
    const [start, end] = runSpan(ri);
    if (end === start || (gap >= start && gap <= end)) return;
    const cur = pageList();
    const block = cur.splice(start, end - start);
    cur.splice(gap > end ? gap - block.length : gap, 0, ...block);
    void restack(cur);
  };
  const removeRun = (ri: number) => {
    const [start, end] = runSpan(ri);
    const k = items.filter((f) => f.page > start && f.page <= end).length;
    if (end - start >= sizes.length || !window.confirm(`Remove “${runs[ri].name}” (${end - start} page${end - start === 1 ? '' : 's'}${k ? `, ${k} field${k === 1 ? '' : 's'}` : ''}) from this packet?`)) return;
    void restack(pageList().filter((n) => n <= start || n > end));
  };
  const removePage = (n: number) => {
    const k = items.filter((f) => f.page === n).length;
    if (sizes.length < 2 || !window.confirm(`Remove page ${n} from this document${k ? ` and its ${k} field${k === 1 ? '' : 's'}` : ''}?`)) return;
    void restack(pageList().filter((x) => x !== n));
  };
  async function save() {
    const out = collect();
    if (!out) return;
    setBusy(true);
    const why = await flushSource();
    const r = why ? { ok: false as const, message: why } : await onSave(out);
    setBusy(false);
    if (!r.ok) { setErr(r.message); return; }
    setDirty(false); setRestored(null);
  }
  async function saveAsTemplate() {
    if (!onSaveAsTemplate) return;
    const out = collect();
    if (!out) return;
    const name = window.prompt('Name the template. It keeps this document and the fields as placed, and shows in the template list.', fillOnly ? fileName : title.replace(/^(Fields|Review) · /, ''))?.trim();
    if (!name) return;
    setBusy(true);
    const r = await onSaveAsTemplate(out, name, doc ? await doc.getData() : null);
    setBusy(false);
    if (!r.ok) setErr(r.message);
  }
  /** Draw what was typed onto the document and save it as a PDF. */
  async function download() {
    const out = collect();
    if (!out || !sourceUrl || !fillOnly) return;
    setBusy(true); setErr(null);
    try {
      const [lib, bytes, { fillOfferPdf }, { prepareForFlatten }] = await Promise.all([
        import('pdf-lib'),
        // The file as it is already open here: its link stops working ten minutes after the page opened.
        doc ? doc.getData() : typeof sourceUrl === 'string' ? fetch(sourceUrl).then((r) => r.arrayBuffer()) : Promise.resolve(sourceUrl.slice().buffer), import('@/supabase/functions/_shared/offer-pdf'), import('@/supabase/functions/_shared/parity/flatten-prep'),
      ]);
      // Radios, formulas and the like become what the drawing knows; a typed signature or date is drawn as text.
      // Ids are dropped: the field's place in the list stands in for it.
      const ready = prepareForFlatten(out.map(({ id: _id, ...f }) => ({ ...f, value: f.value ?? null })))
        .map((f) => (FIELD_META[f.type].signs && !(f.value ?? '').startsWith('data:image/') ? { ...f, type: 'text' as FieldType } : f));
      const pdf = await fillOfferPdf(lib, bytes, ready as Array<FieldDef & { value: string | null }>);
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([pdf as BlobPart], { type: 'application/pdf' }));
      a.download = `${fileName.replace(/[\/:*?"<>|]+/g, ' ').trim() || 'document'}.pdf`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
      setDirty(false);
    } catch (e) {
      setErr(`Could not make the PDF: ${(e as Error).message}`);
    } finally { setBusy(false); }
  }
  async function send() {
    const out = collect();
    if (!out || !prepare) return;
    setBusy(true);
    const why = await flushSource();
    const r = why ? { ok: false as const, message: why } : await prepare.onSend(out);
    setBusy(false);
    if (!r.ok) { setErr(r.message); return; }
    setDirty(false);
  }
  /** A value typed or ticked on the page; a radio clears the rest of its question. */
  /** One signature (or initials) goes in every box of its kind, as adopting one does on a signing page. */
  const sign = (t: FieldType, png: string | null) => {
    mark(`s:${t}`);
    setItems((xs) => xs.map((x) => (x.type === t ? { ...x, value: png } : x)));
    setDirty(true); setSigning(null);
  };
  const setValue = (f: Item, v: string | null) => {
    mark(`v:${f.key}`);
    setItems((xs) => xs.map((x) => {
      if (x.key === f.key) return { ...x, value: v };
      // The same blank asked again elsewhere (same label) takes the same answer.
      if (together && twins(f, x)) return { ...x, value: v };
      if (f.type === 'radio' && v === 'true' && x.type === 'radio' && x.group_key && x.group_key === f.group_key && x.role === f.role) return { ...x, value: null };
      return x;
    }));
    setDirty(true);
  };
  /** How many other boxes carry this one's label, and so fill with it. */
  const twinCount = (f: Item) => items.filter((x) => x.key !== f.key && twins(f, x)).length;
  const sums = useMemo(() => computeFormulas(items.map((f) => ({ ...f, id: f.key })) as LogicField[]), [items]);

  // Drafts save themselves: a moment after the last change, and again on close.
  // ponytail: the server swaps field rows on save, so later saves in this session send the old ids; only template_field_id bookkeeping is lost, values ride along.
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  async function autoSave(): Promise<string | null> {
    if (!autosave) return 'Nothing saves here';
    const snap = items;
    const out: FieldDef[] = [];
    for (const f of snap) {
      const n = normalizeField(f, pages || null);
      if (!n.ok) { setSaveErr(`page ${f.page}: ${n.error}`); return n.error; }
      out.push(prepare ? { ...n.field, value: f.value ?? null } : n.field);
    }
    setSaving(true);
    const why = await flushSource();
    const r = why ? { ok: false as const, message: why } : await autosave(out);
    setSaving(false);
    if (!r.ok) { setSaveErr(r.message); return r.message; }
    setSaveErr(null);
    // Typed on while it saved: still dirty, the next pass picks that up.
    if (latest.current === snap) { setDirty(false); setRestored(null); }
    return null;
  }
  useEffect(() => {
    if (!autosave || readOnly || !dirty || saving || busy) return;
    const t = window.setTimeout(() => void autoSave(), 1500);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, dirty, saving, busy, autosave, readOnly, doc]);
  // Unsaved fields are also written to this browser as they change, and cleared once saved:
  // a reload, a crash or a save that keeps failing cannot lose them.
  useEffect(() => {
    if (!draftKey || readOnly) return;
    // Fill-only has no server copy: what was typed stays here after a download, to come back to.
    if (!dirty) { if (!fillOnly) dropBackup(draftKey); return; }
    try { window.localStorage.setItem(backupKey(draftKey), JSON.stringify({ at: Date.now(), items: items.map(({ key: _k, ...f }) => (void _k, f)) })); } catch { /* storage full or off: the server save still runs */ }
  }, [items, dirty, draftKey, readOnly, fillOnly]);
  // A reload or a closed tab with unsaved changes asks first, and the app does not reload itself for a new version meanwhile.
  useEffect(() => {
    if (!dirty || readOnly) return;
    const stop = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', stop);
    setUnsavedWork(true);
    return () => { window.removeEventListener('beforeunload', stop); setUnsavedWork(false); };
  }, [dirty, readOnly]);
  // Leaving the tab saves right away rather than a moment later.
  const flush = useRef<() => void>(() => {});
  useEffect(() => { flush.current = () => { if (autosave && dirty && !readOnly && !saving && !busy) void autoSave(); }; });
  useEffect(() => {
    const hid = () => { if (document.visibilityState === 'hidden') flush.current(); };
    document.addEventListener('visibilitychange', hid);
    window.addEventListener('pagehide', hid);
    return () => { document.removeEventListener('visibilitychange', hid); window.removeEventListener('pagehide', hid); };
  }, []);
  /** Throw away what was brought back and show the document as it was last saved. */
  const discardRestored = () => { dropBackup(draftKey); past.current = []; future.current = []; setItems(fromServer()); setSelected(null); setRestored(null); setDirty(false); };
  async function close() {
    if (dirty && !readOnly && autosave) {
      const why = await autoSave();
      // Not saved: the copy in this browser stays, and comes back the next time this draft opens here.
      if (!why || window.confirm(`The last changes did not save (${why}). They are kept in this browser and come back when you open this draft here again. Close?`)) onClose();
      return;
    }
    if (dirty && !readOnly && !window.confirm(fillOnly ? 'Close without downloading what you filled in?' : 'Close without saving your changes?')) return;
    dropBackup(draftKey);
    onClose();
  }

  // A click on the page can leave the focus on nothing: the shortcuts still work then.
  const keyRef = useRef(onKey);
  useEffect(() => { keyRef.current = onKey; });
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.target === document.body) keyRef.current(e); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const counts = new Map<string, number>();
  for (const f of items) counts.set(f.role, (counts.get(f.role) ?? 0) + 1);
  const bound = cur?.variable_key ? VAR_HELP.find(([k]) => k === cur.variable_key)?.[1] ?? cur.variable_key : null;
  // What a condition or formula can point at: named fields, and radio groups (their answer is the chosen radio's label).
  const refs = Array.from(new Set(items.flatMap((f) => (f.key === cur?.key ? [] : [f.field_key, f.type === 'radio' ? f.group_key : null]).filter((k): k is string => !!k))));
  const cond = cur?.conditions?.all?.[0] ?? null;
  const setCond = (patch: Partial<{ field: string; op: ConditionOp; value: string }> | null, action = cur?.conditions?.action ?? 'show') => {
    if (!cur) return;
    if (!patch) { change(cur.key, { conditions: null }); return; }
    const next = { field: cond?.field ?? refs[0] ?? '', op: cond?.op ?? 'checked', value: cond?.value ?? '', ...patch };
    change(cur.key, { conditions: { action, all: [{ field: next.field, op: next.op, ...(needsValue(next.op) ? { value: next.value } : {}) }] } });
  };
  const canStack = !!stack && !readOnly && !!doc;
  const dropAt = (g: number, from: number, run: number, file: File | null) => { setDropGap(null); if (run >= 0) moveRun(run, g); else if (from) movePage(from, g); else if (file) void addDoc(g, file, file.name); };
  /** Page a document starts on -> which document; only once the packet holds more than one. */
  const runAt = new Map(runs.length > 1 ? runs.map((_, i) => [runSpan(i)[0] + 1, i] as const) : []);
  const overGap = (g: number, on: boolean) => setDropGap((x) => (on ? g : x === g ? null : x));
  const unsigned = roles.filter((r) => r.recipient_type !== 'filler' && !items.some((f) => f.role === r.role && f.type === 'signature'));

  return (
    <div role="dialog" aria-modal="true" aria-label={title} onKeyDown={onKey} tabIndex={-1} className="cz-fe sg" style={{ position: 'fixed', inset: 0, zIndex: 150, display: 'flex', flexDirection: 'column', background: 'var(--sg-ground, #f3f3f4)', color: INK, outline: 0, fontFamily: 'inherit' }}>
      <style>{FE_CSS}</style>
      {signing ? <SignDialog type={signing} onClose={() => setSigning(null)} onDone={(png) => sign(signing, png)} has={items.some((x) => x.type === signing && x.value)} /> : null}
      {adding != null && stack ? <AddDocDialog at={adding} pages={sizes.length} stack={stack} onClose={() => setAdding(null)} onPick={(from, name) => void addDoc(adding, from, name)} /> : null}
      {/* top bar */}
      <div className="cz-fe-top">
        <button type="button" onClick={() => void close()} className="cz-fe-icon" aria-label={autosave ? 'Close (changes save to the draft)' : 'Close'}>←</button>
        <div style={{ minWidth: 0, flex: 1 }}>
          {fillOnly || (onRename && !readOnly)
            ? <input value={fileName} onChange={(e) => setFileName(e.target.value)} onBlur={() => void commitName()} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }} aria-label={fillOnly ? 'Document name (the downloaded file is named this)' : 'Name (click to rename)'} title={fillOnly ? 'Click to rename: the download takes this name' : 'Click to rename'} className="cz-fe-name" />
            : <div style={{ fontSize: '14.5px', fontWeight: 650, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{title.replace(/^Fields · /, '')}</div>}
          <div role="status" aria-live="polite" style={{ fontSize: '12px', color: 'var(--sg-rail-meta, #a6a6ad)' }}>{pages ? `${pages} page${pages === 1 ? '' : 's'} · ` : ''}{items.length} field{items.length === 1 ? '' : 's'}{fillOnly ? ' · type in any box, then Download PDF' : readOnly ? ' · read only' : `${prepare ? ' · click any box on the page to change what it says' : ''}${autosave ? (saving ? ' · saving…' : saveErr ? ` · not saved: ${saveErr}` : dirty ? ' · saving soon' : ' · draft saved') : dirty ? ' · unsaved changes' : prepare ? '' : ' · saved'}`}</div>
        </div>
        <div className="cz-fe-hide-sm" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          <button type="button" style={btn()} onClick={() => setZoom((z) => Math.max(0.5, z / 1.2))} aria-label="Zoom out">−</button>
          <button type="button" style={{ ...btn(), minWidth: '54px' }} onClick={() => setZoom(1)} title="Fit to width">{Math.round(zoom * 100)}%</button>
          <button type="button" style={btn()} onClick={() => setZoom((z) => Math.min(2.5, z * 1.2))} aria-label="Zoom in">+</button>
        </div>
        {!readOnly ? (
          <div className="cz-fe-hide-sm" style={{ display: 'flex', gap: '4px' }}>
            <button type="button" style={btn()} onClick={undo} title="Undo (Ctrl+Z)">Undo</button>
            <button type="button" style={btn()} onClick={redo} title="Redo (Ctrl+Shift+Z)">Redo</button>
          </div>
        ) : null}
        {prepare && !readOnly ? (
          <label className="cz-fe-hide-sm" title="Typing in a box fills every other box with the same label: the address at the top of each page, a name asked more than once" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', whiteSpace: 'nowrap', cursor: 'pointer' }}>
            <input type="checkbox" checked={together} onChange={(e) => setTogether(e.target.checked)} /> Fill matching fields together
          </label>
        ) : null}
        {fillOnly || prepare ? <button type="button" style={{ ...btn(), ...(!bare ? { background: INK, color: 'var(--surface, #fff)', border: `1px solid ${INK}` } : {}) }} className="cz-fe-hide-sm" aria-pressed={!bare} onClick={() => setBare((b) => !b)} title="Outline every field, or hide the outlines to see the page as it will print">Highlight fields</button> : null}
        {!readOnly ? <button type="button" style={{ ...btn(), ...(grid ? { background: INK, color: 'var(--surface, #fff)', border: `1px solid ${INK}` } : {}) }} className="cz-fe-hide-sm" aria-pressed={grid} onClick={() => setGrid((g) => !g)} title="Show an eighth-inch grid and snap fields to it">Grid</button> : null}
        {!readOnly && autoMap ? (
          <button type="button" style={btn(false, mapping || !doc)} disabled={mapping || !doc} title="Read the document and place its signature, date and data fields"
            onClick={() => { if (!items.length || window.confirm(`Replace the ${items.length} field${items.length === 1 ? '' : 's'} here with auto-mapped ones?`)) void runAutoMap(true); }}>
            {mapping ? reading ?? 'Mapping…' : 'Auto-map'}
          </button>
        ) : null}
        {!readOnly && items.length ? (
          <>
            <button type="button" style={btn()} className="cz-fe-hide-sm" onClick={() => clearFields(page)} title={`Remove every field on page ${page}`}>Clear page {page}</button>
            <button type="button" style={btn()} className="cz-fe-hide-sm" onClick={() => clearFields(null)} title="Remove every field on every page">Clear all</button>
          </>
        ) : null}
        {!readOnly && onSaveAsTemplate ? (
          <button type="button" style={btn(false, busy || !items.length)} disabled={busy || !items.length} onClick={() => void saveAsTemplate()} title="Keep this document with these fields as a template, so next time it opens ready">Save as template</button>
        ) : null}
        {fillOnly ? (
          <button type="button" style={{ ...btn(true, busy || !items.length), height: '34px', padding: '0 18px' }} disabled={busy || !items.length} onClick={() => void download()}>{busy ? 'Making the PDF…' : 'Download PDF'}</button>
        ) : prepare && !readOnly ? (
          <>
            {!autosave ? <button type="button" style={btn(false, busy || !dirty)} disabled={busy || !dirty} onClick={() => void save()}>Save draft</button> : null}
            <button type="button" style={{ ...btn(true, busy || saving), height: '34px', padding: '0 18px' }} disabled={busy || saving} onClick={() => void send()}>{busy ? 'Sending…' : 'Send'}</button>
          </>
        ) : !readOnly ? <button type="button" style={{ ...btn(true, busy || !dirty), height: '34px', padding: '0 16px' }} disabled={busy || !dirty} onClick={() => void save()}>{busy ? 'Saving…' : 'Save fields'}</button>
          : <button type="button" style={btn()} onClick={() => void close()}>Done</button>}
      </div>
      {tools.length && !readOnly ? (
        <div className="cz-fe-tools" role="toolbar" aria-label="Fill tools">
          {tools.map((t) => {
            const on = armed === t.type && tool === t.id;
            return (
              <button key={t.id} type="button" className="cz-fe-tool" aria-pressed={on} title={`${t.tip}. Click it, then click the page; hold Shift to place more.`}
                onClick={() => { if (on) disarm(); else { setArmed(t.type); setTool(t.id); } }}>
                <t.icon size={15} strokeWidth={2} aria-hidden />{t.label}
              </button>
            );
          })}
          <span className="cz-fe-tools-tip">{armed && tool ? 'Click the page where it goes. Esc cancels.' : 'Pick a tool, then click the page.'}</span>
        </div>
      ) : null}
      {note || err || armed || (mapped && mapped.n) || askStart || restored || formNote ? (
        <div style={{ padding: '8px 16px 0', display: 'grid', gap: '6px' }}>
          {formNote && formN ? (
            <div role="status" className="cz-fe-note cz-fe-good">
              <span style={{ flex: 1 }}><b>This PDF&apos;s own {formN} fillable field{formN === 1 ? ' is' : 's are'} ready.</b> Type in any box and tick the boxes, then Download PDF. The tools above add text, marks, a date or a signature anywhere else.</span>
              <button type="button" onClick={() => setFormNote(false)} style={{ border: 0, background: 'none', color: 'inherit', cursor: 'pointer', fontSize: '15px' }} aria-label="Dismiss">×</button>
            </div>
          ) : null}
          {restored ? (
            <div role="status" className="cz-fe-note cz-fe-good">
              <span style={{ flex: 1 }}><b>Brought back {restored.length} field{restored.length === 1 ? '' : 's'} from before this page closed or reloaded.</b> {fillOnly ? 'What you typed last time is back.' : autosave ? 'They save to the draft now.' : 'Press Save fields to keep them.'}</span>
              <button type="button" style={btn()} onClick={() => { if (window.confirm(fillOnly ? 'Throw away what you typed last time and start blank?' : 'Throw away what was brought back and show the document as it was last saved?')) discardRestored(); }}>{fillOnly ? 'Start blank' : 'Use the saved version'}</button>
              <button type="button" onClick={() => setRestored(null)} style={{ border: 0, background: 'none', color: 'inherit', cursor: 'pointer', fontSize: '15px' }} aria-label="Dismiss">×</button>
            </div>
          ) : null}
          {askStart ? (
            <div role="status" className="cz-fe-note" style={{ background: 'var(--surface, #fff)', border: `1px solid ${LINE}` }}>
              <span style={{ flex: 1 }}><b>No fields on this document yet.</b> Auto-map places the signatures, dates and record values for you; start blank to place every field yourself.</span>
              <button type="button" style={btn(true, !doc)} disabled={!doc} onClick={() => void runAutoMap(false)}>Auto-map</button>
              <button type="button" style={btn()} onClick={() => setBlank(true)}>Start blank</button>
            </div>
          ) : null}
          {armed ? <div role="status" className="cz-fe-note" style={{ background: 'var(--sg-blue-soft, #eef1ff)', border: `1px solid ${GREEN}` }}><span style={{ flex: 1 }}><b>Click on the page where the {FIELD_META[armed].label.toLowerCase()} goes</b> for {active?.label ?? 'this recipient'}. Hold Shift to place more than one. Esc cancels.</span><button type="button" style={btn()} onClick={disarm}>Cancel</button></div> : null}
          {note ? <div className="cz-fe-note cz-fe-warn">{note}</div> : null}
          {err ? <div role="alert" className="cz-fe-note cz-fe-bad">{err}</div> : null}
          {mapped && mapped.n ? (
            <div role="status" className="cz-fe-note cz-fe-good">
              <span style={{ flex: 1 }}><b>{mapped.n} field{mapped.n === 1 ? '' : 's'} mapped automatically</b>: {mapped.signOnly ? 'this form is already filled in, so only its signatures, initials and dates were placed.' : `${mapped.signers} to sign or date, ${mapped.bound} filled from the record.`} Check each page, adjust anything that is off, then save.</span>
              <button type="button" onClick={() => setMapped(null)} style={{ border: 0, background: 'none', color: 'inherit', cursor: 'pointer', fontSize: '15px' }} aria-label="Dismiss">×</button>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="cz-fe-body">
        {/* page rail */}
        <nav className="cz-fe-rail" aria-label="Pages">
          {canStack ? <Gap g={0} over={dropGap === 0} onAdd={() => setAdding(0)} onOver={(on) => overGap(0, on)} onDrop={(from, run, file) => dropAt(0, from, run, file)} /> : null}
          {sizes.map((_, i) => {
            const n = i + 1;
            const k = items.filter((f) => f.page === n);
            return (
              <React.Fragment key={n}>
                {canStack && runAt.has(n) ? (
                  <div className="cz-fe-doc" draggable title={`${runs[runAt.get(n)!].name} · ${runs[runAt.get(n)!].pages} page${runs[runAt.get(n)!].pages === 1 ? '' : 's'}. Drag onto a gap to move the whole document.`}
                    onDragStart={(e) => { e.dataTransfer.setData('application/x-clozr-doc', String(runAt.get(n))); e.dataTransfer.effectAllowed = 'move'; }}>
                    <span>{runs[runAt.get(n)!].name}</span>
                    <button type="button" aria-label={`Remove ${runs[runAt.get(n)!].name}`} title="Remove this document" onClick={() => removeRun(runAt.get(n)!)}>×</button>
                  </div>
                ) : null}
                <div className="cz-fe-thumb-wrap">
              <button type="button" draggable={canStack} onDragStart={(e) => { e.dataTransfer.setData('application/x-clozr-page', String(n)); e.dataTransfer.effectAllowed = 'move'; }} onClick={() => goToPage(n)} className={`cz-fe-thumb${page === n ? ' is-on' : ''}`} aria-label={`Page ${n}`}>
                    <span className="cz-fe-thumb-n">{n}</span>
                    <span style={{ display: 'flex', gap: '2px', flexWrap: 'wrap', justifyContent: 'center' }}>
                      {roles.map((r) => { const c = k.filter((f) => f.role === r.role).length; return c ? <span key={r.role} title={`${r.label}: ${c}`} style={{ minWidth: '14px', height: '14px', borderRadius: '7px', padding: '0 3px', background: colorOf(r.role), color: '#fff', fontSize: '11px', lineHeight: '14px', fontWeight: 700 }}>{c}</span> : null; })}
                    </span>
                  </button>
                  {canStack && sizes.length > 1 ? <button type="button" className="cz-fe-thumb-x" aria-label={`Remove page ${n}`} title="Remove this page" onClick={() => removePage(n)}>×</button> : null}
                </div>
                {canStack ? <Gap g={n} over={dropGap === n} onAdd={() => setAdding(n)} onOver={(on) => overGap(n, on)} onDrop={(from, run, file) => dropAt(n, from, run, file)} /> : null}
              </React.Fragment>
            );
          })}
        </nav>

        {/* the pages */}
        <div ref={(el) => { scroller.current = el; paneRef(el); }} onScroll={onScroll} onPointerDown={() => setSelected(null)} className="cz-fe-canvas">
          {pdfError ? <div className="cz-fe-empty" style={{ color: 'var(--tx-red, #b91c1c)' }}>Could not open the PDF: {pdfError}</div>
            : !sourceUrl ? <div className="cz-fe-empty">No PDF on this document yet.</div>
            : !doc || paneWidth <= 0 ? <div className="cz-fe-empty">{loading ? 'Opening the PDF…' : 'Opening…'}</div>
            : sizes.map((_, i) => {
              const n = i + 1;
              const ph = phOf(n);
              return (
                <div key={n} className="cz-fe-page" ref={(el) => { if (el) pageEls.current.set(n, el); else pageEls.current.delete(n); }} style={{ position: 'relative', width: `${pw}px`, height: `${ph}px`, margin: '0 auto 22px', background: '#fff', boxShadow: '0 1px 3px rgba(15,23,42,.08), 0 10px 30px -12px rgba(15,23,42,.25)', borderRadius: '2px' }}>
                  <PdfPageCanvas doc={doc} page={n} width={pw} height={ph} />
                  <div onDragOver={(e) => { if (!readOnly) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }} onDrop={onDrop(n)} onClick={placeAt(n)}
                    onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); hover.current = { page: n, x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }; }}
                    onPointerLeave={() => { hover.current = null; }}
                    style={{ position: 'absolute', inset: 0, cursor: armed ? 'crosshair' : undefined, ...(grid ? { backgroundImage: 'linear-gradient(to right, rgba(31,63,255,.12) 1px, transparent 1px), linear-gradient(to bottom, rgba(31,63,255,.12) 1px, transparent 1px)', backgroundSize: `${(GRID_PT * pw) / (sizes[n - 1]?.width ?? 612)}px ${(GRID_PT * pw) / (sizes[n - 1]?.width ?? 612)}px` } : {}) }}>
                    {items.filter((f) => f.page === n).map((f) => {
                      const c = colorOf(f.role);
                      const on = isPicked(f.key);
                      const solo = f.key === selected && !also.length;
                      const text = f.label || (f.variable_key ? VAR_HELP.find(([k]) => k === f.variable_key)?.[1] ?? f.variable_key : FIELD_META[f.type].label);
                      return (
                        <div key={f.key} data-fk={f.key} onPointerDown={(e) => startDrag(e, f, 'move')} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag}
                          title={`${roleOf(f.role)?.label ?? f.role} · ${FIELD_META[f.type].label}${f.variable_key ? ' · from the record' : ''}${f.required ? ' · required' : ''}`}
                          style={{ position: 'absolute', left: `${f.x * pw}px`, top: `${f.y * ph}px`, width: `${f.w * pw}px`, height: `${f.h * ph}px`, boxSizing: 'border-box',
                            border: `${on ? 2 : 1.5}px ${f.variable_key ? 'dashed' : 'solid'} ${bare && !on ? 'transparent' : c}`, background: bare && !on ? (onWidget(f) ? '#fff' : 'transparent') : `color-mix(in srgb, ${c} ${on ? 20 : 10}%, white)`, borderRadius: '4px', cursor: readOnly ? 'default' : 'move', touchAction: 'none',
                            display: 'flex', alignItems: 'center', gap: '3px', overflow: 'visible', fontSize: `${Math.max(8, Math.min(12, f.h * ph * 0.55))}px`, color: PDF_INK, fontWeight: 650, padding: '0 4px', whiteSpace: 'nowrap', userSelect: 'none',
                            boxShadow: on ? '0 0 0 2px #fff, 0 0 0 4px #1f3fff' : bare ? (onWidget(f) ? '0 0 0 2px #fff' : 'none') : '0 0 0 1px #fff', zIndex: on ? 3 : 2 }}>
                          {prepare && !readOnly && canType(f.type)
                            ? <FillBox f={f} ph={ph} pt={pw / (sizes[n - 1]?.width ?? 612)} color={c} value={f.type === 'formula' ? sums.get(f.key) ?? f.value ?? '' : f.value ?? ''} hint={text}
                                onFocus={() => setSelected(f.key)} onChange={(v) => setValue(f, v)} onSign={fillOnly ? () => { setSelected(f.key); setSigning(f.type); } : undefined} focus={f.key === justAdded && f.type !== 'checkbox'} />
                            : f.type === 'checkbox' || f.type === 'radio' ? null
                            : <><FieldIcon type={f.type} size={Math.max(9, Math.min(12, f.h * ph * 0.55))} /><span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{prepare && FIELD_META[f.type].signs ? signsLabel(roleOf(f.role)?.label ?? f.role, f.type) : text}{f.required && !f.variable_key ? ' *' : ''}</span></>}
                          {solo && prepare && !readOnly && canType(f.type) ? (
                            <span onPointerDown={(e) => startDrag(e, f, 'move')} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label="Move" title="Drag to move"
                              style={{ position: 'absolute', left: '-6px', top: '-6px', width: '11px', height: '11px', background: c, border: '2px solid var(--surface, #fff)', borderRadius: '3px', cursor: 'move', touchAction: 'none' }} />
                          ) : null}
                          {solo && !readOnly ? (
                            <>
                              {/* Pull the right edge for width, the bottom edge for height, the corner for both. */}
                              <span onPointerDown={(e) => startDrag(e, f, 'resize-x')} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label="Resize width" title="Drag to change the width"
                                style={{ position: 'absolute', right: '-5px', top: '50%', transform: 'translateY(-50%)', width: '9px', height: 'max(14px, 60%)', background: 'var(--surface, #fff)', border: `2px solid ${c}`, borderRadius: '4px', cursor: 'ew-resize', touchAction: 'none' }} />
                              <span onPointerDown={(e) => startDrag(e, f, 'resize-y')} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label="Resize height" title="Drag to change the height"
                                style={{ position: 'absolute', bottom: '-5px', left: '50%', transform: 'translateX(-50%)', height: '9px', width: 'max(14px, 30%)', background: 'var(--surface, #fff)', border: `2px solid ${c}`, borderRadius: '4px', cursor: 'ns-resize', touchAction: 'none' }} />
                              <span onPointerDown={(e) => startDrag(e, f, 'resize')} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} aria-label="Resize" title="Drag to resize"
                                style={{ position: 'absolute', right: '-8px', bottom: '-8px', width: '15px', height: '15px', background: 'var(--surface, #fff)', border: `2px solid ${c}`, borderRadius: '4px', cursor: 'nwse-resize', touchAction: 'none' }} />
                            </>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                  <span style={{ position: 'absolute', right: 0, bottom: '-18px', fontSize: '11px', color: 'var(--meta, #71717a)' }}>{n} / {pages}</span>
                </div>
              );
            })}
        </div>

        {/* right panel: recipients, fields, the selected field */}
        <aside className="cz-fe-side" data-open={cur ? '1' : '0'}>
          <span style={{ ...label, marginTop: 0 }}>Recipients</span>
          <div style={{ display: 'grid', gap: '6px' }}>
            {roles.map((r) => {
              const c = colorOf(r.role);
              const on = activeRole === r.role;
              return (
                <button key={r.role} type="button" onClick={() => setActiveRole(r.role)} disabled={readOnly}
                  style={{ display: 'flex', alignItems: 'center', gap: '9px', padding: '8px 10px', borderRadius: '10px', cursor: readOnly ? 'default' : 'pointer', textAlign: 'left', fontSize: '12.5px', fontFamily: 'inherit', color: INK,
                    border: `1.5px solid ${on ? c : LINE}`, background: on ? `${c}12` : 'var(--surface, #fff)', boxShadow: on ? `0 0 0 3px ${c}1f` : 'none' }}>
                  <span style={{ width: '24px', height: '24px', borderRadius: '50%', background: c, color: 'var(--on-dark, #fff)', display: 'grid', placeItems: 'center', fontSize: '11px', fontWeight: 700, flexShrink: 0 }}>{(r.label || r.role).trim().charAt(0).toUpperCase()}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <span style={{ display: 'block', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.label}</span>
                    <span style={{ display: 'block', fontSize: '11px', color: MUTED }}>{r.recipient_type === 'filler' ? 'Fills in fields' : 'Signs'} · {counts.get(r.role) ?? 0} field{(counts.get(r.role) ?? 0) === 1 ? '' : 's'}</span>
                  </span>
                </button>
              );
            })}
          </div>
          {unsigned.length && !readOnly ? <div className="cz-fe-note cz-fe-warn" style={{ marginTop: '8px' }}>{unsigned.map((r) => r.label).join(', ')} {unsigned.length === 1 ? 'has' : 'have'} no signature field yet.</div> : null}

          {!readOnly ? (
            <>
              <span style={label}>Fields for <strong style={{ color: INK }}>{active?.label ?? 'nobody yet'}</strong></span>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                {FIELD_TYPES.map((t) => {
                  const allowed = fieldAllowedFor(t, active?.recipient_type);
                  return (
                    <div key={t} role="button" tabIndex={0} draggable={allowed}
                      onDragStart={(e) => { e.dataTransfer.setData('application/x-clozr-field', t); e.dataTransfer.effectAllowed = 'copy'; }}
                      onClick={() => { if (allowed) { setTool(null); setArmed((a) => (a === t ? null : t)); } }}
                      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); add(t, { x: 0.5, y: 0.35 }); } }}
                      aria-pressed={armed === t}
                      title={allowed ? 'Drag onto the page, or click it and then click the spot. Enter drops it on the page in view.' : 'A form filler does not sign'}
                      className="cz-fe-tile" style={{ cursor: allowed ? 'grab' : 'not-allowed', opacity: allowed ? 1 : 0.4, ...(armed === t ? { borderColor: GREEN, background: 'var(--sg-blue-soft, #eef1ff)', boxShadow: `0 0 0 2px ${GREEN}` } : {}) }}>
                      <FieldIcon type={t} size={14} />{FIELD_META[t].label}
                    </div>
                  );
                })}
              </div>
            </>
          ) : null}

            {cur && also.length ? (
              <>
                <span style={label}>{also.length + 1} fields selected</span>
                <p style={{ fontSize: '12px', color: MUTED, lineHeight: 1.5, margin: '0 0 8px' }}>Drag one to move them all. Arrow keys nudge them. Shift-click a field to add it or take it out.</p>
                {!readOnly ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    <button type="button" style={btn()} onClick={duplicate} title="Ctrl+D">Duplicate</button>
                    <button type="button" style={btn()} onClick={() => { copy(); }} title="Ctrl+C, then Ctrl+V where you want them">Copy</button>
                    <button type="button" onClick={() => remove(cur.key)} style={{ ...btn(), color: 'var(--tx-red, #b91c1c)', borderColor: 'var(--tint-red-2, #fecaca)' }}>Delete {also.length + 1}</button>
                  </div>
                ) : null}
              </>
            ) : cur ? (
              <>
                <span style={label}>Selected · {FIELD_META[cur.type].label}</span>
                {!readOnly ? (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginBottom: '10px' }}>
                    <button type="button" style={btn()} onClick={duplicate} title="Ctrl+D. Or hold Alt and drag the field to pull a copy off.">Duplicate</button>
                    <button type="button" style={btn()} onClick={() => { copy(); }} title="Ctrl+C, then Ctrl+V with the pointer where you want it. Works across documents.">Copy</button>
                    {pages > 1 ? <button type="button" style={btn()} onClick={() => copyToPages(cur)} title="The same box in the same spot on other pages: all of them, or a range like 2-5, 8">Copy to pages…</button> : null}
                  </div>
                ) : null}
                <div style={{ display: 'grid', gap: '8px', fontSize: '12.5px' }}>
                  <label>Recipient
                    <select value={cur.role} disabled={readOnly} onChange={(e) => {
                      const r = roleOf(e.target.value);
                      if (!fieldAllowedFor(cur.type, r?.recipient_type)) { setErr(`${r?.label ?? 'That recipient'} only fills in fields.`); return; }
                      change(cur.key, { role: e.target.value });
                    }} style={input}>
                      {roles.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
                      {!roleOf(cur.role) ? <option value={cur.role}>{cur.role} (not on this document)</option> : null}
                    </select>
                  </label>
                  <label>Label (what the signer sees)
                    <input value={cur.label ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { label: e.target.value })} placeholder={FIELD_META[cur.type].label} style={input} />
                  </label>
                  {twinCount(cur) ? <div style={{ fontSize: '11.5px', color: MUTED }}>{twinCount(cur)} other field{twinCount(cur) === 1 ? ' has' : 's have'} this label. Type in one before sending and they all fill. Give repeated blanks the same label to link them.</div> : null}
                  {!FIELD_META[cur.type].signs && !['radio', 'attachment', 'formula'].includes(cur.type) ? (
                    <label>Fill from the record
                      <select value={cur.variable_key ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { variable_key: e.target.value || null, read_only: !!e.target.value })} style={input}>
                        <option value="">Nothing. The recipient types it</option>
                        {VAR_HELP.map(([k, d]) => <option key={k} value={k}>{d} ({k})</option>)}
                      </select>
                    </label>
                  ) : null}
                  {bound ? <div style={{ fontSize: '11.5px', color: MUTED }}>Filled from {bound} when the contract is created, and locked. If the record has no value, the recipient types it.</div> : null}
                  {(!FIELD_META[cur.type].signs || cur.type === 'date_signed') && cur.type !== 'checkbox' && cur.type !== 'radio' && cur.type !== 'attachment' ? (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 92px', gap: '8px' }}>
                      <label>Font
                        <select value={cur.font_family ?? 'auto'} disabled={readOnly} onChange={(e) => change(cur.key, { font_family: e.target.value === 'auto' ? null : e.target.value as FontFamily })} style={input}>
                          {FONT_FAMILIES.map((ff) => <option key={ff} value={ff}>{ff === 'auto' ? 'Match document' : ff === 'helvetica' ? 'Helvetica / Arial' : ff === 'times' ? 'Times' : 'Courier'}</option>)}
                        </select>
                      </label>
                      <label>Size
                        <select value={cur.font_size ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { font_size: e.target.value ? Number(e.target.value) : null })} style={input}>
                          <option value="">{DEFAULT_FONT_PT} pt</option>
                          {[7, 8, 9, 11, 12, 14, 16, 18, 20, 24].map((n) => <option key={n} value={n}>{n} pt</option>)}
                        </select>
                      </label>
                    </div>
                  ) : null}
                  {cur.type !== 'date_signed' && cur.type !== 'formula' ? (
                    <label style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                      <input type="checkbox" checked={!!cur.required} disabled={readOnly || !!cur.variable_key} onChange={(e) => change(cur.key, { required: e.target.checked })} /> Required
                    </label>
                  ) : <div style={{ fontSize: '11.5px', color: MUTED }}>Stamped with the date they sign.</div>}
                  {cur.type === 'checkbox' || cur.type === 'radio' ? (
                    <label>Mark when ticked
                      <select value={cur.validation?.mark ?? 'check'} disabled={readOnly} onChange={(e) => change(cur.key, { validation: { ...cur.validation, mark: e.target.value as Mark } })} style={input}>
                        <option value="check">Check ✓</option>
                        <option value="x">Cross ✕</option>
                        <option value="dot">Dot ●</option>
                      </select>
                    </label>
                  ) : null}
                  {cur.type === 'date' || cur.type === 'date_signed' ? (
                    <label>Date format
                      <select value={cur.validation?.dateFormat ?? 'MM/DD/YYYY'} disabled={readOnly} onChange={(e) => change(cur.key, { validation: { ...cur.validation, dateFormat: e.target.value as DateFormat } })} style={input}>
                        {DATE_FORMATS.map((d) => <option key={d} value={d}>{formatDay(signingDay(), d)}</option>)}
                      </select>
                    </label>
                  ) : null}
                  {cur.type === 'dropdown' ? (
                    <label>Options, one per line
                      <textarea value={(cur.options ?? []).join('\n')} disabled={readOnly} rows={4} onChange={(e) => change(cur.key, { options: e.target.value.split('\n') })} style={{ ...input, height: 'auto', padding: '6px 8px', resize: 'vertical' }} />
                    </label>
                  ) : null}
                  {cur.type === 'number' || cur.type === 'currency' ? (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                      <label>Min<input value={cur.validation?.min ?? ''} disabled={readOnly} inputMode="decimal" onChange={(e) => change(cur.key, { validation: { ...cur.validation, min: e.target.value === '' ? null : Number(e.target.value) } })} style={input} /></label>
                      <label>Max<input value={cur.validation?.max ?? ''} disabled={readOnly} inputMode="decimal" onChange={(e) => change(cur.key, { validation: { ...cur.validation, max: e.target.value === '' ? null : Number(e.target.value) } })} style={input} /></label>
                    </div>
                  ) : null}
                  {cur.type === 'text' ? (
                    <label>Max length<input value={cur.validation?.maxLength ?? ''} disabled={readOnly} inputMode="numeric" onChange={(e) => change(cur.key, { validation: { ...cur.validation, maxLength: e.target.value === '' ? null : Number(e.target.value) } })} style={input} /></label>
                  ) : null}
                  {cur.type === 'radio' || cur.type === 'checkbox' ? (
                    <label>{cur.type === 'radio' ? 'Question (radios with the same one: pick one)' : 'Group (optional, for "tick at least / at most")'}
                      <input value={cur.group_key ?? ''} disabled={readOnly} list="cz-fe-groups" onChange={(e) => change(cur.key, { group_key: e.target.value || null })} placeholder="payment_method" style={input} />
                      <datalist id="cz-fe-groups">{Array.from(new Set(items.filter((f) => f.type === cur.type && f.group_key).map((f) => f.group_key as string))).map((g) => <option key={g} value={g} />)}</datalist>
                    </label>
                  ) : null}
                  {cur.type === 'radio' ? <div style={{ fontSize: '11.5px', color: MUTED }}>The label is the answer this radio gives (Wise, PayPal…); conditions and formulas read it under the question name.</div> : null}
                  {cur.type === 'checkbox' && cur.group_key ? (
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px' }}>
                      <label>Tick at least<input value={cur.validation?.minChecked ?? ''} disabled={readOnly} inputMode="numeric" onChange={(e) => change(cur.key, { validation: { ...cur.validation, minChecked: e.target.value === '' ? null : Number(e.target.value) } })} style={input} /></label>
                      <label>At most<input value={cur.validation?.maxChecked ?? ''} disabled={readOnly} inputMode="numeric" onChange={(e) => change(cur.key, { validation: { ...cur.validation, maxChecked: e.target.value === '' ? null : Number(e.target.value) } })} style={input} /></label>
                    </div>
                  ) : null}
                  {!FIELD_META[cur.type].signs && cur.type !== 'radio' ? (
                    <label>Field name (for conditions and formulas)
                      <input value={cur.field_key ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { field_key: e.target.value.replace(/[^a-z0-9_.]/gi, '_') || null })} placeholder="gross_fee" style={input} />
                    </label>
                  ) : null}
                  {cur.type === 'formula' ? (
                    <label>Formula
                      <input value={cur.formula ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { formula: e.target.value || null })} placeholder="round({gross} * {pct} / 100, 2)" style={input} />
                      <span style={{ display: 'block', fontSize: '11px', color: MUTED, marginTop: '4px' }}>
                        + − × ÷ ( ), round(x, n), min, max, over {refs.length ? refs.map((r) => `{${r}}`).join(' ') : 'other fields once they have a name'}.
                      </span>
                    </label>
                  ) : null}
                  {cur.type === 'text' ? (
                    <label>Must match (regex, optional)
                      <input value={cur.validation?.pattern ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { validation: { ...cur.validation, pattern: e.target.value || null } })} placeholder="\d{5}" style={input} />
                    </label>
                  ) : null}
                  {cur.type !== 'date_signed' && refs.length ? (
                    <div style={{ display: 'grid', gap: '6px', paddingTop: '4px', borderTop: `1px solid ${LINE}` }}>
                      <label style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                        <input type="checkbox" checked={!!cond} disabled={readOnly} onChange={(e) => setCond(e.target.checked ? {} : null)} />
                        Only {cur.conditions?.action === 'require' ? 'require' : 'show'} it when…
                      </label>
                      {cond ? (
                        <>
                          <select value={cur.conditions?.action ?? 'show'} disabled={readOnly} onChange={(e) => setCond({}, e.target.value as 'show' | 'require')} style={input}>
                            <option value="show">Show it (hidden and blank otherwise)</option>
                            <option value="require">Require it (optional otherwise)</option>
                          </select>
                          <select value={cond.field} disabled={readOnly} onChange={(e) => setCond({ field: e.target.value })} style={input}>
                            {refs.map((r) => <option key={r} value={r}>{r}</option>)}
                            {!refs.includes(cond.field) ? <option value={cond.field}>{cond.field || 'pick a field'}</option> : null}
                          </select>
                          <select value={cond.op} disabled={readOnly} onChange={(e) => setCond({ op: e.target.value as ConditionOp })} style={input}>
                            {OPS.map(([op, t]) => <option key={op} value={op}>{t}</option>)}
                          </select>
                          {needsValue(cond.op) ? <input value={String(cond.value ?? '')} disabled={readOnly} onChange={(e) => setCond({ value: e.target.value })} placeholder="value" style={input} /> : null}
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {!FIELD_META[cur.type].signs && !cur.variable_key && !['checkbox', 'radio', 'attachment', 'formula'].includes(cur.type) ? (
                    <label>Default value<input value={cur.default_value ?? ''} disabled={readOnly} onChange={(e) => change(cur.key, { default_value: e.target.value || null })} style={input} /></label>
                  ) : null}
                  {!readOnly ? <button type="button" onClick={() => remove(cur.key)} style={{ ...btn(), color: 'var(--tx-red, #b91c1c)', borderColor: 'var(--tint-red-2, #fecaca)', justifySelf: 'start' }}>Delete field</button> : null}
                </div>
              </>
            ) : (
              <>
                <p style={{ fontSize: '12px', color: MUTED, lineHeight: 1.5, marginTop: '14px' }}>
                  {readOnly ? 'Fields can only be moved while the contract is a draft.' : 'Pick who a field is for, then drag it onto the page. Click a field to change it; arrow keys nudge it, Delete removes it. Ctrl+C and Ctrl+V copy and paste a field (it lands under the pointer), Ctrl+D duplicates it, Alt-drag pulls a copy off, Shift-click selects several, Ctrl+Z undoes.'}
                </p>
                {/* Mapping: every field that can fill itself, and where it fills from, in one place. */}
                {items.some((f) => !FIELD_META[f.type].signs && !['radio', 'attachment', 'formula', 'checkbox'].includes(f.type)) ? (
                  <section aria-label="Mapping" style={{ display: 'grid', gap: '6px', marginTop: '14px', borderTop: '1.5px solid var(--sg-rule, #0b0b0c)', paddingTop: '10px' }}>
                    <span style={label}>Mapping · fills from Clozr</span>
                    {items.filter((f) => !FIELD_META[f.type].signs && !['radio', 'attachment', 'formula', 'checkbox'].includes(f.type)).map((f) => (
                      <div key={f.key} style={{ display: 'grid', gap: '4px', fontSize: '12.5px', paddingTop: '6px', borderTop: '1px solid var(--sg-hair, #e3e3e7)' }}>
                        <button type="button" onClick={() => setSelected(f.key)} style={{ border: 0, background: 'none', padding: 0, textAlign: 'left', font: 'inherit', fontWeight: 700, cursor: 'pointer', color: 'inherit' }}>
                          {f.label || FIELD_META[f.type].label} <span style={{ color: MUTED, fontWeight: 500 }}>· page {f.page} · {roleOf(f.role)?.label ?? f.role}</span>
                        </button>
                        <select aria-label={`Fill ${f.label || FIELD_META[f.type].label} from`} value={f.variable_key ?? ''} disabled={readOnly}
                          onChange={(e) => change(f.key, { variable_key: e.target.value || null, read_only: !!e.target.value })} style={input}>
                          <option value="">{roleOf(f.role)?.label ?? 'The recipient'} types it</option>
                          {VAR_HELP.map(([k, d]) => <option key={k} value={k}>{d}</option>)}
                        </select>
                      </div>
                    ))}
                  </section>
                ) : null}
              </>
            )}
        </aside>
      </div>
    </div>
  );
}

const FE_CSS = `
.cz-fe-top{height:58px;flex:none;display:flex;align-items:center;gap:10px;padding:0 16px;background:var(--sg-rail, #0b0b0c);color:var(--sg-rail-ink, #f4f4f5)}
.cz-fe-icon{width:34px;height:34px;border-radius:8px;border:1.5px solid rgba(255,255,255,.25);background:transparent;cursor:pointer;font-size:16px;color:var(--sg-rail-ink, #fff);flex:none}
.cz-fe-note{display:flex;align-items:center;gap:10px;font-size:12.5px;border-radius:9px;padding:8px 11px;line-height:1.45}
.cz-fe-good{color:var(--sg-ink, #0b0b0c);background:var(--sg-blue-soft, #eef1ff);border:1px solid var(--sg-blue-line, #b9c4ff)}
.cz-fe-warn{color:var(--sg-ink, #0b0b0c);background:var(--sg-warn-soft, #fff3e6);border:1px solid var(--sg-warn, #a14a05)}
.cz-fe-bad{color:var(--sg-bad, #b8222a);background:var(--sg-bad-soft, #fdecec);border:1px solid var(--sg-bad, #b8222a)}
.cz-fe-body{flex:1;min-height:0;display:grid;grid-template-columns:88px minmax(0,1fr) 300px}
.cz-fe-thumb-wrap{position:relative;display:grid}
.cz-fe-thumb-x{position:absolute;top:-5px;right:-5px;width:18px;height:18px;border-radius:9px;border:1px solid ${LINE};background:var(--surface, #fff);color:#b42318;font-size:13px;line-height:1;cursor:pointer;display:none;padding:0}
.cz-fe-thumb-wrap:hover .cz-fe-thumb-x,.cz-fe-thumb-x:focus-visible{display:block}
.cz-fe-gap{border:1px dashed transparent;border-radius:6px;background:transparent;color:${MUTED};font:inherit;font-size:11px;font-weight:650;padding:2px 0;cursor:pointer;opacity:.55}
.cz-fe-gap:hover,.cz-fe-gap:focus-visible,.cz-fe-gap.is-over{opacity:1;border-color:#1f3fff;color:#1f3fff;background:#eef1ff}
.cz-fe-tpl{text-align:left;padding:8px 10px;border:1px solid ${LINE};border-radius:8px;background:transparent;color:inherit;font:inherit;font-size:13px;cursor:pointer}
.cz-fe-tpl:hover{border-color:#1f3fff;background:#eef1ff}
.cz-fe-doc{display:flex;align-items:center;gap:2px;padding:3px 4px;border-radius:6px;background:${INK};color:#fff;font-size:10.5px;font-weight:650;cursor:grab;min-width:0}
.cz-fe-doc span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cz-fe-doc button{border:0;background:none;color:inherit;cursor:pointer;font-size:12px;line-height:1;padding:0 1px;opacity:.7}
.cz-fe-doc button:hover{opacity:1}
.cz-fe-rail{overflow:auto;padding:12px 10px;background:var(--surface, #fff);border-right:1px solid ${LINE};display:grid;align-content:start;gap:8px}
.cz-fe-thumb{display:grid;gap:5px;justify-items:center;padding:10px 4px 8px;border:1px solid ${LINE};border-radius:8px;background:var(--canvas, #fafafa);cursor:pointer;font-family:inherit}
.cz-fe-thumb.is-on{border-color:${INK};background:var(--surface, #fff);box-shadow:0 0 0 2px ${INK}14}
.cz-fe-thumb-n{width:34px;height:44px;border-radius:3px;background:var(--surface, #fff);border:1px solid ${LINE};display:grid;place-items:center;font-size:12px;font-weight:650;color:${MUTED}}
.cz-fe-canvas{overflow:auto;padding:24px 24px 40px;min-width:0}
.cz-fe-empty{padding:40px;text-align:center;font-size:13px;color:${MUTED}}
.cz-fe-side{overflow:auto;padding:16px 14px;background:var(--surface, #fff);border-left:1px solid ${LINE}}
.cz-fe-page{color-scheme:light}
.cz-fe-page :focus-visible{outline:2px solid #1f3fff;outline-offset:0}
.cz-fe-page :is(input,textarea)::placeholder{color:#52525b;opacity:1}
.cz-fe-page option{background:#fff;color:#18181b}
.cz-fe-tile{display:flex;align-items:center;gap:8px;height:38px;padding:0 8px;border:1px solid ${LINE};border-radius:8px;background:var(--surface, #fff);font-size:12.5px;font-weight:550;color:${INK};user-select:none}
.cz-fe-tile:hover{background:var(--canvas, #fafafa)}
.cz-fe-tools{flex:none;display:flex;align-items:center;gap:6px;padding:8px 16px;background:var(--surface, #fff);border-bottom:1px solid ${LINE};overflow-x:auto}
.cz-fe-tool{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 11px;border:1px solid ${LINE};border-radius:8px;background:var(--surface, #fff);color:${INK};font:inherit;font-size:12.5px;font-weight:600;cursor:pointer;white-space:nowrap;flex:none;touch-action:manipulation}
.cz-fe-tool:hover{background:var(--canvas, #fafafa)}
.cz-fe-tool[aria-pressed="true"]{border-color:#1f3fff;background:var(--sg-blue-soft, #eef1ff);box-shadow:0 0 0 2px #1f3fff}
.cz-fe-tool:focus-visible{outline:2px solid #1f3fff;outline-offset:2px}
.cz-fe-tools-tip{font-size:12px;color:${MUTED};margin-left:6px;white-space:nowrap}
@media (max-width: 1000px){.cz-fe-body{grid-template-columns:minmax(0,1fr) 280px}.cz-fe-rail{display:none}}
@media (max-width: 760px){
  .cz-fe-body{display:flex;flex-direction:column}
  .cz-fe-side{order:-1;max-height:34vh;border-left:0;border-bottom:1px solid ${LINE}}
  .cz-fe-canvas{padding:14px 10px 30px}
  .cz-fe-hide-sm{display:none !important}
  .cz-fe-top{padding:0 10px;gap:8px}
}.cz-fe-name{width:100%;font:inherit;font-size:14.5px;font-weight:650;color:inherit;background:transparent;border:1px solid transparent;border-radius:6px;padding:1px 6px;margin-left:-7px;text-overflow:ellipsis}
.cz-fe-name:hover{border-color:rgba(255,255,255,.3)}
.cz-fe-name:focus{border-color:#8fa2ff;outline:0;background:rgba(255,255,255,.08)}
`;
