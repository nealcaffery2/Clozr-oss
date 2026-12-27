// Run CLOZR's template import mapping (lib/template-import's steps) on any PDF
// and open it in the field editor with the result placed: ?doc=/@fs/<abs path>.
// window.__map holds the roles and fields for a script to read.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '@/app/clozr/tokens.css';
import PdfFieldEditor from '@/components/PdfFieldEditor';
import { openPdf } from '@/lib/pdfjs';
import { readLayout } from '@/lib/pdf-shapes';
import { assignRoles, detectFields, partyLabel, partyOf, withFormFields, type Who } from '@/lib/pdf-autodetect';

const ORDER: Who[] = ['seller', 'seller2', 'buyer', 'assignor', 'assignee', 'other', 'company'];
declare global { interface Window { __map?: unknown } }

(async () => {
  const params = new URLSearchParams(location.search);
  const src = params.get('doc')!;
  // Pass ?name= and ?kind=: the app's helpers for them pull in the Supabase client.
  const name = params.get('name') || src.split('/').pop()!.replace(/\.pdf$/i, '');
  const kind = params.get('kind') || 'other';
  const bytes = new Uint8Array(await (await fetch(src)).arrayBuffer());
  const doc = await openPdf(bytes.slice());
  const layout = await readLayout(doc);
  const detected = detectFields(layout.items, layout.pages, layout.shapes, { name, kind, outlined: layout.outlined });
  const found = withFormFields(detected.found, layout.widgets, { side: detected.side, kind, items: layout.items, pages: layout.pages });
  let who = [...new Set(found.filter((f) => f.type === 'signature' || f.type === 'initials' || f.type === 'date_signed').map((f) => f.who).filter((w): w is Who => !!w))];
  if (!who.length) who = ['seller', 'buyer'];
  who.sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  const roles = who.map((w) => ({ role: w, label: partyLabel(w, layout.items), party: partyOf(w, detected.side), optional: w === 'seller2', recipient_type: 'signer' as const }));
  const fields = assignRoles(found, roles, detected.side);
  window.__map = { name, kind, side: detected.side, pages: doc.numPages, widgets: layout.widgets.length, ocrFailed: layout.ocrFailed, outlined: layout.outlined, roles, fields };
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  createRoot(document.getElementById('root')!).render(
    <PdfFieldEditor title={`Fields · ${name}`} sourceUrl={url} roles={roles} initial={fields} autoMap={{ name, kind }} onClose={() => {}} onSave={async () => ({ ok: true })} />,
  );
})();
