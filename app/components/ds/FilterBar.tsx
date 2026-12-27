// The filter kit every list screen shares (app/DESIGN.md §7), so People, Buyers,
// Talkr and Lane filter the same way:
//
//   CommandBar   one compact bar: the primary input, two or three of the most
//                used filters, the Filters toggle and the one primary action.
//   ChipRow      the most used toggles as chips, then every active filter as a
//                removable chip (ActiveChips) with Clear.
//   FilterPanel  every other filter, folded away behind FiltersButton, whose
//                badge counts what is on inside it.
//   SegCounts    All / segment counts over the results.
//   FindInput    search within the results.
//   SortHeader   a sortable column head with aria-sort.
//
// Styles: the `ds-fb-*` block in ds.css. Values come from tokens.css.
'use client';

import React from 'react';
import { Filter, Search, X } from 'lucide-react';

/** The bar at the top of a list screen. Wraps on a phone; nothing is drawn past the edge. */
export function CommandBar({ label, children, onSubmit }: { label: string; children: React.ReactNode; onSubmit?: () => void }) {
  return (
    <form role="search" aria-label={label} className="ds-fb-bar"
      onSubmit={(e) => { e.preventDefault(); onSubmit?.(); }}>
      {children}
    </form>
  );
}

/** The primary input inside the bar: a search field with its icon. The label is read, not shown (the bar's role names it). */
export function BarInput({ label, value, onChange, placeholder, autoFocus, inputRef }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; autoFocus?: boolean; inputRef?: React.Ref<HTMLInputElement>;
}) {
  return (
    <label className="ds-fb-input">
      <Search aria-hidden size={15} />
      <span className="ds-sr">{label}</span>
      <input ref={inputRef} type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        autoFocus={autoFocus} autoComplete="off" spellCheck={false} />
    </label>
  );
}

/** A compact labelled select for one of the bar's two or three main filters. */
export function BarSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (v: T) => void;
}) {
  return (
    <label className="ds-fb-select" title={`${label}: ${options.find((o) => o.value === value)?.label ?? ''}`}>
      <span className="ds-fb-select__label">{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value as T)}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

/** Opens and closes the fold-out panel. The badge counts the filters on inside it. */
export function FiltersButton({ open, count, controls, onToggle }: { open: boolean; count: number; controls: string; onToggle: () => void }) {
  return (
    <button type="button" className="ds-fb-filters" aria-expanded={open} aria-controls={controls} onClick={onToggle}
      aria-label={count ? `Filters, ${count} on` : 'Filters'}>
      <Filter aria-hidden size={14} />
      <span>Filters</span>
      {count ? <span className="ds-fb-count" aria-hidden>{count}</span> : null}
    </button>
  );
}

/** The fold-out panel under the bar. Groups lay out in a grid. Esc or Done closes it and, when focus was inside, hands it back to the Filters button. */
export function FilterPanel({ id, open, children, onDone, onReset, doneLabel = 'Done' }: { id: string; open: boolean; children: React.ReactNode; onDone: () => void; onReset?: () => void; doneLabel?: string }) {
  const ref = React.useRef<HTMLDivElement>(null);
  const close = () => {
    const inside = !!ref.current?.contains(document.activeElement);
    onDone();
    if (inside) document.querySelector<HTMLElement>(`[aria-controls="${CSS.escape(id)}"]`)?.focus();
  };
  return (
    <div ref={ref} id={id} className="ds-fb-panel" hidden={!open} role="region" aria-label="More filters"
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } }}>
      <div className="ds-fb-panel__grid">{children}</div>
      <div className="ds-fb-panel__foot">
        {onReset ? <button type="button" className="ds-fb-link" onClick={onReset}>Reset Filters</button> : null}
        <button type="button" className="ds-fb-done" onClick={close}>{doneLabel}</button>
      </div>
    </div>
  );
}

/** One labelled group inside the panel. */
export function FilterGroup({ label, children, wide }: { label: string; children: React.ReactNode; wide?: boolean }) {
  return (
    <div role="group" aria-label={label} className={'ds-fb-group' + (wide ? ' is-wide' : '')}>
      <span className="ds-fb-group__label">{label}</span>
      <div className="ds-fb-group__body">{children}</div>
    </div>
  );
}

/** The row under the bar: the toggles, then the active chips. */
export function ChipRow({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="ds-fb-chips" role="group" aria-label={label}>{children}</div>;
}

/** A toggle chip: selected is ink, unselected a white ring chip. An optional count sits after the label. */
export function ToggleChip({ on, onClick, children, count, title, dot, disabled }: {
  on: boolean; onClick: () => void; children: React.ReactNode; count?: number | null; title?: string; dot?: string; disabled?: boolean;
}) {
  return (
    <button type="button" className="ds-fb-chip" aria-pressed={on} onClick={onClick} title={title} disabled={disabled}>
      {dot ? <span className="ds-fb-dot" style={{ background: dot }} aria-hidden /> : null}
      {children}
      {count != null ? <span className="ds-fb-chip__n">{count.toLocaleString('en-US')}</span> : null}
    </button>
  );
}

export type ActiveChip = { key: string; label: React.ReactNode; name: string; onRemove: () => void };

/** Every filter that is on, each removable, then Clear. Draws nothing when none is on. */
export function ActiveChips({ chips, onClear }: { chips: readonly ActiveChip[]; onClear: () => void }) {
  if (!chips.length) return null;
  return (
    <>
      <span className="ds-fb-sep" aria-hidden />
      {chips.map((c) => (
        <button key={c.key} type="button" className="ds-fb-active" aria-label={`Remove ${c.name}`} title={`Remove ${c.name}`} onClick={c.onRemove}>
          {c.label}<X aria-hidden size={12} />
        </button>
      ))}
      <button type="button" className="ds-fb-link" onClick={onClear}>Clear</button>
    </>
  );
}

/** All / segment counts over the results. One is on; each says how many rows it holds. */
export function SegCounts<T extends string>({ label, value, items, onChange }: {
  label: string; value: T; items: readonly { key: T; label: string; count: number | null }[]; onChange: (k: T) => void;
}) {
  return (
    <div className="ds-fb-segs" role="radiogroup" aria-label={label}
      onKeyDown={(e) => {
        // Arrow keys move the pick, as a radio group does.
        const d = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (!d) return;
        e.preventDefault();
        const i = items.findIndex((it) => it.key === value);
        const next = items[(i + d + items.length) % items.length];
        onChange(next.key);
        (e.currentTarget.querySelector(`[data-seg="${CSS.escape(next.key)}"]`) as HTMLElement | null)?.focus();
      }}>
      {items.map((it) => (
        <button key={it.key} type="button" role="radio" data-seg={it.key} className="ds-fb-seg" aria-checked={value === it.key}
          tabIndex={value === it.key ? 0 : -1} onClick={() => onChange(it.key)}>
          {it.label}
          {it.count != null ? <span className="ds-fb-seg__n">{it.count.toLocaleString('en-US')}</span> : null}
        </button>
      ))}
    </div>
  );
}

/** Search within the results already on screen. */
export function FindInput({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <label className="ds-fb-find">
      <Search aria-hidden size={13} />
      <span className="ds-sr">{label}</span>
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder ?? 'Find in results…'} autoComplete="off" spellCheck={false} />
      {value ? <button type="button" className="ds-fb-find__x" aria-label="Clear the find" onClick={() => onChange('')}><X aria-hidden size={12} /></button> : null}
    </label>
  );
}

export type SortDir = 'ascending' | 'descending';

/** A sortable column head. `dir` is set only on the column the rows are sorted by. */
export function SortHeader({ label, dir, onSort, align, style, className }: {
  label: string; dir: SortDir | null; onSort: () => void; align?: 'left' | 'right'; style?: React.CSSProperties; className?: string;
}) {
  return (
    <th scope="col" aria-sort={dir ?? 'none'} className={'ds-fb-th' + (className ? ' ' + className : '')} style={{ textAlign: align ?? 'left', ...style }}>
      <button type="button" onClick={onSort} className={align === 'right' ? 'is-right' : undefined}>
        {label}
        <span className="ds-fb-th__arrow" aria-hidden>{dir === 'ascending' ? <Up /> : dir === 'descending' ? <Down /> : <Both />}</span>
      </button>
    </th>
  );
}

const Arrow = ({ d }: { d: string }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const Up = () => <Arrow d="M2.5 6.5 5 4l2.5 2.5" />;
const Down = () => <Arrow d="M2.5 3.5 5 6l2.5-2.5" />;
const Both = () => <Arrow d="M3 4 5 2l2 2M3 6l2 2 2-2" />;
