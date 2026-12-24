import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type pg from "pg";
import { writeAtomic, type SecondPlace } from "./places.ts";

/**
 * What was deleted for good (ADR-0058, table wf.removals), kept in a file
 * outside the backups. It only grows: whatever is in the database, in the
 * folder or in the second place is kept. A restore applies it.
 */
export const REMOVALS = "removals.jsonl";
export type Removal = { at: string; kind: "lead" | "dnc" | "diag_client" | "diag_retention"; project: string; ref: string };
const id = (r: Removal) => (r.kind === "diag_client" || r.kind === "diag_retention" ? `${r.kind} ${r.project} ${r.at}` : `${r.kind} ${r.project} ${r.ref}`);

export function parseRemovals(text: string): Removal[] {
  return text.split("\n").flatMap((line) => {
    try {
      const r = JSON.parse(line) as Removal;
      return typeof r.kind === "string" && typeof r.project === "string" ? [r] : [];
    } catch {
      return [];
    }
  });
}
export function merge(...lists: Removal[][]): Removal[] {
  const all = new Map<string, Removal>();
  for (const r of lists.flat()) if (!all.has(id(r))) all.set(id(r), r);
  return [...all.values()].sort((a, b) => a.at.localeCompare(b.at) || id(a).localeCompare(id(b)));
}

export async function readRemovals(dir: string, copy: SecondPlace | null): Promise<Removal[]> {
  const local = await readFile(join(dir, REMOVALS), "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return "";
    throw err;
  });
  const other = copy ? await copy.read(REMOVALS).catch(() => null) : null;
  return merge(parseRemovals(local), parseRemovals(other?.toString("utf8") ?? ""));
}

export async function removalsIn(db: pg.ClientBase | pg.Pool): Promise<Removal[]> {
  if (!(await db.query(`SELECT to_regclass('wf.removals') IS NOT NULL AS there`)).rows[0].there) return [];
  return (await db.query<{ at: Date; kind: Removal["kind"]; project: string; ref: string }>(`SELECT at, kind, project_id AS project, ref FROM wf.removals ORDER BY id`)).rows.map((r) => ({ ...r, at: r.at.toISOString() }));
}

/** Brings the file up to date with the database. Returns how many entries it holds. */
export async function syncRemovals(db: pg.ClientBase | pg.Pool, dir: string, copy: SecondPlace | null): Promise<number> {
  const all = merge(await readRemovals(dir, copy), await removalsIn(db));
  await writeAtomic(join(dir, REMOVALS), all.map((r) => `${JSON.stringify(r)}\n`).join(""));
  if (copy) await copy.put(join(dir, REMOVALS), REMOVALS);
  return all.length;
}
