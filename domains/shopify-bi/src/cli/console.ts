import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createPool } from "../../../../src/db/pool.ts";
import { ClientRegistry } from "../clients.ts";
import { loadOperator } from "../console/auth.ts";
import { buildHost } from "../console/host-builder.ts";
import { ConsoleServer } from "../console/server.ts";
import { TestRunner } from "../console/test-runs.ts";

/**
 * Start the operator console (ADR-0025). Settings come from the environment:
 *   WF_CONSOLE_OPERATOR_FILE  operator file from `pnpm console:passwd` (default ~/.workforce/console-operator.json)
 *   WF_CONSOLE_PORT           default 4800
 *   WF_CONSOLE_HOST           default 127.0.0.1 (anything else needs WF_CONSOLE_ALLOW_NON_LOOPBACK=1)
 *   WF_CONSOLE_CLIENTS_DIR    client registry folder (default domains/shopify-bi/clients)
 *   PG* / DATABASE_URL        database connection
 * Fakes and fixtures only: no real source or provider is built.
 */
const operatorFile = process.env.WF_CONSOLE_OPERATOR_FILE ?? join(homedir(), ".workforce", "console-operator.json");
const clientsDir = resolve(process.env.WF_CONSOLE_CLIENTS_DIR ?? join(import.meta.dirname, "../../clients"));
const pool = createPool();
const operator = await loadOperator(operatorFile).catch((err: Error) => {
  console.error(`cannot read the operator file ${operatorFile}: ${err.message}\nCreate it with: pnpm console:passwd`);
  process.exit(2);
});
const clients = await ClientRegistry.load(clientsDir);
const host = await buildHost(pool, clients);
const testRunner = new TestRunner({ pool, host, clients });
const server = new ConsoleServer({ pool, clients, clientsDir, operator, host, testRunner, secureCookies: process.env.WF_CONSOLE_SECURE_COOKIES === "1" });
const bindHost = process.env.WF_CONSOLE_HOST ?? "127.0.0.1";
const port = await server.listen(Number(process.env.WF_CONSOLE_PORT ?? 4800), bindHost, { allowNonLoopback: process.env.WF_CONSOLE_ALLOW_NON_LOOPBACK === "1" });
console.log(`operator console on http://${bindHost}:${port} (${clients.all().length} clients)`);
const stop = async () => {
  await testRunner.stop();
  await server.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
