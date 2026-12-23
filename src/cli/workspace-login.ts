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
 */
const agent = process.argv[3] === "agent";
const name = process.argv[2] ?? "wf_workspace";
const file = resolve(process.env.WF_WORKSPACE_PGPASS ?? join(homedir(), ".workforce", agent ? "workspace-agent.pgpass" : "workspace.pgpass"));
const repo = resolve(import.meta.dirname, "../..");
if (!relative(repo, file).startsWith("..")) {
  console.error(`refusing to write the password file inside the repository (${file}); choose a path outside it`);
  process.exit(2);
}
const admin = createPool();
try {
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(admin, { name, memberOf: agent ? "wf_agent" : "wf_member", password });
  const db = (await admin.query<{ d: string }>(`SELECT current_database() AS d`)).rows[0]!.d;
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `*:*:${esc(db)}:${esc(name)}:${esc(password)}\n`, { mode: 0o600 });
  await rename(tmp, file);
  console.log(`workspace login ${name} is ready (member of ${agent ? "wf_agent" : "wf_member"} only). Start ${agent ? "the File Sorter" : "the site"} with PGUSER=${name} PGPASSFILE=${file} pnpm ${agent ? "workspace:sorter" : "workspace"}`);
} finally {
  await admin.end();
}
