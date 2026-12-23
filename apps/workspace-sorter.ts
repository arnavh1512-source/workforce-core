import { createPool } from "../src/db/pool.ts";
import { sortOnce } from "../src/workspace/sorter.ts";
import { agentLoginProblems } from "../src/workspace/store.ts";

/**
 * Runs the File Sorter (ADR-0048), a process of its own on a login that can
 * only call the agent functions.
 *   pnpm workspace:sorter          looks for new files every few seconds
 *   pnpm workspace:sorter --once   sorts what is waiting and stops
 *   PG* / DATABASE_URL             a login from `pnpm workspace:login <name> agent`
 */
const once = process.argv.includes("--once");
const pool = createPool({ statement_timeout: 10_000, idle_in_transaction_session_timeout: 15_000 });
const problems = await agentLoginProblems(pool);
if (problems.length) {
  console.error(`the File Sorter will not start with this database login:\n- ${problems.join("\n- ")}`);
  await pool.end();
  process.exit(2);
}
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));
do {
  const ran = await sortOnce(pool, { log: (line) => console.error(line) }).catch((err) => {
    console.error(`the File Sorter could not look for work (${(err as { code?: string }).code ?? (err as Error).name})`);
    return 0;
  });
  if (ran || once) console.log(`sorted ${ran} file${ran === 1 ? "" : "s"}`);
  if (!once && !stopping) await new Promise((r) => setTimeout(r, 3000));
} while (!once && !stopping);
await pool.end();
