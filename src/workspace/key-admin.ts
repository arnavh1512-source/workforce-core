import type { Pool, PoolClient } from "pg";
import { addKeyVersion, createKeyFile, KeyFileError, readKeyRing, removeKeyVersions, unwrapDataKey, wrapDataKey } from "./file-crypto.ts";

/**
 * Looking after the master key (ADR-0043). These need the database owner's
 * connection, as migrations do; the site's own login can do none of it.
 */
type Wrapped = { company: string; version: number; wrapped: Buffer; master_version: number };

const hasTable = async (q: Pool | PoolClient) => (await q.query(`SELECT to_regclass('wf.ws_file_keys') IS NOT NULL AS there`)).rows[0].there as boolean;

/** Holds the table of data keys still while fn runs, so no key is added or rewrapped meanwhile. */
async function withKeys<T>(pool: Pool, fn: (c: PoolClient, rows: Wrapped[]) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("LOCK TABLE wf.ws_file_keys IN SHARE ROW EXCLUSIVE MODE");
    const rows = (await c.query<Wrapped>(`SELECT company, version, wrapped, master_version FROM wf.ws_file_keys ORDER BY company, version`)).rows;
    const out = await fn(c, rows);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

const audit = (c: PoolClient, action: string, detail: object) =>
  c.query(`INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user, $1, 'workspace master key', $2)`, [action, detail]);

/** A first key. Refused if the database already holds keys wrapped by one: a new file could not open them. */
export async function createMasterKey(pool: Pool, path: string): Promise<void> {
  if ((await hasTable(pool)) && Number((await pool.query(`SELECT count(*) AS n FROM wf.ws_file_keys`)).rows[0].n) > 0) {
    throw new KeyFileError(`this database already has company keys, wrapped by an existing master key. A new key could not open them: restore the key file from your backup to ${path}`);
  }
  createKeyFile(path);
}

/** Adds a key version and wraps every company's data key with it. The files themselves are not touched. */
export async function rotateMasterKey(pool: Pool, path: string): Promise<{ version: number; rewrapped: number }> {
  return withKeys(pool, async (c, rows) => {
    const before = readKeyRing(path);
    // Every data key must open first: nothing is changed with the wrong key file.
    const open = rows.map((r) => ({ ...r, key: unwrapDataKey(before, r.company, r.wrapped, r.master_version) }));
    // The new version is in the file before the database refers to it, and the old one stays:
    // a failure at any point leaves every data key openable.
    const version = addKeyVersion(path);
    const ring = readKeyRing(path);
    for (const r of open) {
      const w = wrapDataKey(ring, r.company, r.key);
      await c.query(`UPDATE wf.ws_file_keys SET wrapped = $3, master_version = $4 WHERE company = $1 AND version = $2`, [r.company, r.version, w.wrapped, w.masterVersion]);
    }
    await audit(c, "workspace_key_rotated", { version, companies: open.length });
    return { version, rewrapped: open.length };
  });
}

/** Removes old key versions that no data key uses. Older database backups then need an older copy of the key file. */
export async function pruneMasterKey(pool: Pool, path: string): Promise<number[]> {
  return withKeys(pool, async (c, rows) => {
    const ring = readKeyRing(path);
    for (const r of rows) unwrapDataKey(ring, r.company, r.wrapped, r.master_version);
    const used = new Set(rows.map((r) => r.master_version));
    const gone = removeKeyVersions(path, [...ring.keys.keys()].filter((v) => v !== ring.current && !used.has(v)));
    if (gone.length) await audit(c, "workspace_key_pruned", { versions: gone });
    return gone;
  });
}
