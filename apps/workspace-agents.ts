import { makeChanges } from "../src/connectors/change.ts";
import { TOOLS } from "../src/connectors/index.ts";
import { readTools } from "../src/connectors/sync.ts";
import { preflightSandbox } from "../src/core/sandbox.ts";
import { createPool } from "../src/db/pool.ts";
import { Queue } from "../src/queue/queue.ts";
import { masterKeyPath, readKeyRing } from "../src/workspace/file-crypto.ts";
import { Runner } from "../src/workspace/runner.ts";
import { runnerLoginProblems, WorkspaceStore } from "../src/workspace/store.ts";
import { departmentAdapters } from "./agent-adapters.ts";

/**
 * Runs the department agents (ADR-0057), one program for all companies, on a
 * login of its own.
 *   pnpm workspace:agents          looks for jobs every few seconds
 *   pnpm workspace:agents --once   runs what is waiting and stops
 *   PG* / DATABASE_URL             a login from `pnpm workspace:login <name> runner`
 *   WF_WORKSPACE_MASTER_KEY        the same key file as the site's
 *   WF_AGENTS_REAL_AI=1            use each company's own key with the real provider (off by default;
 *                                  refused while the monthly spending cap only warns)
 *   WF_SANDBOX=vm|container|...     says that this program runs in a walled-off place (ADR-0027). With real AI and
 *                                  without it, the program warns; when gate sandbox_required is enforced, it refuses
 *   WF_TOOLS=1                     read the tools companies connected (ADR-0069), and make the changes
 *                                  their admins said yes to (ADR-0070). Off by default: then
 *                                  this program reaches no outside tool
 */
// No fallback to any other key (decision 9): each job is given its own company's key and nothing from the environment.
delete process.env.ANTHROPIC_API_KEY;
delete process.env.ANTHROPIC_AUTH_TOKEN;
const once = process.argv.includes("--once");
const pool = createPool({ statement_timeout: 30_000, idle_in_transaction_session_timeout: 30_000 });
const refuse = async (why: string) => {
  console.error(`the department agents will not start: ${why}`);
  await pool.end();
  process.exit(2);
};
const problems = await runnerLoginProblems(pool);
if (problems.length) await refuse(`\n- ${problems.join("\n- ")}`);
const masterKeyFile = masterKeyPath();
try {
  readKeyRing(masterKeyFile);
} catch (err) {
  await refuse((err as Error).message);
}
const realAi = process.env.WF_AGENTS_REAL_AI === "1";
if (realAi && !(await new WorkspaceStore(pool).spendCapEnforced())) await refuse("WF_AGENTS_REAL_AI is on, but the monthly spending cap only warns. Enforce it first, or turn the switch off.");
if (realAi) {
  try {
    for (const w of (await preflightSandbox(new Queue(pool), ["companies of the site"])).warnings) console.error(`warning: ${w}`);
  } catch (err) {
    await refuse((err as Error).message);
  }
}
console.log(realAi ? "real AI is on: each job uses its company's own key" : "real AI is off: every job uses the scripted stand-in and is marked as a test");

const runner = new Runner({ pool, masterKeyFile, adapters: departmentAdapters(), realAi, log: (line) => console.error(line) });
let stopping = false;
process.on("SIGINT", () => (stopping = true));
process.on("SIGTERM", () => (stopping = true));
/** The tools are read beside the jobs, not between them: an answer may take minutes, and the next one may wait for fresh data. */
async function rounds(what: string, round: () => Promise<number>): Promise<void> {
  do {
    try {
      const n = await round();
      if (n || once) console.log(`${what}: ${n}`);
    } catch (err) {
      console.error(`${what}: the round could not be done (${(err as { code?: string }).code ?? (err as Error).name})`);
    }
    if (!once && !stopping) await new Promise((r) => setTimeout(r, 3000));
  } while (!once && !stopping);
}
const tools = process.env.WF_TOOLS === "1" ? () => {
  const o = { pool, masterKeyFile, tools: TOOLS, log: (line: string) => console.error(line) };
  // Approved changes first: what is read next then shows them.
  return rounds("tools changed or read", async () => (await makeChanges(o)) + (await readTools(o)));
} : null;
if (once) await tools?.();
await Promise.all([rounds("jobs ended", () => runner.runOnce()), ...(once || !tools ? [] : [tools()])]);
await pool.end();
