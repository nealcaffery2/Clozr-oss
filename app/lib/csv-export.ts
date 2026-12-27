// The People and Buyers exports: the rep picks every field the table can show
// or only the columns on screen, and the file carries exactly those.

export type ExportCol<T> = [label: string, get: (row: T) => unknown];

/** A table's column keys as export columns. `expand` splits a key that draws several values (Property: address, city, state, ZIP). */
export function exportCols<T>(
  fields: { key: string; label: string }[],
  valueOf: (row: T, key: string) => unknown,
  expand: Record<string, ExportCol<T>[]> = {},
): ExportCol<T>[] {
  const cols = fields.flatMap((f): ExportCol<T>[] => expand[f.key] ?? [[f.label, (r) => valueOf(r, f.key)]]);
  // Property splits into City and ZIP, which are also columns of their own: first one wins.
  const seen = new Set<string>();
  return cols.filter(([label]) => !seen.has(label) && !!seen.add(label));
}

/** The table's empty-cell dashes are not data. */
const text = (v: unknown) => {
  const s = Array.isArray(v) ? v.join('; ') : v == null ? '' : String(v);
  return s === '—' || s === '–' ? '' : s;
};

export function csvOf<T>(cols: ExportCol<T>[], rows: T[]): string {
  const esc = (v: unknown) => { const s = text(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  return [cols.map(([h]) => esc(h)).join(','), ...rows.map((r) => cols.map(([, get]) => esc(get(r))).join(','))].join('\n');
}

/** Save text as a file from the browser. */
export function downloadCsv(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
