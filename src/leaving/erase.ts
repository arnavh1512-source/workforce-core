import type pg from "pg";
import { indiaDay } from "../core/india.ts";
import { erased } from "./tables.ts";

/**
 * Erases a company for good (ADR-0099). Run as the database's owner, from the command line or by a
 * restore: no login of the site, the console or the agents can do this. All of it in one
 * transaction, or nothing. Foreign keys stay on while it runs, so a row that was missed stops it.
 */
export class NotYet extends Error {}
export type Asked = { company: string; name: string; askedAt: Date; from: Date; how: "admin" | "owner" };
export type Erased = { company: string; name: string; askedAt: Date; erasedAt: Date; counts: Record<string, number> };

const there = async (c: pg.ClientBase, tables: readonly string[]): Promise<Set<string>> =>
  new Set((await c.query<{ t: string }>(`SELECT t FROM unnest($1::text[]) AS t WHERE to_regclass('wf.' || t) IS NOT NULL`, [tables])).rows.map((r) => r.t));

/** Children before the rows they point at. Tables that are not in this database yet (an older backup) are left out. */
async function inOrder(c: pg.ClientBase): Promise<Array<[table: string, where: string]>> {
  const all = erased(), exists = await there(c, all.map(([t]) => t));
  const left = new Map(all.filter(([t, , first]) => exists.has(t) && !first).map(([t, w]) => [t, w]));
  const points = (await c.query<{ child: string; parent: string }>(
    `SELECT DISTINCT a.relname AS child, b.relname AS parent FROM pg_constraint k JOIN pg_class a ON a.oid = k.conrelid JOIN pg_class b ON b.oid = k.confrelid
      WHERE k.contype = 'f' AND k.connamespace = 'wf'::regnamespace AND a.oid <> b.oid`)).rows;
  const out: Array<[string, string]> = all.filter(([t, , first]) => first && exists.has(t)).map(([t, w]) => [t, w]);
  while (left.size) {
    const free = [...left.keys()].filter((t) => !points.some((p) => p.parent === t && left.has(p.child))).sort();
    if (!free.length) throw new Error(`these tables point at each other: ${[...left.keys()].join(", ")}`);
    for (const t of free) { out.push([t, left.get(t)!]); left.delete(t); }
  }
  return out;
}

export async function askedFor(c: pg.ClientBase | pg.Pool, company: string): Promise<Asked | null> {
  const r = (await c.query(
    `SELECT l.company, c.name, l.asked_at, l.erase_from, l.asked_by IS NULL AS owner FROM wf.ws_leaving l JOIN wf.ws_companies c ON c.project_id = l.company WHERE l.company = $1`, [company])).rows[0];
  return r ? { company: r.company, name: r.name, askedAt: r.asked_at, from: r.erase_from, how: r.owner ? "owner" : "admin" } : null;
}

/** What is there now, by table: what will go. */
export async function countRows(c: pg.ClientBase, company: string): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const [t, where] of await inOrder(c)) {
    const n = Number((await c.query(`SELECT count(*) AS n FROM wf.${t} WHERE ${where}`, [company])).rows[0].n);
    if (n) counts[t] = n;
  }
  return counts;
}

/** Work that a program holds right now. It ends by itself within minutes. */
const BUSY: ReadonlyArray<[what: string, table: string, where: string]> = [
  ["an agent is working", "ws_jobs", "company = $1 AND state = 'working' AND lease_until > clock_timestamp()"],
  ["the File Sorter is working", "ws_agent_jobs", "company = $1 AND state = 'running' AND lease_until > clock_timestamp()"],
  ["a result is being carried", "ws_errands", "company = $1 AND state = 'carrying' AND lease_until > clock_timestamp()"],
  ["a connected tool is being read", "ws_links", "company = $1 AND lease_until > clock_timestamp()"],
  ["a change in a connected tool is being made", "ws_tool_changes", "company = $1 AND lease_until > clock_timestamp()"],
];

/** The erasing itself, inside the caller's transaction. */
async function wipe(c: pg.ClientBase, company: string): Promise<Record<string, number>> {
  const order = await inOrder(c);
  // Rows that may otherwise never be deleted are guarded by triggers of ours; they are off inside this transaction only.
  const guarded = (await c.query<{ t: string }>(
    `SELECT DISTINCT r.relname AS t FROM pg_trigger g JOIN pg_class r ON r.oid = g.tgrelid WHERE r.relnamespace = 'wf'::regnamespace AND NOT g.tgisinternal AND (g.tgtype & 8) = 8 AND r.relname = ANY($1) ORDER BY 1`,
    [order.map(([t]) => t)])).rows.map((r) => r.t);
  for (const t of guarded) await c.query(`ALTER TABLE wf.${t} DISABLE TRIGGER USER`);
  const counts: Record<string, number> = {};
  // Counted before anything goes: some rows go by themselves with the row they belong to.
  Object.assign(counts, await countRows(c, company));
  for (const [t, where] of order) await c.query(`DELETE FROM wf.${t} WHERE ${where}`, [company]);
  await c.query(`SET CONSTRAINTS ALL IMMEDIATE`);
  for (const t of guarded) await c.query(`ALTER TABLE wf.${t} ENABLE TRIGGER USER`);
  return counts;
}

export async function eraseCompany(c: pg.Client | pg.PoolClient, company: string, by: string): Promise<Erased> {
  await c.query("BEGIN");
  try {
    // Others wait for a moment while the guards are off; if they cannot, this gives up rather than block the site.
    await c.query(`SET LOCAL lock_timeout = '15s'`);
    if (!(await c.query(`SELECT 1 FROM wf.ws_companies WHERE project_id = $1 FOR UPDATE`, [company])).rowCount) throw new NotYet(`there is no company ${company}`);
    const asked = await askedFor(c, company);
    if (!asked) throw new NotYet(`nobody asked for ${company} to be erased`);
    if (!(await c.query(`SELECT $1::timestamptz <= clock_timestamp() AS due`, [asked.from])).rows[0].due) throw new NotYet(`the waiting time runs until ${indiaDay(asked.from.toISOString())}`);
    for (const [what, t, where] of BUSY) if ((await c.query(`SELECT 1 FROM wf.${t} WHERE ${where} LIMIT 1`, [company])).rowCount) throw new NotYet(`${what} for this company. Try again in a few minutes`);
    const counts = await wipe(c, company);
    await c.query(`INSERT INTO wf.removals (kind, project_id) VALUES ('company', $1)`, [company]);
    const erasedAt = (await c.query<{ at: Date }>(
      `INSERT INTO wf.ws_erasures (company, name, asked_at, asked_by, erased_by, counts) VALUES ($1, $2, $3, $4, $5, $6) RETURNING erased_at AS at`, [company, asked.name, asked.askedAt, asked.how, by, counts])).rows[0]!.at;
    await c.query(`INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user, 'workspace_company_erased', $1, $2)`, [company, { by }]);
    await c.query("COMMIT");
    return { company, name: asked.name, askedAt: asked.askedAt, erasedAt, counts };
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

/** For a restore, inside its transaction: the backup may be older than the erasing. True: there was something to erase. */
export async function eraseAgain(c: pg.ClientBase, company: string, at: string): Promise<boolean> {
  const counts = await countRows(c, company);
  delete counts.removals;
  if (!Object.keys(counts).length) return false;
  const name = (await c.query(`SELECT name FROM wf.ws_companies WHERE project_id = $1`, [company])).rows[0]?.name ?? company;
  await wipe(c, company);
  if ((await there(c, ["ws_erasures"])).size) {
    await c.query(`INSERT INTO wf.ws_erasures (company, name, asked_at, asked_by, erased_by, counts) VALUES ($1, $2, $3, 'restore', 'restore', $4)`, [company, name, at, counts]);
    await c.query(`INSERT INTO wf.removals (at, kind, project_id) VALUES ($1, 'company', $2)`, [at, company]);
  }
  return true;
}

/** Each thing counted once: a file's stored contents and its key are rows of their own. */
const PARTS: ReadonlyArray<[words: string, tables: readonly string[]]> = [
  ["files, with their stored contents and the keys that open them", ["ws_files"]],
  ["answers of the agents", ["ws_results"]], ["requests", ["ws_asks"]], ["people, with their sign-ins", ["ws_users"]],
  ["lines of the history of changes", ["ws_changes", "ws_file_changes", "ws_parcel_changes", "ws_result_changes"]],
];
/** The written confirmation, to send to the company. */
export function certificate(e: Erased, owner: string): string {
  const n = (tables: readonly string[]) => tables.reduce((sum, t) => sum + (e.counts[t] ?? 0), 0);
  const total = Object.values(e.counts).reduce((a, b) => a + b, 0), day = (d: Date) => indiaDay(d.toISOString());
  return `CONFIRMATION THAT A COMPANY'S DATA WAS ERASED

Company:   ${e.name} (id ${e.company})
Asked on:  ${day(e.askedAt)}
Erased on: ${day(e.erasedAt)} (Indian time)
Erased by: ${owner}

Everything stored for this company was erased from the running system: ${total} records.
Among them:
${PARTS.map(([words, tables]) => `  - ${n(tables)} ${words}`).join("\n")}

What is left, and for how long:
  - Backups made before this day still hold the data, encrypted. They are used for nothing
    else, and each one is deleted when it reaches its age, the last after one year. If one has
    to be restored before then, the company is erased from it again at once.
  - A note without content that this erasing took place: the company's name and id, the
    dates, and how many records there were.
  - Technical log lines that hold ids only (the company's id, and random ones that lead to
    nobody any more), without a name, an address or any content.
  - Payments received, as the law on accounts requires.
  - What the company sent to others through its own accounts (its AI provider, connected
    tools) is with them, under its own agreements with them.
`;
}
