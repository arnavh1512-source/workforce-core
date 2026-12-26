import { join, resolve } from "node:path";
import pg from "pg";
import { ask } from "../backup/prompt.ts";
import { targetFromEnv } from "../backup/pg.ts";
import { backupDir, secondPlace, writeAtomic } from "../backup/places.ts";
import { syncRemovals } from "../backup/removals.ts";
import { indiaDay } from "../core/india.ts";
import { askedFor, certificate, countRows, eraseCompany, NotYet } from "../leaving/erase.ts";

/**
 * Erasing a company that leaves (ADR-0099, docs/when-a-company-leaves.md). PG* or DATABASE_URL say
 * which database, with the login that owns it.
 *   pnpm company:erase                        who asked, and from which day it may be done
 *   pnpm company:erase <id>                   shows what goes, asks for the id again, erases it, writes the confirmation
 *   pnpm company:erase <id> --asked "letter of 3 January"
 *                                             notes that the company asked in writing. The fourteen days begin
 * WF_BACKUP_DIR must be set, as for pnpm backup: the list there keeps an older backup from bringing the
 * company back. Only where no backup was ever made: --no-backups.
 */
const [company, ...rest] = process.argv.slice(2);
const at = rest.indexOf("--asked"), written = at < 0 ? undefined : rest[at + 1] ?? "";
const by = process.env.USER ?? "owner", noBackups = rest.includes("--no-backups");

async function main(c: pg.Client): Promise<void> {
  if (!company) {
    const all = (await c.query(`SELECT wf.ws_owner_leaving() AS v`)).rows[0].v as { leaving: Array<{ company: string; at: string; from: string; due: boolean }>; erased: Array<{ company: string; name: string; at: string }> };
    console.log(all.leaving.length ? "Asked to be erased:" : "No company has asked to be erased.");
    for (const l of all.leaving) console.log(`  ${l.company}: asked ${indiaDay(l.at)}, ${l.due ? "may be erased now" : `may be erased from ${indiaDay(l.from)}`}`);
    for (const e of all.erased) console.log(`  erased ${indiaDay(e.at)}: ${e.name} (${e.company})`);
    return;
  }
  if (written !== undefined) {
    await c.query(`SELECT wf.ws_owner_leave_ask($1, $2, $3)`, [by, company, written]);
    const asked = (await askedFor(c, company))!;
    console.log(`Noted. ${asked.name} may be erased from ${indiaDay(asked.from.toISOString())}. Its admins were told and can take it back until then.`);
    return;
  }
  const asked = await askedFor(c, company);
  if (!asked) throw new NotYet(`nobody asked for "${company}" to be erased. If they asked in writing: pnpm company:erase ${company} --asked "how and when"`);
  // Shown to work before anything is erased, not after.
  if (!noBackups) {
    await syncRemovals(c, backupDir(), secondPlace()).catch((err: Error) => {
      throw new NotYet(`the list beside the backups could not be written (${err.message.slice(0, 200)}). Set WF_BACKUP_DIR as for "pnpm backup". If no backup was ever made, add --no-backups`);
    });
  }
  const counts = await countRows(c, company), total = Object.values(counts).reduce((a, b) => a + b, 0);
  console.log(`${asked.name} (${asked.company}) asked on ${indiaDay(asked.askedAt.toISOString())}. ${total} records will be erased for good:`);
  for (const [t, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(8)}  ${t}`);
  console.log(`\nThis cannot be undone. Did they take a copy of their data first?`);
  if ((await ask(`Type the company id to erase it: `)) !== company) return void console.log("Not the same. Nothing was erased.");
  const done = await eraseCompany(c, company, by);
  const file = resolve(`erased-${company}-${indiaDay(done.erasedAt.toISOString())}.txt`);
  await writeAtomic(file, certificate(done, by));
  console.log(`\nErased. The confirmation to send them: ${file}`);
  if (noBackups) return;
  // So that no older backup brings it back.
  try {
    await syncRemovals(c, backupDir(), secondPlace());
    console.log(`Noted beside the backups: ${join(backupDir(), "removals.jsonl")}`);
  } catch (err) {
    console.log(`IMPORTANT: it could not be noted beside the backups (${(err as Error).message.slice(0, 200)}). Run "pnpm backup" now, with WF_BACKUP_DIR set, or restoring an older backup would bring this company back.`);
    process.exitCode = 1;
  }
}

const c = new pg.Client(targetFromEnv());
c.on("error", () => {});
try {
  await c.connect();
  await main(c);
} catch (err) {
  const code = (err as { code?: string }).code;
  console.error(err instanceof NotYet ? `Not done: ${err.message}.` : code === "WF158" ? "Not done: they asked already." : code === "WF151" ? "Not done: there is no such company."
    : code === "WF153" ? "Not done: say how and when they asked." : code === "42501" ? "Not done: this login may not erase. Use the one that owns the database." : `Nothing was erased: ${(err as Error).message}`);
  process.exitCode = 1;
} finally {
  await c.end().catch(() => {});
}
