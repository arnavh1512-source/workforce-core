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
export const PDF_LIMITS = { maxBytes: 10 * 1024 * 1024, maxStreams: 2_000, maxStreamBytes: 8 * 1024 * 1024, /** All streams together, unpacked. */ maxTotalBytes: 32 * 1024 * 1024, maxChars: 200_000 };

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
/** A character PDF treats as white space or as the start of something new: it ends a number, a name or an operator. */
const BREAK = /[\s\0()<>[\]{}/%]/;

/**
 * The text of one content stream. One pass from left to right: every branch
 * moves forward and nothing is read twice, whatever the file says (security
 * review H1). Only text between BT and ET is kept.
 */
function textOfContent(src: string): string {
  const lines: string[] = [];
  let line = "";
  let inText = false;
  // The operands an operator needs: the last string, the last array's parts, and the last two numbers.
  let str = "";
  let arr: string[] | null = null;
  let parts: string[] = [];
  let nums: number[] = [];
  const flush = () => {
    if (line.trim()) lines.push(line.replace(/\s+/g, " ").trim());
    line = "";
  };
  const show = (s: string) => {
    if (arr) arr.push(s);
    else str = s;
  };
  for (let i = 0; i < src.length; ) {
    const ch = src[i]!;
    if (ch === "(") {
      // A literal string: parentheses balance, a backslash escapes.
      let depth = 1;
      let j = i + 1;
      for (; j < src.length; j++) {
        const c = src[j]!;
        if (c === "\\") j++;
        else if (c === "(") depth++;
        else if (c === ")" && --depth === 0) break;
      }
      if (j >= src.length) break; // never closed
      show(unescape(src.slice(i + 1, j)));
      i = j + 1;
    } else if (ch === "<" && src[i + 1] === "<") i += 2;
    else if (ch === "<") {
      const end = src.indexOf(">", i);
      if (end < 0) break;
      const hex = src.slice(i + 1, end).replace(/\s/g, "");
      if (/^[0-9a-f]*$/i.test(hex)) show(Buffer.from(hex.length % 2 ? `${hex}0` : hex, "hex").toString("latin1"));
      i = end + 1;
    } else if (ch === "[") {
      arr = [];
      i++;
    } else if (ch === "]") {
      parts = arr ?? [];
      arr = null;
      i++;
    } else if (ch === "%") {
      while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i++;
    } else if (BREAK.test(ch)) {
      i++;
      // A name (/F1) is one operand; it is never an operator.
      if (ch === "/") while (i < src.length && !BREAK.test(src[i]!)) i++;
    } else {
      let j = i + 1;
      while (j < src.length && !BREAK.test(src[j]!)) j++;
      const word = src.slice(i, j);
      i = j;
      if (/^[-+.\d]/.test(word)) {
        const n = Number(word);
        // Inside an array, large negative kerning between parts is a word gap.
        if (arr) {
          if (n < -200) arr.push(" ");
        } else nums = [nums.at(-1) ?? 0, n];
        continue;
      }
      arr = null;
      if (word === "BT") inText = true;
      else if (word === "ET") {
        flush();
        inText = false;
      } else if (word === "ID") {
        // Inline image bytes: skipped, or a "(" in them would swallow the text after.
        const end = /\sEI(?=\s|$)/g;
        end.lastIndex = i;
        if (!end.exec(src)) break;
        i = end.lastIndex;
      } else if (inText) {
        if (word === "T*") flush();
        else if (word === "Td" || word === "TD") {
          if (nums.at(-1) !== 0) flush();
          else line += " ";
        } else if (word === "Tj") line += str;
        else if (word === "TJ") line += parts.join("");
        else if (word === "'" || word === '"') {
          flush();
          line += str;
        }
      }
      str = "";
      parts = [];
      nums = [];
    }
  }
  flush();
  return lines.join("\n");
}

/**
 * Each stream's dictionary text and where its data starts. Found from the
 * word "stream" backwards to ">>", never by a pattern that starts again at
 * every "<<".
 */
function* streamsOf(raw: string): Generator<{ dict: string; start: number }> {
  let open = raw.indexOf("<<");
  let from = 0; // where the last stream's data began: a dictionary is looked for after it
  for (let at = raw.indexOf("stream"); at >= 0; at = raw.indexOf("stream", at + 6)) {
    const start = raw[at + 6] === "\n" ? at + 7 : raw[at + 6] === "\r" && raw[at + 7] === "\n" ? at + 8 : -1;
    if (start < 0) continue;
    let gt = at;
    while (gt > from && /\s/.test(raw[gt - 1]!)) gt--;
    if (gt - 2 < from || raw[gt - 1] !== ">" || raw[gt - 2] !== ">") continue;
    if (open >= 0 && open < from) open = raw.indexOf("<<", from);
    if (open < 0) return;
    if (open + 2 > gt - 2) continue;
    yield { dict: raw.slice(open + 2, gt - 2), start };
    from = start;
  }
}

export function extractPdfText(buf: Buffer, limits: typeof PDF_LIMITS = PDF_LIMITS): { text: string; /** The text of each stream that holds some. */ parts: string[]; pages: number; streams: number; truncated: boolean } {
  if (buf.length > limits.maxBytes) throw new PdfError(`the file is over ${limits.maxBytes} bytes`);
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new PdfError("not a PDF file");
  const raw = buf.toString("latin1");
  if (/\/Encrypt\b/.test(raw)) throw new PdfError("the PDF is encrypted; text cannot be read");
  const pages = (raw.match(/\/Type\s*\/Page\b/g) ?? []).length;
  const out: string[] = [];
  let streams = 0;
  let size = 0;
  let truncated = false;
  let budget = limits.maxTotalBytes;
  let endstream = 0;
  for (const { dict, start } of streamsOf(raw)) {
    if (++streams > limits.maxStreams) throw new PdfError("too many streams");
    if (/\/Subtype\s*\/(Image|XML)|\/Type\s*\/(XObject|EmbeddedFile|Metadata|XRef|ObjStm)/.test(dict)) continue;
    // Not a length kept in another object ("/Length 12 0 R").
    const lenM = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
    // Searched on from the last one found, not again from every stream.
    if (!lenM && endstream >= 0 && endstream < start) endstream = raw.indexOf("endstream", start);
    const end = lenM ? start + Number(lenM[1]) : endstream;
    if (end < start || end - start > limits.maxStreamBytes) continue;
    if (budget <= 0) {
      truncated = true;
      break;
    }
    let data = buf.subarray(start, end);
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = inflateSync(data, { maxOutputLength: limits.maxStreamBytes });
      } catch {
        // Unpacking stopped somewhere: count the most it can have produced (deflate gives at most 1,032 to 1).
        budget -= Math.min(limits.maxStreamBytes, data.length * 1_032);
        continue;
      }
    } else if (/\/Filter/.test(dict)) continue; // other filters: not read
    budget -= data.length;
    const t = textOfContent(data.toString("latin1"));
    if (t) {
      out.push(t);
      size += t.length;
      if (size > limits.maxChars) break;
    }
  }
  const text = out.join("\n").slice(0, limits.maxChars);
  return { text, parts: out, pages, streams, truncated: truncated || size > limits.maxChars };
}
