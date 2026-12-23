import { extractPdfText } from "../ingest/pdf.ts";
import { hasSensitive, maskSensitive, maskSplit } from "../ingest/sensitive.ts";
import { readXlsx } from "../ingest/xlsx.ts";
import { zipRead } from "../ingest/zip.ts";
import type { Kind } from "./file-kind.ts";

/**
 * The text of an uploaded file, masked, for the File Sorter (ADR-0048). The
 * file is read as data only. What cannot be read is said to be so, never
 * guessed. Account, card and ID numbers are masked before the text leaves here.
 */
export type Unreadable = "scan" | "image" | "damaged" | "too_large" | "empty";
export type Extracted = { text: string; unreadable: null } | { text: null; unreadable: Unreadable };

/** What is read, and what is kept after masking. The gap between them is never stored, so no number is kept cut in half. */
const READ_CHARS = 200_000;
export const KEEP_CHARS = 60_000;

/** The words of a Word document: tags are cut out in one pass. */
function docxText(data: Buffer): string | null {
  const xml = zipRead(data, "word/document.xml")?.toString("utf8");
  if (!xml) return null;
  let out = "";
  for (let at = 0; at < xml.length && out.length < READ_CHARS; ) {
    const open = xml.indexOf("<", at);
    if (open < 0) {
      out += xml.slice(at);
      break;
    }
    out += xml.slice(at, open);
    const close = xml.indexOf(">", open);
    if (close < 0) break;
    const tag = xml.slice(open + 1, close);
    if (tag === "/w:p" || tag.startsWith("w:br")) out += "\n";
    else if (tag === "/w:tc" || tag.startsWith("w:tab")) out += " ";
    at = close + 1;
  }
  const named: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  return out.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => named[e]!);
}

function xlsxText(data: Buffer): string {
  let out = "";
  for (const row of readXlsx(data, { maxRows: 2000 }).rows) {
    // One number written across two cells is masked too.
    for (let i = 0; i + 1 < row.length; i++) {
      const split = maskSplit(row[i] ?? "", row[i + 1] ?? "");
      if (split) [row[i], row[i + 1]] = split;
    }
    out += `${row.join(" | ")}\n`;
    if (out.length >= READ_CHARS) break;
  }
  return out;
}

/** Masked until nothing more is found; a text that will not settle is not used. */
export function maskAll(text: string): string | null {
  let out = maskSensitive(text);
  for (let i = 0; i < 3; i++) {
    if (!hasSensitive(out)) return out;
    out = maskSensitive(out);
  }
  return null;
}

export function extractMasked(kind: Kind, data: Buffer): Extracted {
  const no = (unreadable: Unreadable): Extracted => ({ text: null, unreadable });
  if (kind === "png" || kind === "jpg") return no("image");
  let raw: string | null;
  try {
    if (kind === "pdf") {
      raw = extractPdfText(data).text;
      if (raw.replace(/\s/g, "").length < 20) return no("scan");
    } else if (kind === "docx") raw = docxText(data);
    else if (kind === "xlsx") raw = xlsxText(data);
    else raw = new TextDecoder("utf-8").decode(data.subarray(0, READ_CHARS * 4));
  } catch (err) {
    return no(/too large|over \d+ bytes|too many|unpacks|cells|beyond column/i.test((err as Error).message) ? "too_large" : "damaged");
  }
  if (raw === null) return no("damaged");
  // A half character (a broken pair) cannot be stored.
  raw = Buffer.from(raw.replaceAll("\u0000", " ").slice(0, READ_CHARS)).toString("utf8");
  if (!raw.trim()) return no("empty");
  const masked = maskAll(raw);
  if (masked === null) return no("damaged");
  if (masked.length <= KEEP_CHARS) return { text: masked, unreadable: null };
  const cut = masked.lastIndexOf("\n", KEEP_CHARS);
  return { text: masked.slice(0, cut > KEEP_CHARS / 2 ? cut : KEEP_CHARS), unreadable: null };
}
