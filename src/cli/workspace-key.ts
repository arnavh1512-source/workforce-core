import { createPool } from "../db/pool.ts";
import { KeyFileError, masterKeyPath } from "../workspace/file-crypto.ts";
import { createMasterKey, pruneMasterKey, rotateMasterKey } from "../workspace/key-admin.ts";

/**
 * The master key of company files (ADR-0043). Run with an admin connection (PG*).
 *   pnpm workspace:key create   a first key, mode 0600; never replaces one
 *   pnpm workspace:key rotate   a new key version; every company key is wrapped again
 *   pnpm workspace:key prune    removes old versions nothing uses any more
 * The file is WF_WORKSPACE_MASTER_KEY or ~/.workforce/workspace-master.key.
 * Nothing of the key itself is ever printed.
 */
const [what] = process.argv.slice(2);
if (!["create", "rotate", "prune"].includes(what ?? "")) {
  console.error("usage: pnpm workspace:key create | rotate | prune");
  process.exit(2);
}
const path = masterKeyPath();
const pool = createPool();
try {
  if (what === "create") {
    await createMasterKey(pool, path);
    console.log(`made the master key at ${path}. Back it up somewhere separate from the database: without it no stored file can be opened.`);
  } else if (what === "rotate") {
    const r = await rotateMasterKey(pool, path);
    console.log(`key version ${r.version} is in use; ${r.rewrapped} company keys were wrapped with it. Back up ${path} again.`);
  } else {
    const gone = await pruneMasterKey(pool, path);
    console.log(gone.length ? `removed key version(s) ${gone.join(", ")}` : "nothing to remove");
  }
} catch (err) {
  if (!(err instanceof KeyFileError)) throw err;
  console.error(err.message);
  process.exitCode = 2;
} finally {
  await pool.end();
}
