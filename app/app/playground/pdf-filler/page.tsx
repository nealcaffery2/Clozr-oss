// PLAYGROUND: Signr's PDF filler on a sample fillable form (or any PDF you
// drop in), without a workspace. The form's own boxes come in filled with what
// they hold; the tool bar places text, marks, a date or a signature anywhere;
// Download PDF flattens it. Nothing is saved.
'use client';

import React, { useEffect, useState } from 'react';
import PdfFieldEditor from '@/components/PdfFieldEditor';

/** A one-page offer form with a text box, a checkbox, a dropdown and a radio pair, two already filled. */
async function sampleForm(): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const say = (t: string, x: number, y: number, size = 11) => page.drawText(t, { x, y, size, font });
  say('Purchase Offer', 72, 720, 20);
  say('Buyer name', 72, 664); say('Property address', 72, 624); say('Cash offer', 92, 584); say('State', 72, 544);
  say('Closing', 72, 504); say('30 days', 182, 504); say('45 days', 282, 504);
  say('Buyer signature', 72, 420); page.drawLine({ start: { x: 180, y: 418 }, end: { x: 420, y: 418 }, thickness: 0.6 });
  say('Date', 440, 420); page.drawLine({ start: { x: 470, y: 418 }, end: { x: 560, y: 418 }, thickness: 0.6 });
  const form = doc.getForm();
  const name = form.createTextField('Buyer Name'); name.setText('Acme Homes LLC'); name.addToPage(page, { x: 180, y: 658, width: 260, height: 20 });
  form.createTextField('Property Address').addToPage(page, { x: 180, y: 618, width: 320, height: 20 });
  const cash = form.createCheckBox('Cash Offer'); cash.addToPage(page, { x: 72, y: 582, width: 13, height: 13 }); cash.check();
  const st = form.createDropdown('State'); st.addOptions(['TX', 'OK', 'LA']); st.select('TX'); st.addToPage(page, { x: 180, y: 538, width: 80, height: 20 });
  const close = form.createRadioGroup('Closing Days');
  close.addOptionToPage('30', page, { x: 162, y: 502, width: 13, height: 13 });
  close.addOptionToPage('45', page, { x: 262, y: 502, width: 13, height: 13 });
  return doc.save();
}

export default function PdfFillerPlayground() {
  const [pdf, setPdf] = useState<{ bytes: Uint8Array; name: string } | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => { void sampleForm().then((bytes) => setPdf({ bytes, name: 'Sample offer' })); }, []);
  if (!pdf || !open) {
    return (
      <main style={{ padding: 24, fontFamily: 'system-ui, sans-serif', display: 'grid', gap: 12, justifyItems: 'start' }}>
        <h1 style={{ margin: 0, fontSize: 18 }}>PDF filler playground</h1>
        <button type="button" onClick={() => setOpen(true)} disabled={!pdf}>Open the sample form</button>
        <label>Or fill your own PDF <input type="file" accept="application/pdf" onChange={async (e) => { const f = e.target.files?.[0]; if (f) { setPdf({ bytes: new Uint8Array(await f.arrayBuffer()), name: f.name.replace(/\.pdf$/i, '') }); setOpen(true); } }} /></label>
      </main>
    );
  }
  return (
    <PdfFieldEditor
      key={pdf.name}
      title={`Fill · ${pdf.name}`}
      sourceUrl={pdf.bytes.slice()}
      roles={[{ role: 'signer', label: 'You', recipient_type: 'signer' }]}
      initial={[]}
      onSave={async () => ({ ok: true })}
      onClose={() => setOpen(false)}
      fillOnly={{ fileName: pdf.name }}
      autoMap={{ name: pdf.name, kind: 'offer' }}
    />
  );
}
