// An offer template's PDF with one listing's values drawn on it.
//
// pdf-lib is passed in: the browser (preview) imports it from node_modules,
// the offer-bot function from npm:, and both run this one routine. Drawing
// follows flattenPdfContract (pdf-contracts.ts), without the certificate
// page: an offer is signed by us alone and is not a Clozr signing record.

import { detectDocFont, planFlatten, toPdfPoint, type FieldDef, type PageBox, type PdfFont } from './pdf-fields.ts';

// deno-lint-ignore no-explicit-any
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

// The standard fonts are WinAnsi: anything outside it would throw mid-draw.
const clean = (s: string) => s.replace(/ /g, ' ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\t\n\x20-\x7E\xA1-\xFF]/g, '?');
const pngBytes = (dataUrl: string) => Uint8Array.from(atob(dataUrl.split(',')[1] ?? ''), (c) => c.charCodeAt(0));

/**
 * The PDF's own fillable boxes (its AcroForm), before our values are drawn: a
 * box one of our fields covers is taken off (our field draws its value, or
 * leaves it blank), and
 * the rest are pressed into the page as they look, so the finished copy shows
 * each value once and cannot be typed over. A form pdf-lib cannot read stays
 * as it was.
 */
export function settleForm(doc: Any, boxes: PageBox[], fields: Array<Pick<FieldDef, 'page' | 'x' | 'y' | 'w' | 'h'>>) {
  let form: Any;
  try { form = doc.getForm(); if (!form.getFields().length) return; } catch { return; }
  const refs = doc.getPages().map((p: Any) => p.ref);
  const ours = fields.flatMap((f) => {
    const p = boxes[f.page - 1];
    if (!p) return [];
    const a = toPdfPoint(p, f.x, f.y), b = toPdfPoint(p, f.x + f.w, f.y + f.h);
    return [{ i: f.page - 1, x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) }];
  });
  // Half the widget under one of ours: it is that field.
  const covered = (w: Any) => {
    const r = w.getRectangle();
    const at = refs.indexOf(w.P());
    const area = Math.max(1, r.width * r.height);
    return ours.some((o) => (at < 0 || o.i === at)
      && Math.max(0, Math.min(o.x1, r.x + r.width) - Math.max(o.x0, r.x)) * Math.max(0, Math.min(o.y1, r.y + r.height) - Math.max(o.y0, r.y)) > area / 2);
  };
  for (const field of form.getFields()) {
    try { if (field.acroField.getWidgets().some(covered)) form.removeField(field); } catch { /* left for flatten */ }
  }
  try { form.flatten(); } catch {
    try { form.flatten({ updateFieldAppearances: false }); } catch { /* the form stays fillable */ }
  }
  // pdf-lib deletes the widgets but can leave their references in the page's /Annots.
  for (const p of doc.getPages()) {
    const annots = p.node.Annots();
    for (let i = (annots?.size() ?? 0) - 1; i >= 0; i--) if (!doc.context.lookup(annots.get(i))) annots.remove(i);
  }
}

export async function fillOfferPdf(lib: Any, source: Uint8Array | ArrayBuffer, fields: Array<FieldDef & { value: string | null }>): Promise<Uint8Array> {
  const { PDFDocument, PDFDict, PDFName, StandardFonts, degrees, rgb } = lib;
  const doc = await PDFDocument.load(source, { ignoreEncryption: true, updateMetadata: false });
  doc.setProducer('CLOZR'); doc.setCreator('CLOZR');
  const baseFonts: string[] = [];
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFDict) || obj.get(PDFName.of('Type')) !== PDFName.of('Font')) continue;
    const base = obj.get(PDFName.of('BaseFont'));
    if (base instanceof PDFName) baseFonts.push(base.toString().replace(/^\//, ''));
  }
  const fonts: Record<PdfFont, Any> = {
    helvetica: await doc.embedFont(StandardFonts.Helvetica),
    times: await doc.embedFont(StandardFonts.TimesRoman),
    courier: await doc.embedFont(StandardFonts.Courier),
  };
  const pages: Any[] = doc.getPages();
  const boxes: PageBox[] = pages.map((p) => { const c = p.getCropBox(); return { x0: c.x, y0: c.y, width: c.width, height: c.height, rotation: p.getRotation().angle }; });

  settleForm(doc, boxes, fields);
  const images = new Map<string, Any>();
  for (const f of fields) {
    const v = (f.value ?? '').trim();
    if ((f.type === 'signature' || f.type === 'initials') && v.startsWith('data:image/png;base64,') && !images.has(v)) {
      try { images.set(v, await doc.embedPng(pngBytes(v))); } catch { /* an unreadable image leaves the box blank */ }
    }
  }
  const ops = planFlatten(
    fields.map((f) => { const img = images.get((f.value ?? '').trim()); return { ...f, value: f.type === 'signature' || f.type === 'initials' ? (img ? f.value : null) : clean(f.value ?? ''), imageSize: img ? { width: img.width, height: img.height } : null }; }),
    boxes,
    (t, size, f) => fonts[f].widthOfTextAtSize(clean(t), size),
    detectDocFont(baseFonts),
  );
  const ink = rgb(0.06, 0.09, 0.3);
  for (const o of ops) {
    const page = pages[o.page - 1];
    if (!page) continue;
    if (o.op === 'text') page.drawText(clean(o.text), { x: o.x, y: o.y, size: o.size, font: fonts[o.font], color: ink, rotate: degrees(o.rotate) });
    else if (o.op === 'image') { const img = images.get(o.png); if (img) page.drawImage(img, { x: o.x, y: o.y, width: o.width, height: o.height, rotate: degrees(o.rotate) }); }
    else if (o.op === 'dot') page.drawCircle({ x: o.x, y: o.y, size: o.r, color: ink });
    else page.drawLine({ start: o.start, end: o.end, thickness: o.thickness, color: ink });
  }
  return doc.save();
}
