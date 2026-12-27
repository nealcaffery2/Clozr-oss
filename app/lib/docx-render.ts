// A Word document as a PDF that looks like the Word document: its fonts,
// logo, tables, borders, colours, headers and footers, page for page.
//
// The browser does the work. docx-preview lays the .docx out as pages of real
// HTML (in a blank iframe, so the app's own CSS never touches it); each page
// is then painted by the browser itself (an SVG foreignObject drawn to a
// canvas) and becomes one page of the PDF. Over each picture goes an
// invisible copy of what the auto-mapper reads (lib/pdf-autodetect): every
// word where it sits, and every blank line or empty bordered cell as a rule or
// a box. So the editor shows the document exactly, and still finds its
// signatures, dates and blanks.
//
// ponytail: pages are pictures (192 dpi JPEG), so the PDF is larger than a
// vector one and its text is not selectable by glyph; a section that runs past
// its page is cut between lines and keeps its header on the first cut only.
// A true vector export needs Word's own layout engine (a conversion service).

import { PDFDocument, StandardFonts, TextRenderingMode, beginText, endText, rgb, setCharacterSqueeze, setFontAndSize, setTextMatrix, setTextRenderingMode, showText } from 'pdf-lib';

const PT = 0.75;        // CSS px to PDF points
const SCALE = 2;        // canvas pixels per CSS px
const WIN = /[^\x20-\x7E\xA0-\xFF–—‘’“”•…]/g;
const BOXES = /[☐□❑▢]/g;
/** What Helvetica can hold: a tick box becomes "[ ]" (the auto-mapper knows it), anything else unknown a "?". */
const layerText = (s: string) => s.replace(/ /g, ' ').replace(BOXES, '[ ]').replace(WIN, '?');

type Word = { str: string; x: number; w: number; top: number; bottom: number; fs: number };
type Mark = { kind: 'rule' | 'box'; x: number; y: number; w: number; h: number };
/** A slice of a section that becomes one PDF page: source rows `y0..y1`, drawn `dy` down the page. */
type Slice = { y0: number; y1: number; dy: number };

const px = (v: string) => parseFloat(v) || 0;

/** Every word in `root`, in the iframe's own coordinates. */
function wordsIn(root: Element, win: Window): Word[] {
  const doc = root.ownerDocument;
  const out: Word[] = [];
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.nodeValue ?? '';
    if (!text.trim() || !n.parentElement) continue;
    const fs = px(win.getComputedStyle(n.parentElement).fontSize) || 12;
    // Words and the spaces between them, each where it sits, so the layer reads "Printed name" and a blank starts exactly where its line does.
    for (const m of text.matchAll(/\S+|\s+/g)) {
      range.setStart(n, m.index!); range.setEnd(n, m.index! + m[0].length);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push({ str: m[0].trim() ? m[0] : ' ', x: r.left, w: r.width, top: r.top, bottom: r.bottom, fs });
    }
  }
  return out;
}

/**
 * Where something is written in by hand: an underlined or bottom-bordered
 * stretch with no words in it (a signature line, a tab leader) is a rule; an
 * empty cell with a border all round is a box.
 */
function marksIn(root: Element, win: Window): Mark[] {
  const out: Mark[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('span, p, td, th, div'))) {
    if ((el.textContent ?? '').replace(/[\s   _]/g, '') || el.querySelector('img, svg, table')) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height <= 0) continue;
    if (el.tagName === 'TD' || el.tagName === 'TH') {
      // An empty cell is a blank only beside its label ("Street address | ____"); under a
      // cell that runs on from the row above, or beside a heading ("CONTRACTOR"), it is layout.
      const label = (el.previousElementSibling?.textContent ?? '').trim();
      if (!label || (label === label.toUpperCase() && !label.includes(':') && label.split(/\s+/).length <= 3)) continue;
    } else if (el.closest('td, th') && !(el.closest('td, th')!.textContent ?? '').trim()) continue; // the empty cell itself speaks for what is in it
    const cs = win.getComputedStyle(el);
    const side = (s: 'Top' | 'Right' | 'Bottom' | 'Left') => px(cs[`border${s}Width`]) > 0 && cs[`border${s}Style`] !== 'none' && cs[`border${s}Style`] !== 'hidden';
    const underlined = [el, el.parentElement, el.parentElement?.parentElement].some((e) => e && e !== root && /underline/.test(win.getComputedStyle(e).textDecorationLine));
    if (side('Top') && side('Right') && side('Bottom') && side('Left') && r.height >= 14) out.push({ kind: 'box', x: r.left, y: r.top, w: r.width, h: r.height });
    else if (side('Bottom') || (underlined && el.tagName === 'SPAN')) out.push({ kind: 'rule', x: r.left, y: r.bottom - 1, w: r.width, h: 0 });
  }
  return out;
}

/** Cut a section taller than its page into pages, between lines of text. */
function slicesOf(top: number, bottom: number, pageH: number, padTop: number, padBottom: number, words: Word[]): Slice[] {
  if (bottom - top <= pageH + 2) return [{ y0: top, y1: top + pageH, dy: 0 }];
  const out: Slice[] = [];
  let y0 = top;
  while (y0 < bottom - padBottom - 1) {
    const first = !out.length;
    const room = first ? pageH - padBottom : pageH - padTop - padBottom;
    let cut = Math.min(y0 + room, bottom);
    if (cut < bottom) {
      // Step up until the cut crosses no line of words (a few passes settle it).
      for (let i = 0; i < 8; i++) {
        const hit = words.find((w) => w.top < cut && w.bottom > cut);
        if (!hit) break;
        cut = hit.top - 1;
      }
      if (cut <= y0 + 20) cut = y0 + room; // one line taller than a page: cut through it rather than loop
    }
    out.push({ y0, y1: cut, dy: first ? 0 : padTop });
    y0 = cut;
  }
  return out;
}

/** Paint `slice` of a section with the browser's own renderer. */
async function paint(css: string, html: string, width: number, pageH: number, top: number, s: Slice): Promise<Uint8Array> {
  const shift = s.dy - (s.y0 - top);
  const below = s.dy + (s.y1 - s.y0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${pageH}"><foreignObject x="0" y="0" width="${width}" height="${pageH}">`
    + `<div xmlns="http://www.w3.org/1999/xhtml" style="position:relative;width:${width}px;height:${pageH}px;overflow:hidden;background:#fff">${css}`
    + `<div style="position:absolute;left:0;top:${shift}px;width:${width}px">${html}</div>`
    // Hide what belongs to the page before and the page after. docx-preview lifts the body (z-index 1), so the covers go above it.
    + (s.dy ? `<div style="position:absolute;z-index:2;left:0;top:0;width:100%;height:${s.dy}px;background:#fff"></div>` : '')
    + (below < pageH ? `<div style="position:absolute;z-index:2;left:0;top:${below}px;width:100%;height:${pageH - below}px;background:#fff"></div>` : '')
    + '</div></foreignObject></svg>';
  const img = new Image();
  // A data: URL, not a blob: one, which would taint the canvas.
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * SCALE); canvas.height = Math.round(pageH * SCALE);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('No canvas to draw the page on.');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/jpeg', 0.8));
  if (!blob) throw new Error('The page could not be drawn.');
  return new Uint8Array(await blob.arrayBuffer());
}

/** The .docx as PDF bytes. Throws when the browser cannot paint it (the caller falls back to a plain layout). */
export async function renderDocxPdf(file: File, onPage?: (page: number) => void): Promise<Uint8Array> {
  const { renderAsync } = await import('docx-preview');
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;left:-20000px;top:0;width:1400px;height:900px;border:0;visibility:hidden';
  frame.srcdoc = '<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#fff"><div id="css"></div><div id="doc"></div></body></html>';
  const loaded = new Promise<void>((res) => { frame.onload = () => res(); });
  document.body.appendChild(frame);
  try {
    await loaded;
    const win = frame.contentWindow as Window;
    const fdoc = win.document;
    const cssHost = fdoc.getElementById('css') as HTMLElement;
    const docHost = fdoc.getElementById('doc') as HTMLElement;
    await renderAsync(await file.arrayBuffer(), docHost, cssHost, {
      className: 'docx', inWrapper: false, breakPages: true, useBase64URL: true, experimental: true,
      renderHeaders: true, renderFooters: true, renderFootnotes: true, renderEndnotes: true, ignoreLastRenderedPageBreak: false,
    });
    await fdoc.fonts?.ready;
    const sections = Array.from(docHost.querySelectorAll<HTMLElement>('section.docx'));
    // Pages of pictures (a scan pasted into Word) are still a document; nothing at all is not.
    if (!sections.length || (!(docHost.textContent ?? '').trim() && !docHost.querySelector('img'))) throw new Error('EMPTY');
    const xml = new XMLSerializer();
    const css = Array.from(cssHost.querySelectorAll('style')).map((s) => xml.serializeToString(s)).join('');

    const pdf = await PDFDocument.create();
    pdf.setTitle(file.name.replace(/\.[^.]+$/, '')); pdf.setProducer('CLOZR'); pdf.setCreator('CLOZR');
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const ink = rgb(0, 0, 0);
    let n = 0;
    for (const sec of sections) {
      const r = sec.getBoundingClientRect();
      const cs = win.getComputedStyle(sec);
      const pageH = Math.max(px(cs.minHeight), 200) || r.height;
      const words = wordsIn(sec, win);
      const marks = marksIn(sec, win);
      const html = xml.serializeToString(sec);
      for (const s of slicesOf(r.top, r.bottom, pageH, px(cs.paddingTop), px(cs.paddingBottom), words)) {
        onPage?.(++n);
        const page = pdf.addPage([r.width * PT, pageH * PT]);
        const fontKey = page.node.newFontDictionary(font.name, font.ref);
        const jpg = await pdf.embedJpg(await paint(css, html, r.width, pageH, r.top, s));
        page.drawImage(jpg, { x: 0, y: 0, width: r.width * PT, height: pageH * PT });
        // What the auto-mapper reads, drawn with no ink: words, rules and boxes where the picture shows them.
        const yOf = (y: number) => (pageH - (y - s.y0 + s.dy)) * PT;
        const inside = (y: number) => y >= s.y0 && y < s.y1;
        for (const w of words) {
          if (!inside((w.top + w.bottom) / 2)) continue;
          const str = layerText(w.str);
          const size = Math.max(4, w.fs * PT);
          const natural = font.widthOfTextAtSize(str, size);
          if (natural <= 0) continue;
          // Invisible, and squeezed to the width the word has in the picture, so a blank's edges are where they look.
          page.pushOperators(beginText(), setFontAndSize(fontKey, size), setTextRenderingMode(TextRenderingMode.Invisible),
            setCharacterSqueeze(Math.max(20, Math.min(400, (w.w * PT / natural) * 100))),
            setTextMatrix(1, 0, 0, 1, (w.x - r.left) * PT, yOf(w.bottom - w.fs * 0.22)), showText(font.encodeText(str)), endText());
        }
        const line = (x0: number, y0: number, x1: number, y1: number) => page.drawLine({ start: { x: (x0 - r.left) * PT, y: yOf(y0) }, end: { x: (x1 - r.left) * PT, y: yOf(y1) }, thickness: 0.5, color: ink, opacity: 0 });
        for (const m of marks) {
          if (!inside(m.y + m.h / 2)) continue;
          if (m.kind === 'rule') { line(m.x, m.y, m.x + m.w, m.y); continue; }
          line(m.x, m.y, m.x + m.w, m.y); line(m.x, m.y + m.h, m.x + m.w, m.y + m.h);
          line(m.x, m.y, m.x, m.y + m.h); line(m.x + m.w, m.y, m.x + m.w, m.y + m.h);
        }
      }
    }
    return pdf.save();
  } finally { frame.remove(); }
}
