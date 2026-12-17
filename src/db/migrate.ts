import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool, PoolClient } from "pg";
import { sha256Hex } from "../core/canonical.ts";
import { ConfigError } from "../core/errors.ts";

/**
 * Minimal migration runner. Every migration is a pair of files,
 * NNNN_name.up.sql and NNNN_name.down.sql; an up without a down is refused.
 * Each step runs in its own transaction under an advisory lock, so two
 * runners cannot interleave. Editing an applied migration is detected by
 * checksum and refused.
 */
export type Migration = { version: number; name: string; up: string; down: string; upChecksum: string; downChecksum: string };
export type AppliedMigration = { version: number; name: string; up_checksum: string; down_checksum: string; applied_at: Date };

const FILE = /^(\d{4})_([a-z0-9_]+)\.(up|down)\.sql$/;
const LOCK_KEY = 727_001; // arbitrary, fixed advisory-lock key for migrations
const TABLE = "public.wf_schema_migrations";
const label = (m: { version: number; name: string }) => `${String(m.version).padStart(4, "0")}_${m.name}`;

export async function loadMigrations(dir: string): Promise<Migration[]> {
  const byVersion = new Map<number, { name: string; up?: string; down?: string }>();
  for (const f of (await readdir(dir)).sort()) {
    if (!f.endsWith(".sql")) continue;
    const m = FILE.exec(f);
    if (!m) throw new ConfigError(`migration file "${f}" does not match NNNN_name.(up|down).sql`);
    const version = Number(m[1]);
    const entry = byVersion.get(version) ?? { name: m[2]! };
    if (entry.name !== m[2]) throw new ConfigError(`migration ${version} has two names: ${entry.name}, ${m[2]}`);
    const sql = await readFile(join(dir, f), "utf8");
    if (m[3] === "up") entry.up = sql;
    else entry.down = sql;
    byVersion.set(version, entry);
  }
  const versions = [...byVersion.keys()].sort((a, b) => a - b);
  return versions.map((version, i) => {
    const e = byVersion.get(version)!;
    if (version !== i + 1) throw new ConfigError(`migration versions must be contiguous from 0001; found ${version} at position ${i + 1}`);
    if (e.up === undefined) throw new ConfigError(`migration ${version}_${e.name} has no up file`);
    if (e.down === undefined) throw new ConfigError(`migration ${version}_${e.name} has no down file (every migration needs a rollback)`);
    return { version, name: e.name, up: e.up, down: e.down, upChecksum: sha256Hex(e.up), downChecksum: sha256Hex(e.down) };
  });
}

async function withLock<T>(pool: Pool, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    try {
      await client.query(`CREATE TABLE IF NOT EXISTS ${TABLE} (
        version integer PRIMARY KEY,
        name text NOT NULL,
        up_checksum text NOT NULL,
        down_checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT clock_timestamp())`);
      return await fn(client);
    } finally {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
    }
  } finally {
    client.release();
  }
}

async function applied(client: PoolClient): Promise<AppliedMigration[]> {
  const r = await client.query<AppliedMigration>(`SELECT * FROM ${TABLE} ORDER BY version`);
  return r.rows;
}

function checkIntegrity(all: Migration[], done: AppliedMigration[]): void {
  for (const a of done) {
    const m = all.find((x) => x.version === a.version);
    if (!m) throw new ConfigError(`database has migration ${a.version}_${a.name}, which is missing on disk`);
    if (m.upChecksum !== a.up_checksum || m.downChecksum !== a.down_checksum) {
      throw new ConfigError(`migration ${a.version}_${a.name} was edited after it was applied; write a new migration instead`);
    }
  }
}

export async function migrateUp(pool: Pool, dir: string, target?: number): Promise<number[]> {
  const all = await loadMigrations(dir);
  return withLock(pool, async (client) => {
    const done = await applied(client);
    checkIntegrity(all, done);
    const doneSet = new Set(done.map((d) => d.version));
    const ran: number[] = [];
    for (const m of all) {
      if (doneSet.has(m.version) || (target !== undefined && m.version > target)) continue;
      await client.query("BEGIN");
      try {
        await client.query(m.up);
        await client.query(`INSERT INTO ${TABLE} (version, name, up_checksum, down_checksum) VALUES ($1, $2, $3, $4)`, [
          m.version,
          m.name,
          m.upChecksum,
          m.downChecksum,
        ]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${label(m)} (up) failed: ${(err as Error).message}`, { cause: err });
      }
      ran.push(m.version);
    }
    return ran;
  });
}

export async function migrateDown(pool: Pool, dir: string, steps = 1): Promise<number[]> {
  const all = await loadMigrations(dir);
  return withLock(pool, async (client) => {
    const done = await applied(client);
    checkIntegrity(all, done);
    const ran: number[] = [];
    for (const a of done.reverse().slice(0, steps)) {
      const m = all.find((x) => x.version === a.version)!;
      await client.query("BEGIN");
      try {
        await client.query(m.down);
        await client.query(`DELETE FROM ${TABLE} WHERE version = $1`, [m.version]);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK");
        throw new Error(`migration ${label(m)} (down) failed: ${(err as Error).message}`, { cause: err });
      }
      ran.push(m.version);
    }
    return ran;
  });
}

export async function migrationStatus(pool: Pool, dir: string): Promise<Array<{ version: number; name: string; applied: boolean }>> {
  const all = await loadMigrations(dir);
  return withLock(pool, async (client) => {
    const done = await applied(client);
    checkIntegrity(all, done);
    const set = new Set(done.map((d) => d.version));
    return all.map((m) => ({ version: m.version, name: m.name, applied: set.has(m.version) }));
  });
}
