import { randomBytes } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createPool } from "../../../../src/db/pool.ts";
import { CONSOLE_ROLES, provisionLogin } from "../../../../src/db/logins.ts";

/**
 * Create (or reset) the database login the operator console runs as (review C5):
 * a member of wf_human, wf_orchestrator and wf_worker only, never a superuser
 * and never the schema owner. Run it with an admin connection (PG* variables).
 * The password is generated here, written only to a pgpass file with mode 0600
 * outside the repository, and never printed.
 * Usage: pnpm console:login [name]   (default name wf_console; file WF_CONSOLE_PGPASS or ~/.workforce/console.pgpass)
 */
const name = process.argv[2] ?? "wf_console";
const file = resolve(process.env.WF_CONSOLE_PGPASS ?? join(homedir(), ".workforce", "console.pgpass"));
const repo = resolve(import.meta.dirname, "../../../..");
if (!relative(repo, file).startsWith("..")) {
  console.error(`refusing to write the password file inside the repository (${file}); choose a path outside it`);
  process.exit(2);
}
const admin = createPool();
try {
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(admin, { name, memberOf: CONSOLE_ROLES, password });
  const db = (await admin.query<{ d: string }>(`SELECT current_database() AS d`)).rows[0]!.d;
  const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, `*:*:${esc(db)}:${esc(name)}:${esc(password)}\n`, { mode: 0o600 });
  await rename(tmp, file);
  console.log(`console login ${name} is ready (member of ${CONSOLE_ROLES.join(", ")}). Start the console with PGUSER=${name} PGPASSFILE=${file} pnpm console`);
} finally {
  await admin.end();
}
