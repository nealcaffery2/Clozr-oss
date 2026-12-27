// A Word document as a PDF, in the browser, so it goes through the same
// field editor as an uploaded PDF: pages on screen, boxes dragged on, every
// signature, date and blank auto-mapped (lib/pdf-autodetect). DocuSign and
// PandaDoc do the same with a Word upload.
//
// A .docx is rendered as itself: lib/docx-render paints its real pages. What
// is in this file is the plain layout, for text files (.txt, .md) and as the
// fallback when a browser cannot paint the Word pages: mammoth reads the text
// as HTML, pdf-lib lays it out on Letter pages in Helvetica with a real text
// layer. Underscore blanks stay; a bare "Signature:" label gets a line.

import { PDFDocument, type PDFFont, type PDFPage, StandardFonts, rgb } from 'pdf-lib';

const W = 612, H = 792, M = 60, CW = W - M * 2;
// Helvetica's WinAnsi set: anything else (emoji, CJK) prints as "?" rather than throwing.
const WIN = /[^\t\n\x20-\x7E\xA0-\xFF–—‘’“”•…]/g;
const clean = (s: string) => s.replace(/ /g, ' ').replace(/\t+/g, '   ').replace(WIN, '?');
/** "Signature:", "Date", "Print name:" alone on a line: the line Word drew is lost in the HTML, so draw it in text. */
const BARE_LABEL = /^(\(?[a-z ]{0,24}\)?\s)?(signature|signed|sign here|by|date|dated|print(ed)? name|name|title|initials?)\s*:?\s*$/i;

type Run = { text: string; bold: boolean };
type Block =
  | { t: 'h'; level: number; text: string }
  | { t: 'p'; runs: Run[]; indent: number; bullet?: string }
  /** `rows`: on a table's first row, every row of it, so a short table (a signature block) is kept on one page. */
  | { t: 'row'; cells: string[]; rows?: string[][] }
  | { t: 'gap' };

/** Text runs of an element, bold where Word made it bold. */
function runsOf(el: Element, bold = false, out: Run[] = []): Run[] {
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) out.push({ text: n.textContent ?? '', bold });
    else if (n.nodeType === 1) {
      const e = n as Element;
      if (e.tagName === 'BR') out.push({ text: '\n', bold });
      else runsOf(e, bold || e.tagName === 'STRONG' || e.tagName === 'B', out);
    }
  }
  return out;
}
const textOf = (el: Element) => runsOf(el).map((r) => r.text).join('').replace(/[ \t]+/g, ' ').trim();

/** The document's blocks in reading order. Exported for the test. */
export function blocksFromHtml(html: string): Block[] {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const out: Block[] = [];
  const walk = (el: Element, depth: number) => {
    for (const c of Array.from(el.children)) {
      const tag = c.tagName;
      if (/^H[1-6]$/.test(tag)) { const t = textOf(c); if (t) out.push({ t: 'h', level: Number(tag[1]), text: t }); }
      else if (tag === 'P') {
        const runs = runsOf(c);
        const t = runs.map((r) => r.text).join('').trim();
        if (!t) { out.push({ t: 'gap' }); continue; }
        if (BARE_LABEL.test(t) && !/_{3,}/.test(t)) runs.push({ text: ' ____________________________', bold: false });
        out.push({ t: 'p', runs, indent: 0 });
      } else if (tag === 'UL' || tag === 'OL') {
        Array.from(c.children).filter((li) => li.tagName === 'LI').forEach((li, i) => {
          const own = li.cloneNode(true) as Element;
          own.querySelectorAll('ul,ol').forEach((x) => x.remove());
          out.push({ t: 'p', runs: runsOf(own), indent: depth + 1, bullet: tag === 'OL' ? `${i + 1}.` : '•' });
          Array.from(li.children).filter((x) => x.tagName === 'UL' || x.tagName === 'OL').forEach((x) => walk({ children: [x] } as unknown as Element, depth + 1));
        });
      } else if (tag === 'TABLE') {
        const start = out.length;
        for (const tr of Array.from(c.querySelectorAll('tr'))) {
          const cells = Array.from(tr.children).filter((td) => td.tagName === 'TD' || td.tagName === 'TH').map((td) => {
            const t = Array.from(td.children).length ? Array.from(td.children).map(textOf).filter(Boolean).join(' ') : textOf(td);
            // An empty cell beside a label is where the value goes.
            return t || '____________________';
          });
          if (cells.some((x) => x.trim())) out.push({ t: 'row', cells });
        }
        const first = out.findIndex((x, i) => i >= start && x.t === 'row');
        if (first >= 0) (out[first] as Extract<Block, { t: 'row' }>).rows = out.slice(first).filter((x) => x.t === 'row').map((x) => (x as Extract<Block, { t: 'row' }>).cells);
        out.push({ t: 'gap' });
      } else walk(c, depth);
    }
  };
  walk(doc.body, 0);
  return out;
}

function wrap(words: { w: string; bold: boolean }[], fonts: { reg: PDFFont; bold: PDFFont }, size: number, width: number) {
  const lines: { w: string; bold: boolean }[][] = [];
  let cur: { w: string; bold: boolean }[] = [];
  let curW = 0;
  const space = fonts.reg.widthOfTextAtSize(' ', size);
  for (const word of words) {
    if (word.w === '\n') { lines.push(cur); cur = []; curW = 0; continue; }
    const ww = (word.bold ? fonts.bold : fonts.reg).widthOfTextAtSize(word.w, size);
    if (cur.length && curW + space + ww > width) { lines.push(cur); cur = []; curW = 0; }
    cur.push(word); curW += (cur.length > 1 ? space : 0) + ww;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

/** Lay the blocks out on Letter pages. */
export async function blocksToPdf(blocks: Block[], title: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title); pdf.setProducer('CLOZR'); pdf.setCreator('CLOZR');
  const fonts = { reg: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold) };
  const ink = rgb(0.09, 0.09, 0.1);
  let page!: PDFPage;
  let y = 0;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  const need = (h: number) => { if (y - h < M) newPage(); };
  const wordsOf = (runs: Run[], bold = false) => runs.flatMap((r) => clean(r.text).split(/(\n)| +/).filter((w) => w).map((w) => ({ w, bold: bold || r.bold })));
  /** Lines of a paragraph; `paged` false draws them where they fall (a table row is kept on one page as a whole). */
  const para = (runs: Run[], size: number, x: number, width: number, opts: { bold?: boolean; gap?: number; paged?: boolean } = {}) => {
    const lead = size * 1.45;
    for (const line of wrap(wordsOf(runs, opts.bold), fonts, size, width)) {
      if (opts.paged !== false) need(lead);
      // One text run per stretch of the same font, so the PDF's text layer reads as words with spaces.
      let lx = x;
      for (let i = 0; i < line.length;) {
        let j = i;
        while (j + 1 < line.length && line[j + 1].bold === line[i].bold) j++;
        const f = line[i].bold ? fonts.bold : fonts.reg;
        const str = line.slice(i, j + 1).map((wd) => wd.w).join(' ');
        page.drawText(str, { x: lx, y: y - size, size, font: f, color: ink });
        lx += f.widthOfTextAtSize(str + ' ', size);
        i = j + 1;
      }
      y -= lead;
    }
    y -= opts.gap ?? 0;
  };

  newPage();
  for (const b of blocks) {
    if (b.t === 'gap') { y -= 6; continue; }
    if (b.t === 'h') {
      const size = b.level <= 1 ? 15 : b.level === 2 ? 13 : 11;
      y -= 6; need(size * 3);
      para([{ text: b.text, bold: true }], size, M, CW, { gap: 4 });
      continue;
    }
    if (b.t === 'row') {
      const colW = CW / b.cells.length;
      const rowH = (cells: string[]) => Math.max(...cells.map((c) => wrap(wordsOf([{ text: c, bold: false }]), fonts, 10, CW / cells.length - 10).length)) * 14.5 + 3;
      if (b.rows) { const all = b.rows.reduce((t, r) => t + rowH(r), 0); if (all < H - M * 2 - 40) need(all); }
      const rows = Math.max(...b.cells.map((c) => wrap(wordsOf([{ text: c, bold: false }]), fonts, 10, colW - 10).length));
      need(rows * 14.5 + 3);
      const top = y;
      for (const [i, cell] of b.cells.entries()) {
        y = top;
        para([{ text: cell, bold: false }], 10, M + i * colW, colW - 10, { paged: false });
      }
      y = top - rows * 14.5 - 3;
      continue;
    }
    const x = M + b.indent * 18;
    if (b.bullet) { need(15); page.drawText(b.bullet, { x: x - 12, y: y - 10, size: 10, font: fonts.reg, color: ink }); }
    para(b.runs, 10, x, CW - (x - M), { gap: 6 });
  }
  return pdf.save();
}

const escHtml = (s: string) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] as string));

/**
 * A Word (.docx) or plain-text file as a PDF file of the same name, ready for
 * the PDF flow. A .docx is rendered as itself (lib/docx-render); the plain
 * layout below is only for text files and for a browser that cannot paint it.
 */
export async function docToPdf(file: File): Promise<File> {
  const name = file.name.replace(/\.[^.]+$/, '');
  const asFile = (bytes: Uint8Array) => new File([bytes as Uint8Array<ArrayBuffer>], `${name}.pdf`, { type: 'application/pdf' });
  let html: string;
  if (/\.docx$/i.test(file.name)) {
    try { return asFile(await (await import('./docx-render')).renderDocxPdf(file)); }
    catch (e) { console.warn('docx: exact render failed, using the plain layout', e); }
    const mammoth = (await import('mammoth')).default;
    html = (await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })).value;
  } else html = (await file.text()).replace(/\r/g, '').split('\n').map((l) => `<p>${escHtml(l)}</p>`).join('');
  const blocks = blocksFromHtml(html);
  if (!blocks.some((b) => b.t !== 'gap')) throw new Error(/\.docx$/i.test(file.name) ? 'Nothing in that Word file could be read (it may hold only scanned pictures). In Word, use Save as PDF and upload the PDF.' : 'There is no text in that file.');
  return asFile(await blocksToPdf(blocks, name));
}
