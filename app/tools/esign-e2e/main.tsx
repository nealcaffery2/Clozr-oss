// Harness for esign.e2e.py: a Word file goes through the real import path
// (lib/docx-pdf, pdf-autodetect) into the real field editor.
import React from 'react';
import { createRoot } from 'react-dom/client';
import '@/app/clozr/tokens.css';
import PdfFieldEditor from '@/components/PdfFieldEditor';
import { docToPdf } from '@/lib/docx-pdf';
import { openPdf } from '@/lib/pdfjs';
import { readLayout } from '@/lib/pdf-shapes';
import { detectFields, partyLabel, partyOf, withFormFields, type Who } from '@/lib/pdf-autodetect';

const ORDER: Who[] = ['seller', 'seller2', 'buyer', 'assignor', 'assignee', 'other', 'company'];
declare global { interface Window { __roles?: unknown; __saved?: unknown; __pdfPages?: number; __pdf?: File; __sent?: unknown; __tpl?: unknown; __src?: unknown; __name?: string } }

(async () => {
  const params = new URLSearchParams(location.search);
  const name = params.get('doc') ?? 'ica-test.docx';
  // ?mode=prepare: the editor as a one-time send opens it, values typed on the page and a Send button.
  const prepare = params.get('mode') === 'prepare';
  // ?mode=fill: Fill & download, typed on the page and saved as a PDF, nobody signs.
  const fill = params.get('mode') === 'fill';
  // A bare name is served from public/; a path (/@fs/C:/...) reads a file outside the repo.
  const blob = await (await fetch(name.startsWith('/') ? name : `/${name}`)).blob();
  const base = name.split('/').pop()!;
  const pdf = /\.docx$/i.test(base) ? await docToPdf(new File([blob], base)) : new File([blob], base, { type: 'application/pdf' });
  window.__pdf = pdf;
  const doc = await openPdf(new Uint8Array(await pdf.arrayBuffer()));
  const layout = await readLayout(doc);
  window.__pdfPages = doc.numPages;
  const detected = detectFields(layout.items, layout.pages, layout.shapes, { name, kind: 'other', outlined: layout.outlined });
  const side = detected.side;
  const found = withFormFields(detected.found, layout.widgets, { side, kind: 'other', items: layout.items, pages: layout.pages });
  const who = [...new Set(found.filter((f) => ['signature', 'initials', 'date_signed'].includes(f.type)).map((f) => f.who).filter((w): w is Who => !!w))]
    .sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b));
  // No signer found on the paper: Seller and Buyer, as the import sheet suggests.
  const roles = (who.length ? who : (['seller', 'buyer'] as Who[])).map((w) => ({ role: w, label: partyLabel(w, layout.items), party: partyOf(w, side), recipient_type: 'signer' }));
  // ?roles=seller: one recipient filed as a seller, as a one-time send to a person has it.
  if (params.get('roles') === 'seller') roles.splice(0, roles.length, { role: 'seller', label: 'Seller · Alex Lee', party: 'seller', recipient_type: 'signer' });
  window.__roles = roles;
  const url = URL.createObjectURL(pdf);
  createRoot(document.getElementById('root')!).render(
    <PdfFieldEditor title={`${prepare ? 'Review' : 'Fields'} · ${base.replace(/\.[^.]+$/, '')}`} sourceUrl={url} roles={roles} initial={[]} draftKey={params.get('key')} autoMap={{ name: base, kind: 'other' }} fillOnly={fill ? { fileName: base.replace(/\.[^.]+$/, '') } : null}
      prepare={prepare ? { onSend: async (fields) => { window.__sent = fields; return { ok: true }; } } : null}
      onRename={async (n) => { window.__name = n; return { ok: true }; }}
      stack={{
        // The server copy: what the rebuilt PDF was, and that it landed before the fields did.
        saveSource: async (bytes) => { window.__src = { head: String.fromCharCode(...bytes.slice(0, 5)), pages: (await openPdf(bytes)).numPages, beforeFields: !window.__saved }; return { ok: true }; },
        templates: async () => [{ id: 7, name: 'Addendum (test template)' }],
        openTemplate: async () => ({ ok: true, pdf: new Uint8Array(await pdf.arrayBuffer()), fields: [{ role: 'nobody', type: 'text', page: 2, x: 0.2, y: 0.2, w: 0.3, h: 0.03, label: 'From the template', required: false }] }),
      }}
      onSaveAsTemplate={async (fields, tplName) => { window.__tpl = { name: tplName, fields }; return { ok: true }; }}
      onClose={() => {}} onSave={async (fields) => { window.__saved = fields; return { ok: true }; }} />,
  );
})();
