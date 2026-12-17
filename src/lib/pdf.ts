// A very small PDF writer: one or more pages of text, lines and boxes in
// the standard Helvetica fonts, which every PDF reader has built in, so no
// font file is embedded and nothing leaves the phone. Enough for a one-page
// report; not a general PDF library.
//
// Coordinates are in points (1/72 inch) from the TOP-left corner, y down.

const PAGE_W = 612, PAGE_H = 792; // US Letter

// Advance widths (1/1000 em) for character codes 32..126 in WinAnsiEncoding,
// from the Adobe Helvetica and Helvetica-Bold font metrics.
const W_REG = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const W_BOLD = [278,333,474,556,556,889,722,238,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,333,333,584,584,584,611,975,722,722,722,722,667,611,778,722,278,556,722,611,833,722,778,667,778,722,667,611,722,667,944,667,667,611,333,278,333,584,556,333,556,611,556,611,556,333,611,611,278,278,556,278,889,611,611,611,611,389,556,333,611,556,778,556,556,500,389,280,389,584];
// a few WinAnsi codes above 126: code -> [regular, bold] width
const EXTRA: Record<number, [number, number]> = {
  0x95: [350, 350],   // bullet
  0x96: [556, 556],   // en dash
  0xb7: [278, 278],   // middle dot
  0xd7: [584, 584],   // multiplication sign
  0xb0: [400, 400],   // degree
};

/** Map text to WinAnsi codes the standard fonts can show. */
export function toWinAnsi(s: string): string {
  return s
    .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
    .replace(/[–—]/g, '\x96').replace(/•/g, '\x95').replace(/·/g, '\xb7').replace(/×/g, '\xd7')
    .replace(/≥/g, '>=').replace(/≤/g, '<=').replace(/…/g, '...').replace(/½/g, '1/2')
    // keep plain Latin-1 letters (é, ü, ...); anything else can't be drawn
    .replace(/[^\x20-\x7e\x95\x96\xb0\xb7\xc0-\xff\xd7]/g, '?');
}

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const ch of toWinAnsi(s)) {
    const c = ch.charCodeAt(0);
    if (c >= 32 && c <= 126) w += (bold ? W_BOLD : W_REG)[c - 32];
    else w += EXTRA[c]?.[bold ? 1 : 0] ?? 556;
  }
  return (w * size) / 1000;
}

/** Break text into lines no wider than maxWidth. */
export function wrapText(s: string, size: number, maxWidth: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of s.split('\n')) {
    let line = '';
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (!line || textWidth(next, size, bold) <= maxWidth) { line = next; continue; }
      out.push(line);
      line = word;
    }
    out.push(line);
  }
  return out;
}

/** Cut text to fit maxWidth, ending in "..." when cut. */
export function fitText(s: string, size: number, maxWidth: number, bold = false): string {
  if (textWidth(s, size, bold) <= maxWidth) return s;
  let t = s;
  while (t.length > 1 && textWidth(`${t}...`, size, bold) > maxWidth) t = t.slice(0, -1);
  return `${t.trimEnd()}...`;
}

const num = (n: number) => (Math.round(n * 100) / 100).toString();
const esc = (s: string) => toWinAnsi(s).replace(/[\\()]/g, m => `\\${m}`);
const rgb = (gray: number | [number, number, number]) =>
  (typeof gray === 'number' ? [gray, gray, gray] : gray).map(num).join(' ');

export interface TextOpts { size?: number; bold?: boolean; color?: number | [number, number, number]; align?: 'left' | 'right' | 'center' }

export class PdfPage {
  readonly width = PAGE_W;
  readonly height = PAGE_H;
  private ops: string[] = [];

  text(x: number, y: number, s: string, o: TextOpts = {}) {
    const size = o.size ?? 10;
    let tx = x;
    if (o.align === 'right') tx = x - textWidth(s, size, o.bold);
    else if (o.align === 'center') tx = x - textWidth(s, size, o.bold) / 2;
    // y is the baseline
    this.ops.push(`BT /${o.bold ? 'F2' : 'F1'} ${num(size)} Tf ${rgb(o.color ?? 0)} rg ${num(tx)} ${num(PAGE_H - y)} Td (${esc(s)}) Tj ET`);
  }

  line(x1: number, y1: number, x2: number, y2: number, width = 0.5, color: number | [number, number, number] = 0) {
    this.ops.push(`${num(width)} w ${rgb(color)} RG ${num(x1)} ${num(PAGE_H - y1)} m ${num(x2)} ${num(PAGE_H - y2)} l S`);
  }

  rect(x: number, y: number, w: number, h: number, o: { fill?: number | [number, number, number]; stroke?: number | [number, number, number]; width?: number } = {}) {
    const box = `${num(x)} ${num(PAGE_H - y - h)} ${num(w)} ${num(h)} re`;
    if (o.fill !== undefined && o.stroke !== undefined) this.ops.push(`${num(o.width ?? 0.5)} w ${rgb(o.fill)} rg ${rgb(o.stroke)} RG ${box} B`);
    else if (o.fill !== undefined) this.ops.push(`${rgb(o.fill)} rg ${box} f`);
    else this.ops.push(`${num(o.width ?? 0.5)} w ${rgb(o.stroke ?? 0)} RG ${box} S`);
  }

  circle(cx: number, cy: number, r: number, fill: number | [number, number, number]) {
    const k = 0.5523 * r, y = PAGE_H - cy;
    this.ops.push(`${rgb(fill)} rg ${num(cx + r)} ${num(y)} m `
      + `${num(cx + r)} ${num(y + k)} ${num(cx + k)} ${num(y + r)} ${num(cx)} ${num(y + r)} c `
      + `${num(cx - k)} ${num(y + r)} ${num(cx - r)} ${num(y + k)} ${num(cx - r)} ${num(y)} c `
      + `${num(cx - r)} ${num(y - k)} ${num(cx - k)} ${num(y - r)} ${num(cx)} ${num(y - r)} c `
      + `${num(cx + k)} ${num(y - r)} ${num(cx + r)} ${num(y - k)} ${num(cx + r)} ${num(y)} c f`);
  }

  content(): string { return this.ops.join('\n'); }
}

/** Assemble pages into a PDF file. */
export function buildPdf(pages: PdfPage[], title: string): Uint8Array<ArrayBuffer> {
  const objs: string[] = [];
  const add = (body: string) => { objs.push(body); return objs.length; };
  const catalog = add('');                 // 1, filled below
  const pagesObj = add('');                // 2
  const f1 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  const f2 = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  const kids: number[] = [];
  for (const p of pages) {
    const c = p.content();
    const stream = add(`<< /Length ${c.length} >>\nstream\n${c}\nendstream`);
    kids.push(add(`<< /Type /Page /Parent ${pagesObj} 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] `
      + `/Resources << /Font << /F1 ${f1} 0 R /F2 ${f2} 0 R >> >> /Contents ${stream} 0 R >>`));
  }
  objs[catalog - 1] = `<< /Type /Catalog /Pages ${pagesObj} 0 R >>`;
  objs[pagesObj - 1] = `<< /Type /Pages /Kids [${kids.map(k => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  const info = add(`<< /Title (${esc(title)}) /Producer (ReacTrack) >>`);

  let out = '%PDF-1.4\n%\xe2\xe3\xcf\xd3\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => { offsets.push(out.length); out += `${i + 1} 0 obj\n${body}\nendobj\n`; });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // every character is a single byte (0-255), so string length = byte length
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}
