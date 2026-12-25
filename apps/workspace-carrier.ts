import { createPool } from "../src/db/pool.ts";
import { fetchOnce } from "../src/workspace/messenger.ts";
import { carryOnce, askWorth, makeRegular } from "../src/workspace/carrier.ts";
import { carrierLoginProblems } from "../src/workspace/store.ts";

/**
 * Runs Dash, the carrier (ADR-0055), a process of its own on a login that can
 * only call the carrier functions.
 *   pnpm workspace:carrier          looks for finished work every few seconds
 *   pnpm workspace:carrier --once   carries what is waiting and stops
 *   PG* / DATABASE_URL              a login from `pnpm workspace:login <name> carrier`
 */
const once = process.argv.includes("--once");
const pool = createPool({ statement_timeout: 10_000, idle_in_transaction_session_timeout: 15_000 });
const problems = await carrierLoginProblems(pool);
if (problems.length) {
  console.error(`Dash will not start with this database login:\n- ${problems.join("\n- ")}`);
  await pool.end();
  process.exit(2);
}
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));
do {
  try {
    await makeRegular(pool);
    await askWorth(pool);
    await fetchOnce(pool, (line) => console.error(line));
    const n = await carryOnce(pool, { log: (line) => console.error(line) });
    if (n.delivered || n.returned || once) console.log(`delivered ${n.delivered}, sent back ${n.returned}`);
  } catch (err) {
    console.error(`Dash could not do the round (${(err as { code?: string }).code ?? (err as Error).name})`);
  }
  if (!once && !stopping) await new Promise((r) => setTimeout(r, 3000));
} while (!once && !stopping);
await pool.end();
