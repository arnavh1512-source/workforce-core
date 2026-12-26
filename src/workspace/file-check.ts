import { createHmac } from "node:crypto";
import { buildTable, headKey, rawRows, rowKey, type ColumnType, type Finding, type Period } from "../ingest/any-table.ts";
import { clean } from "../ingest/clean.ts";
import { extractMasked, type Unreadable } from "./extract.ts";
import type { Kind } from "./file-kind.ts";

/**
 * Can this file be trusted (ADR-0093)? Read once, when it is added, by the
 * reader the agents use. `head` and `sketch` are for finding a file with the
 * same rows: keyed hashes of the column names and of at most 256 rows.
 */
export const CHECK_VERSION = 2;
export const SKETCH = 256;
export type FileCheck = { version: number; readable: boolean; rows: number | null; findings: Finding[]; period: Period | null; head: string | null; sketch: string[]; /** names (masked) and types, for the questions it can answer (ADR-0094) */ columns: Array<{ name: string; type: ColumnType }> | null };
/** Another file of the same department that holds the same rows; `share` is the part of the smaller file, in percent. */
export type AlikeFile = { id: string; name: string; share: number };
export type Checked = { check: FileCheck | null; alike: AlikeFile[]; /** false: an admin from outside the department, whose opening of a file is recorded */ mayCheck: boolean };

const UNREAD: Record<Unreadable, string> = {
  scan: "This is a scan: it holds a picture of the words, not the words. The agents cannot read it. Add the original PDF, or type the figures into an Excel file.",
  image: "This is a picture. The agents cannot read it.",
  damaged: "This file could not be read. It may be damaged or locked with a password. Save it again and add the new one.",
  too_large: "This file is too large or too complex to be read. Split it into smaller files.",
  empty: "This file is empty.",
};
const plain = (readable: boolean, findings: Finding[]): FileCheck => ({ version: CHECK_VERSION, readable, rows: null, findings, period: null, head: null, sketch: [], columns: null });
const unread = (why: Unreadable) => plain(false, [{ kind: "unread", problem: true, text: UNREAD[why] }]);
/** The check ran out of time or memory. The agents may still manage, so it is not said that they cannot. */
export const UNCHECKED = plain(true, [{ kind: "unchecked", problem: true, text: "This file is too large to be checked, and the agents may not manage it either. Split it into smaller files." }]);

export function checkFile(kind: Kind, data: Buffer, key: Buffer): FileCheck {
  if (kind !== "csv" && kind !== "xlsx") {
    const read = extractMasked(kind, data);
    return read.unreadable ? unread(read.unreadable) : plain(true, []);
  }
  let t;
  try {
    let id = 0;
    t = buildTable(rawRows(`file.${kind}`, data), clean, () => ++id);
  } catch (err) {
    const m = (err as Error).message;
    return unread(/no rows|empty/i.test(m) ? "empty" : /too large|over \d+ bytes|too many|unpacks|cells|beyond column/i.test(m) ? "too_large" : "damaged");
  }
  const hash = (s: string) => createHmac("sha256", key).update(s).digest("hex").slice(0, 16);
  // The smallest hashes are a fair sample, and the same rows give the same ones in every file.
  const sketch = [...new Set(t.rows.map((r) => hash(`row ${rowKey(r, t.columns)}`)))].sort().slice(0, SKETCH);
  return { version: CHECK_VERSION, readable: true, rows: t.rows.length, findings: t.findings.slice(0, 40).map((f) => ({ ...f, text: f.text.slice(0, 1000) })), period: t.period, head: hash(`head ${headKey(t.columns)}`), sketch, columns: t.columns.slice(0, 60).map((c) => ({ name: c.name, type: c.type })) };
}
