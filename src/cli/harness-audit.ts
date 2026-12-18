import { readdir, readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createPool } from "../db/pool.ts";
import { auditDatabase, fakeSteps, renderQualityLog, runAb, type HarnessItem } from "../quality/harness.ts";
import { SEEDED_CASES } from "../testing/seeded-corpus.ts";

/**
 * pnpm harness:audit [-- --db] [-- --write]
 * Lists every role, gate and extra review step with cost per run, how often
 * it changed an outcome and how often it was a false alarm, and runs the
 * fixture A/B (each step off and on). Report only: it never removes or
 * switches off anything. --db reads runs from the database (PG* variables);
 * --write updates the quality log, docs/quality/harness-log.md.
 */
const repo = resolve(import.meta.dirname, "../..");
const args = new Set(process.argv.slice(2));

async function roles(): Promise<Array<{ id: string; role: string }>> {
  const dirs = [join(repo, "definitions/agents"), ...(await readdir(join(repo, "domains"))).map((d) => join(repo, "domains", d, "agents"))];
  const out: Array<{ id: string; role: string }> = [];
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = (await readdir(dir)).filter((f) => f.endsWith(".json"));
    } catch {
      continue;
    }
    for (const f of files.sort()) {
      const d = JSON.parse(await readFile(join(dir, f), "utf8")) as { id: string; role: string };
      out.push({ id: d.id, role: d.role });
    }
  }
  return out;
}

const ab = await runAb(SEEDED_CASES, fakeSteps());
let db: HarnessItem[] | null = null;
if (args.has("--db")) {
  const pool = createPool();
  try {
    db = await auditDatabase(pool, await roles());
    await pool.query(`SELECT wf.audit_event($1, $2, $3)`, ["harness_audit", "harness", JSON.stringify({ items: db.length, candidates: db.filter((x) => x.candidateToRemove).map((x) => x.id) })]).catch(() => {});
  } finally {
    await pool.end();
  }
}
const at = new Date().toISOString();
const log = renderQualityLog(db, ab, at);
console.log(log);
if (args.has("--write")) {
  const file = join(repo, "docs/quality/harness-log.md");
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, log + "\n");
  console.error(`wrote ${file}`);
}
