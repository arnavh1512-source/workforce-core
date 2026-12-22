import { inflateSync } from "node:zlib";

/**
 * Text from an uploaded PDF (ADR-0036): text extraction only. The file is
 * parsed as data: nothing in it is executed (no JavaScript, forms, actions,
 * embedded files or links are followed), and its text is untrusted. Reads the
 * text-showing operators (Tj, TJ, ' and ") of each content stream, plain or
 * FlateDecode. Scanned PDFs (images) give no text: the caller reports that,
 * never guesses. Fonts with custom encodings may come out garbled; that is a
 * known limit, reported as "little or no readable text".
 */
export const PDF_LIMITS = { maxBytes: 10 * 1024 * 1024, maxStreams: 2_000, maxStreamBytes: 8 * 1024 * 1024, maxChars: 200_000 };

export class PdfError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfError";
  }
}

function unescape(s: string): string {
  return s.replace(/\\(n|r|t|b|f|\(|\)|\\|[0-7]{1,3}|\r?\n)/g, (_, e: string) => {
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" } as Record<string, string>)[e] ?? "";
  });
}
/** Literal strings with balanced parentheses, and hex strings, in order. */
function strings(src: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < src.length; i++) {
    if (src[i] === "(") {
      let depth = 1, j = i + 1, s = "";
      for (; j < src.length && depth > 0; j++) {
        const ch = src[j]!;
        if (ch === "\\") {
          s += ch + (src[j + 1] ?? "");
          j++;
          continue;
        }
        if (ch === "(") depth++;
        if (ch === ")") depth--;
        if (depth > 0) s += ch;
      }
      out.push(unescape(s));
      i = j - 1;
    } else if (src[i] === "<" && src[i + 1] !== "<") {
      const end = src.indexOf(">", i);
      if (end < 0) break;
      const hex = src.slice(i + 1, end).replace(/\s/g, "");
      if (/^[0-9a-f]*$/i.test(hex)) out.push(Buffer.from(hex.length % 2 ? `${hex}0` : hex, "hex").toString("latin1"));
      i = end;
    }
  }
  return out;
}

function textOfContent(content: string): string {
  const lines: string[] = [];
  let line = "";
  const flush = () => {
    if (line.trim()) lines.push(line.replace(/\s+/g, " ").trim());
    line = "";
  };
  for (const block of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    // Operators in order: text shows, and moves that start a new line.
    for (const op of block[1]!.matchAll(/(\[[\s\S]*?\]\s*TJ|\((?:\\.|[^\\)])*\)\s*(?:Tj|'|")|<[0-9a-fA-F\s]*>\s*Tj|-?[\d.]+\s+-?[\d.]+\s+T[dD]|T\*)/g)) {
      const o = op[0];
      if (/T\*$/.test(o)) flush();
      else if (/T[dD]$/.test(o)) {
        const y = Number(o.trim().split(/\s+/)[1]);
        if (y !== 0) flush();
        else line += " ";
      } else {
        if (/'$|"$/.test(o)) flush();
        const parts = strings(o);
        if (o.endsWith("TJ")) {
          // Large negative kerning between parts is a word gap.
          const inner = o.slice(o.indexOf("[") + 1, o.lastIndexOf("]"));
          let k = 0;
          for (const piece of inner.split(/(\((?:\\.|[^\\)])*\)|<[0-9a-fA-F\s]*>)/)) {
            if (!piece) continue;
            if (piece.startsWith("(") || piece.startsWith("<")) line += parts[k++] ?? "";
            else if (Number(piece.trim()) < -200) line += " ";
          }
        } else line += parts.join("");
      }
    }
    flush();
  }
  return lines.join("\n");
}

export function extractPdfText(buf: Buffer): { text: string; pages: number; streams: number; truncated: boolean } {
  if (buf.length > PDF_LIMITS.maxBytes) throw new PdfError(`the file is over ${PDF_LIMITS.maxBytes} bytes`);
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new PdfError("not a PDF file");
  const raw = buf.toString("latin1");
  if (/\/Encrypt\b/.test(raw)) throw new PdfError("the PDF is encrypted; text cannot be read");
  const pages = (raw.match(/\/Type\s*\/Page\b/g) ?? []).length;
  const out: string[] = [];
  let streams = 0;
  let size = 0;
  for (const m of raw.matchAll(/<<([\s\S]*?)>>\s*stream\r?\n/g)) {
    if (++streams > PDF_LIMITS.maxStreams) throw new PdfError("too many streams");
    const dict = m[1]!;
    if (/\/Subtype\s*\/(Image|XML)|\/Type\s*\/(XObject|EmbeddedFile|Metadata|XRef|ObjStm)/.test(dict)) continue;
    const start = m.index! + m[0].length;
    const lenM = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    const end = lenM ? start + Number(lenM[1]) : raw.indexOf("endstream", start);
    if (end < start || end - start > PDF_LIMITS.maxStreamBytes) continue;
    let data = buf.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = inflateSync(data, { maxOutputLength: PDF_LIMITS.maxStreamBytes });
      } catch {
        continue;
      }
    } else if (/\/Filter/.test(dict)) continue; // other filters: not read
    const t = textOfContent(data.toString("latin1"));
    if (t) {
      out.push(t);
      size += t.length;
      if (size > PDF_LIMITS.maxChars) break;
    }
  }
  const text = out.join("\n").slice(0, PDF_LIMITS.maxChars);
  return { text, pages, streams, truncated: size > PDF_LIMITS.maxChars };
}
