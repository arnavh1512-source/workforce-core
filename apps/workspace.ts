import { TOOLS } from "../src/connectors/index.ts";
import { loadProjects, suggestable, type Project } from "../src/agents/projects.ts";
import { platform } from "node:os";
import { createPool } from "../src/db/pool.ts";
import { masterKeyPath, readKeyRing } from "../src/workspace/file-crypto.ts";
import { ensureHelpKey, helpKeyPath } from "../src/help/attachment.ts";
import { WorkspaceServer } from "../src/workspace/server.ts";
import { townFiles } from "./town-files.ts";
import { frontFiles } from "./front-files.ts";
import { memberLoginProblems, WorkspaceStore } from "../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../domains/shopify-bi/src/console/auth.ts";

/**
 * Start the company users' site (ADR-0042). A process of its own, separate
 * from the operator console. Settings come from the environment:
 *   WF_WORKSPACE_PORT          default 4810
 *   WF_WORKSPACE_HOST          default 127.78.0.1 on Linux (not the console's address, so their
 *                              cookies stay apart), 127.0.0.1 elsewhere; a non-loopback address
 *                              needs WF_WORKSPACE_ALLOW_NON_LOOPBACK=1
 *   WF_WORKSPACE_URL           the address people use, for invite links (default: the one it listens on)
 *   WF_WORKSPACE_ALLOWED_HOSTS extra host names it may be reached under, comma-separated
 *   WF_WORKSPACE_SECURE_COOKIES=1 behind TLS
 *   WF_BEHIND_PROXY=1          a proxy on this computer stands in front and OVERWRITES X-Forwarded-For
 *                              (docs/hosting.md). Off by default
 *   WF_WORKSPACE_RP_ID         passkeys (ADR-0054): default the host name of WF_WORKSPACE_URL. Decide it
 *                              before the first company joins: changing it makes every passkey useless
 *   WF_WORKSPACE_MASTER_KEY    the master key file for company files (default
 *                              ~/.workforce/workspace-master.key, made by `pnpm workspace:key create`);
 *                              the site does not start without it and never makes one
 *   WF_TOOLS=1                 the connected tools are read (ADR-0069); the same switch as for the agents' program
 *   WF_AGENTS_REAL_AI=1        the department agents may use the real AI provider (ADR-0057). Off by default;
 *                              refused while the monthly spending cap only warns
 *   WF_HELP_KEY                key file for help attachments (default ~/.workforce/help-attachments.key),
 *                              made on first start; back it up with the master key
 *   WF_OWNER_NAME              what companies call the person who runs the app (default "AK", 40 characters at most)
 *   WF_PRODUCT_NAME            the product's name on the public pages (default "Workforce")
 *   WF_CONTACT_EMAIL           where "Ask for access" writes to (default the stand-in hello@example.com)
 *   WF_OWNER_URL               the owner's own door, linked quietly on the sign-in page (not shown when unset)
 *   PG* / DATABASE_URL         a login from `pnpm workspace:login`; anything stronger is refused
 */
const pool = createPool({ statement_timeout: 10_000, idle_in_transaction_session_timeout: 15_000 });
const problems = await memberLoginProblems(pool);
if (problems.length) {
  console.error(`the workspace will not start with this database login:\n- ${problems.join("\n- ")}`);
  await pool.end();
  process.exit(2);
}
const masterKeyFile = masterKeyPath();
try {
  readKeyRing(masterKeyFile);
} catch (err) {
  console.error(`the workspace will not start: ${(err as Error).message}`);
  await pool.end();
  process.exit(2);
}
// A key of its own for help attachments, made on first start; the owner's console reads the same file.
const helpKeyFile = helpKeyPath();
try {
  ensureHelpKey(helpKeyFile);
} catch (err) {
  console.error(`the workspace will not start: ${(err as Error).message}`);
  await pool.end();
  process.exit(2);
}
// ADR-0057: the owner's switch for the real AI provider. Never on unless the monthly cap really stops.
const realAi = process.env.WF_AGENTS_REAL_AI === "1";
if (realAi && !(await new WorkspaceStore(pool).spendCapEnforced())) {
  console.error("the workspace will not start: WF_AGENTS_REAL_AI is on, but the monthly spending cap only warns. Enforce it first (gate spend_caps), or turn the switch off.");
  await pool.end();
  process.exit(2);
}
// ADR-0072: the checked list of free tools. A broken file is said at the start, not found later on a page.
let projects: readonly Project[] = [];
try {
  projects = suggestable(loadProjects());
} catch (err) {
  console.error(`the workspace will not start: the list of free tools cannot be read: ${(err as Error).message}`);
  await pool.end();
  process.exit(2);
}
const allowedHosts = (process.env.WF_WORKSPACE_ALLOWED_HOSTS ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const publicUrl = process.env.WF_WORKSPACE_URL;
const server = new WorkspaceServer({ town: townFiles(), frontFiles: frontFiles(), pool, masterKeyFile, helpKeyFile, passwords: { hash: hashPassword, verify: verifyPassword }, allowedHosts, realAi, projects, tools: TOOLS, toolsOn: process.env.WF_TOOLS === "1", secureCookies: process.env.WF_WORKSPACE_SECURE_COOKIES === "1", trustProxy: process.env.WF_BEHIND_PROXY === "1", ...(process.env.WF_PRODUCT_NAME ? { productName: process.env.WF_PRODUCT_NAME } : {}), ...(process.env.WF_CONTACT_EMAIL ? { contactEmail: process.env.WF_CONTACT_EMAIL } : {}), ...(process.env.WF_OWNER_URL ? { ownerDoor: process.env.WF_OWNER_URL } : {}), ...(publicUrl ? { publicUrl } : {}), ...(process.env.WF_WORKSPACE_RP_ID ? { rpId: process.env.WF_WORKSPACE_RP_ID } : {}) });
const host = process.env.WF_WORKSPACE_HOST ?? (platform() === "linux" ? "127.78.0.1" : "127.0.0.1");
const port = await server.listen(Number(process.env.WF_WORKSPACE_PORT ?? 4810), host, { allowNonLoopback: process.env.WF_WORKSPACE_ALLOW_NON_LOOPBACK === "1" }).catch(async (err: Error) => {
  console.error(`the workspace will not start: ${err.message}`);
  await pool.end();
  process.exit(2);
});
console.log(`workspace on http://${host}:${port}`);
const keys = server.passkeyState();
console.log(keys.on ? `passkeys: on, at ${keys.origin} (RP ID ${keys.rpId})` : `passkeys: off. ${keys.why}`);
// The File Sorter is a program of its own on its own database login (ADR-0048), so this one cannot start it.
console.log(`Start the File Sorter too, in another terminal, or dropped files are not sorted:
  pnpm workspace:login wf_workspace_agent agent      (once: makes its database login)
  PGUSER=wf_workspace_agent PGPASSFILE=~/.workforce/workspace-agent.pgpass pnpm workspace:sorter`);
const stop = async () => {
  await server.close();
  await pool.end();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
