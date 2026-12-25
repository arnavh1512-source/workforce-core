import { mkdir } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import { createPool } from "../src/db/pool.ts";
import { ClientRegistry } from "../domains/shopify-bi/src/clients.ts";
import { loadOperator } from "../domains/shopify-bi/src/console/auth.ts";
import { customerKeyFromEnv } from "../domains/shopify-bi/src/console/csv-import.ts";
import { consoleLoginProblems } from "../domains/shopify-bi/src/console/db.ts";
import { buildHost } from "../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../domains/shopify-bi/src/console/test-runs.ts";
import { domainPages } from "./pages.ts";
import { sweepHelp } from "../src/help/owner.ts";
import { sweepAccess } from "../src/workspace/access-console.ts";
import { watchBackups } from "../src/backup/watch.ts";

/**
 * The composition root (ADR-0033): the only place that wires several domains
 * together. It starts the operator console (ADR-0025) with each domain's
 * pages registered. `pnpm console:bi-only` starts the BI console alone.
 *
 * Start the operator console (ADR-0025). Settings come from the environment:
 *   WF_CONSOLE_OPERATOR_FILE  operator file from `pnpm console:passwd` (default ~/.workforce/console-operator.json)
 *   WF_CONSOLE_PORT           default 4800
 *   WF_CONSOLE_SECURE_COOKIES=1 behind TLS
 *   WF_BEHIND_PROXY=1         a proxy on this computer stands in front and OVERWRITES X-Forwarded-For
 *                             (docs/hosting.md). Off by default
 *   WF_CONSOLE_HOST           default 127.77.0.1 on Linux (a loopback address of its own, so other local
 *                             programs' cookies for 127.0.0.1 are not shared), 127.0.0.1 elsewhere;
 *                             a non-loopback address needs WF_CONSOLE_ALLOW_NON_LOOPBACK=1
 *   WF_CONSOLE_ALLOWED_HOSTS  extra host names the console may be reached under, comma-separated
 *   WF_CONSOLE_CLIENTS_DIR    client registry folder (default ~/.workforce/clients)
 *   WF_CONSOLE_URL            the address you type, for passkeys (ADR-0054): http://localhost:4800 (with
 *                             WF_CONSOLE_HOST=127.0.0.1) or your own https address. WF_CONSOLE_RP_ID
 *                             only if passkeys should belong to a parent domain of it
 *   WF_WORKSPACE_URL          address of the company site, for invite links on the Companies pages (ADR-0042)
 *   WF_BI_CUSTOMER_KEY        key for customer references in uploaded exports (`openssl rand -hex 32`);
 *                             without it an export with customer ids is refused (ADR-0045)
 *   WF_BACKUP_DIR             where backups are (ADR-0058): shown on the Backups page, and watched
 *   WF_HELP_KEY               key file for help attachments (default ~/.workforce/help-attachments.key),
 *                             the same one the company site uses; never the master key of company files
 *   PG* / DATABASE_URL        database connection: a console login from `pnpm console:login`,
 *                             never a superuser or the schema owner (the console refuses to start)
 * Fakes and fixtures only: no real source or provider is built.
 */
const operatorFile = process.env.WF_CONSOLE_OPERATOR_FILE ?? join(homedir(), ".workforce", "console-operator.json");
const clientsDir = resolve(process.env.WF_CONSOLE_CLIENTS_DIR ?? join(homedir(), ".workforce", "clients"));
await mkdir(clientsDir, { recursive: true, mode: 0o700 });
const pool = createPool();
const problems = await consoleLoginProblems(pool);
if (problems.length) {
  console.error(`the console will not start with this database login:\n- ${problems.join("\n- ")}`);
  await pool.end();
  process.exit(2);
}
const operator = await loadOperator(operatorFile).catch((err: Error) => {
  console.error(`cannot read the operator file ${operatorFile}: ${err.message}\nCreate it with: pnpm console:passwd`);
  process.exit(2);
});
const clients = await ClientRegistry.load(clientsDir);
const host = await buildHost(pool, clients);
const testRunner = new TestRunner({ pool, host, clients });
const allowedHosts = (process.env.WF_CONSOLE_ALLOWED_HOSTS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const server = new ConsoleServer({ pool, clients, clientsDir, operator, host, testRunner, allowedHosts, secureCookies: process.env.WF_CONSOLE_SECURE_COOKIES === "1", trustProxy: process.env.WF_BEHIND_PROXY === "1", customerKey: customerKeyFromEnv(), ...(process.env.WF_CONSOLE_URL ? { publicUrl: process.env.WF_CONSOLE_URL } : {}), ...(process.env.WF_CONSOLE_RP_ID ? { rpId: process.env.WF_CONSOLE_RP_ID } : {}), pages: domainPages(pool, { ...(process.env.WF_WORKSPACE_URL ? { workspaceUrl: process.env.WF_WORKSPACE_URL } : {}), ...(process.env.WF_BACKUP_DIR ? { backupDir: process.env.WF_BACKUP_DIR } : {}) }) });
const defaultHost = platform() === "linux" ? "127.77.0.1" : "127.0.0.1";
if (!process.env.WF_CONSOLE_HOST && defaultHost === "127.0.0.1") {
  console.warn("warning: on this system the console shares 127.0.0.1 with other local programs, which can set cookies for it. See ADR-0025 (residual risks).");
}
const bindHost = process.env.WF_CONSOLE_HOST ?? defaultHost;
const port = await server.listen(Number(process.env.WF_CONSOLE_PORT ?? 4800), bindHost, { allowNonLoopback: process.env.WF_CONSOLE_ALLOW_NON_LOOPBACK === "1" });
const keys = server.passkeyState();
console.log(keys.on ? `passkeys: on, at ${keys.origin} (RP ID ${keys.rpId})` : `passkeys: off. ${keys.why}`);
const resumed = await testRunner.resume();
console.log(`operator console on http://${bindHost}:${port} (${clients.all().length} clients${resumed.length ? `; resumed ${resumed.length} unfinished test runs` : ""})`);
// The Help Agent's watch (ADR-0053): stopped agents, failures, caps, and attachments past their 30 days.
const watch = () => {
  void sweepHelp(pool, operator.username).catch((err: Error) => console.error(`help watch failed: ${err.message.slice(0, 300)}`));
  // Requests for access are deleted after 90 days (ADR-0085).
  void sweepAccess(pool, operator.username).catch((err: Error) => console.error(`access clean-up failed: ${err.message.slice(0, 300)}`));
};
watch();
// Backups (ADR-0058): a failed, late or never practised one becomes an alert in the message box.
const backups = process.env.WF_BACKUP_DIR;
const watchBackup = () => void (backups && watchBackups(pool, operator.username, backups).catch((err: Error) => console.error(`backup watch failed: ${err.message.slice(0, 300)}`)));
watchBackup();
const watchingBackups = setInterval(watchBackup, 5 * 60_000);
const watching = setInterval(watch, 5 * 60_000);
const stop = async () => {
  clearInterval(watching);
  clearInterval(watchingBackups);
  await testRunner.stop();
  await server.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
