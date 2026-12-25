import { randomBytes } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createPool } from "../db/pool.ts";
import { provisionLogin } from "../db/logins.ts";

/**
 * Create (or reset) the database login the workspace site runs as: a member of
 * wf_member only. Run it with an admin connection (PG* variables). The password
 * is generated here, written only to a pgpass file with mode 0600 outside the
 * repository, and never printed.
 * Usage: pnpm workspace:login [name]   (default wf_workspace; file WF_WORKSPACE_PGPASS or ~/.workforce/workspace.pgpass)
 *        pnpm workspace:login [name] agent   the agents' login, a member of wf_agent only
 *                                            (default file ~/.workforce/workspace-agent.pgpass)
 *        pnpm workspace:login [name] carrier Dash's login, a member of wf_carrier only
 *                                            (default file ~/.workforce/workspace-carrier.pgpass)
 *        pnpm workspace:login [name] runner  the department agents' login: wf_runner, wf_worker, wf_orchestrator
 *                                            (default file ~/.workforce/workspace-runner.pgpass)
 */
const kind = process.argv[3] === "agent" || process.argv[3] === "carrier" || process.argv[3] === "runner" ? process.argv[3] : "site";
const role = ({ site: ["wf_member"], agent: ["wf_agent"], carrier: ["wf_carrier"], runner: ["wf_runner", "wf_worker", "wf_orchestrator"] } as const)[kind];
const name = process.argv[2] ?? "wf_workspace";
const file = resolve(process.env.WF_WORKSPACE_PGPASS ?? join(homedir(), ".workforce", kind === "site" ? "workspace.pgpass" : `workspace-${kind}.pgpass`));
const repo = resolve(import.meta.dirname, "../..");
if (!relative(repo, file).startsWith("..")) {
  console.error(`refusing to write the password file inside the repository (${file}); choose a path outside it`);
  process.exit(2);
}
const admin = createPool();
try {
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(admin, { name, memberOf: role, password });
  const db = (await admin.query<{ d: string }>(`SELECT current_database() AS d`)).rows[0]!.d;
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `*:*:${esc(db)}:${esc(name)}:${esc(password)}\n`, { mode: 0o600 });
  await rename(tmp, file);
  console.log(`workspace login ${name} is ready (member of ${role.join(", ")} only). Start ${{ site: "the site", agent: "the File Sorter", carrier: "Dash", runner: "the department agents" }[kind]} with PGUSER=${name} PGPASSFILE=${file} pnpm ${{ site: "workspace", agent: "workspace:sorter", carrier: "workspace:carrier", runner: "workspace:agents" }[kind]}`);
} finally {
  await admin.end();
}
