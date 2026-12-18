/**
 * Add-on E: plant or rotate a client's honeytokens.
 *   pnpm honeytokens:rotate -- --client acme
 * Connects with the PG* variables (an admin connection; it acts as
 * wf_orchestrator). Prints hints only, never a token. The new tokens must also
 * be planted in that client's real decoy places by whoever runs the
 * deployment; until then the fakes in src/testing/honeypots.ts stand in.
 */
import pg from "pg";
import { generateHoneytokens, hint } from "../core/honeytokens.ts";
import { Queue } from "../queue/queue.ts";

const i = process.argv.indexOf("--client");
const client = i > 0 ? process.argv[i + 1] : undefined;
if (!client || !/^[a-z][a-z0-9-]{1,40}$/.test(client)) {
  process.stderr.write("usage: pnpm honeytokens:rotate -- --client <client-id>\n");
  process.exit(2);
}
const pool = new pg.Pool();
try {
  const q = new Queue(pool, { worker: "wf_worker", orchestrator: "wf_orchestrator", human: "wf_human" });
  const tokens = generateHoneytokens(client);
  await q.rotateHoneytokens(client, tokens.map((t) => ({ area: t.area, token: t.token })), `cli:${process.env.USER ?? "operator"}`);
  process.stdout.write(`Rotated ${tokens.length} honeytokens for ${client}: ${tokens.map(hint).join(", ")}\n`);
} finally {
  await pool.end();
}
