// PLAYGROUND: the guided signing page (app/sign PdfSigning) on a sample
// two-page contract, without a workspace or a signing link. Five boxes to do:
// two initials, a text box, a date and a signature. Nothing is saved.
'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { PdfSigning } from '@/app/sign/PdfSigning';
import { SIGNING_CSS } from '@/app/sign/signing.css';

async function sample(): Promise<Uint8Array> {
  const { PDFDocument, StandardFonts } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const n of [1, 2]) {
    const page = doc.addPage([612, 792]);
    page.drawText(n === 1 ? 'Purchase and Sale Agreement' : 'Signatures', { x: 72, y: 720, size: 20, font });
    for (let i = 0; i < 16; i++) page.drawLine({ start: { x: 72, y: 680 - i * 30 }, end: { x: 540, y: 680 - i * 30 }, thickness: 0.4, opacity: 0.25 });
    page.drawText(`Seller initials ____    Page ${n} of 2`, { x: 72, y: 60, size: 10, font });
  }
  return doc.save();
}

const F = (id: number, type: string, page: number, x: number, y: number, w: number, h: number, label: string, required = true) => ({
  id, type, page, x, y, w, h, required, read_only: false, label, options: null, value: null as string | null, filled_at: null, mine: true, color: 0, who: null,
});

export default function SignGuidePlayground() {
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  useEffect(() => { void sample().then(setBytes); }, []);
  const fields = useMemo(() => [
    F(1, 'text', 1, 0.12, 0.2, 0.4, 0.03, 'Mailing address'),
    F(2, 'initials', 1, 0.24, 0.905, 0.07, 0.035, 'Initials'),
    F(3, 'initials', 2, 0.24, 0.905, 0.07, 0.035, 'Initials'),
    F(4, 'date', 2, 0.6, 0.3, 0.2, 0.03, 'Date'),
    F(5, 'signature', 2, 0.12, 0.29, 0.36, 0.05, 'Signature'),
    F(6, 'text', 1, 0.12, 0.3, 0.4, 0.03, 'Notes (optional)', false),
  ], []);
  const api = useMemo(() => (async (body: Record<string, unknown>) => {
    if (body.action === 'fields') return { ok: true, data: { fields, source_url: bytes as unknown as string } };
    if (body.action === 'fields_save') return { ok: true, data: { ok: true, saved: body.values } };
    return { ok: true, data: { completed: true, pdf_url: null } };
  }) as never, [fields, bytes]);
  if (!bytes) return null;
  return (
    <main className="cz-page">
      <style>{SIGNING_CSS}</style>
      <div className="cz-shell">
        <PdfSigning token="demo" gate={null} api={api} upload={(async () => ({ ok: false, message: 'Playground' })) as never}
          me={{ id: 1, role: 'seller', label: 'Seller', name: 'Pat Seller' }} canAct onDone={() => alert('Signed (playground).')} onDecline={() => {}} />
      </div>
    </main>
  );
}
