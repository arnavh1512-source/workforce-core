import type { Document } from "./document.ts";

/**
 * A plain PDF of a result: A4, the built-in Helvetica, no pictures. The built-in
 * fonts hold Western letters only. The rupee sign is written "Rs"; a result with
 * another script (Hindi, Gujarati) cannot be a PDF, and the page offers Word.
 */
// Widths of Helvetica for the characters 32 to 126, in thousandths of the size.
const WIDTHS = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];
// The characters of WinAnsi outside Latin-1.
export const WIN: Record<string, number> = { "€": 128, "‚": 130, "ƒ": 131, "„": 132, "…": 133, "†": 134, "‡": 135, "ˆ": 136, "‰": 137, "Š": 138, "‹": 139, "Œ": 140, "Ž": 142, "‘": 145, "’": 146, "“": 147, "”": 148, "•": 149, "–": 150, "—": 151, "˜": 152, "™": 153, "š": 154, "›": 155, "œ": 156, "ž": 158, "Ÿ": 159 };
export const plain = (s: string) => s.normalize("NFC").replaceAll("₹", "Rs ").replaceAll("\t", " ").replaceAll("→", "->").replace(/[\u2010-\u2012\u2212]/g, "-").replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, "").replace(/[\u2000-\u200a\u202f]/g, " ");
const code = (c: string): number | null => {
  const n = c.codePointAt(0)!;
  return (n >= 32 && n < 127) || (n >= 160 && n < 256) ? n : (WIN[c] ?? null);
};
const parts = (d: Document): string[] => [d.title, d.advice, ...d.sections.flatMap((s) => [s.heading, s.text]), ...(d.table ? [d.table.columns, ...d.table.rows].flat() : [])];
/** Whether every letter of the result can be written with the built-in font. */
export const pdfCan = (d: Document): boolean => parts(d).every((t) => [...plain(t)].every((c) => c === "\n" || c === "\r" || code(c) !== null));

const widthOf = (s: string, size: number, bold: boolean) => ([...s].reduce((n, c) => n + (WIDTHS[(c.codePointAt(0) ?? 32) - 32] ?? 556), 0) * size * (bold ? 1.08 : 1)) / 1000;
function wrap(text: string, size: number, bold: boolean, max: number): string[] {
  const out: string[] = [];
  for (const line of plain(text).replaceAll("\r", "").split("\n")) {
    let current = "";
    for (let word of line.split(" ")) {
      const joined = current ? `${current} ${word}` : word;
      if (widthOf(joined, size, bold) <= max) {
        current = joined;
        continue;
      }
      if (current) out.push(current);
      // A word longer than the line is cut.
      while (widthOf(word, size, bold) > max) {
        let n = word.length - 1;
        while (n > 1 && widthOf(word.slice(0, n), size, bold) > max) n--;
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      current = word;
    }
    out.push(current);
  }
  return out;
}
/** A PDF string as hexadecimal: nothing in the text can end it or add an instruction. */
const hex = (s: string) => `<${[...s].map((c) => (code(c) ?? 63).toString(16).padStart(2, "0")).join("")}>`;

const PAGE = { w: 595, h: 842, margin: 56 };

export function pdf(d: Document): Buffer {
  const width = PAGE.w - 2 * PAGE.margin;
  const pages: string[][] = [[]];
  let y = PAGE.h - PAGE.margin;
  const write = (text: string, size = 10.5, bold = false, gap = 0) => {
    y -= gap;
    for (const line of wrap(text, size, bold, width)) {
      if (y - size < PAGE.margin) {
        pages.push([]);
        y = PAGE.h - PAGE.margin;
      }
      y -= size * 1.4;
      pages.at(-1)!.push(`BT /F${bold ? 2 : 1} ${size} Tf ${PAGE.margin} ${y.toFixed(1)} Td ${hex(line)} Tj ET`);
    }
  };
  write(d.title, 17, true);
  write(d.advice, 9, false, 4);
  for (const s of d.sections) {
    write(s.heading, 12, true, 10);
    write(s.text);
  }
  if (d.table) {
    write("The list", 12, true, 10);
    write(d.table.columns.join("  |  "), 10, true);
    for (const row of d.table.rows) write(row.join("  |  "), 10);
  }

  const objects: string[] = [];
  const add = (body: string) => objects.push(body); // returns the object's number
  add("<< /Type /Catalog /Pages 2 0 R >>");
  add(""); // the page list, filled in below
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const kids = pages.map((content, i) => {
    const stream = [...content, `BT /F1 8 Tf ${PAGE.margin} 30 Td ${hex(`Page ${i + 1} of ${pages.length}`)} Tj ET`].join("\n");
    const at = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    return add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE.w} ${PAGE.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${at} 0 R >>`);
  });
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;

  // Every byte written here is ASCII, so lengths are byte offsets.
  let out = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "ascii");
}
