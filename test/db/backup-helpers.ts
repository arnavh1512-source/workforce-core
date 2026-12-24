import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { sealKeys } from "../../src/backup/keys.ts";
import { openEnvelope } from "../../src/backup/envelope.ts";
import type { Env } from "../../src/backup/places.ts";
import { keyRingFrom, newDataKey, sealBlob, wrapDataKey } from "../../src/workspace/file-crypto.ts";
import { adminConfig, adminQuery, TEMPLATE_DB } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";

/** Every database and login made by these tests starts wf_bk_: the server is shared. */
export const PREFIX = "wf_bk_";
export const PASSPHRASE = "correct horse battery staple";
export const dbName = () => `${PREFIX}${randomBytes(6).toString("hex")}`;

export type Db = { name: string; pool: pg.Pool; drop: () => Promise<void> };
export function openDb(name: string): Db {
  const pool = new pg.Pool({ ...adminConfig(), database: name, max: 6 });
  pool.on("error", () => {});
  return { name, pool, drop: async () => { await pool.end(); await adminQuery(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`); } };
}
export async function makeDb(template = TEMPLATE_DB): Promise<Db> {
  const name = dbName();
  await adminQuery(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  return openDb(name);
}
export async function databaseExists(name: string): Promise<boolean> {
  const c = new pg.Client({ ...adminConfig(), database: "postgres" });
  await c.connect();
  try {
    return Boolean((await c.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [name])).rowCount);
  } finally {
    await c.end();
  }
}
export async function drillDatabases(): Promise<string[]> {
  const c = new pg.Client({ ...adminConfig(), database: "postgres" });
  await c.connect();
  try {
    return (await c.query<{ d: string }>(`SELECT datname AS d FROM pg_database WHERE datname LIKE 'wf\\_bk\\_drill\\_%'`)).rows.map((r) => r.d);
  } finally {
    await c.end();
  }
}

export type World = { root: string; env: Env; envelope: string; master: Buffer; privateKey: () => Promise<string> };
/** A made-up computer: a home with made-up keys, a backup folder, and a keys envelope on a "stick". */
export async function world(o: { seal?: boolean } = {}): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "wf-bk-"));
  const home = join(root, "home");
  await mkdir(join(home, ".workforce", "clients"), { recursive: true });
  const version = Buffer.alloc(4);
  version.writeUInt32BE(1);
  const master = Buffer.concat([version, randomBytes(32)]);
  await writeFile(join(home, ".workforce", "workspace-master.key"), master, { mode: 0o600 });
  await writeFile(join(home, ".workforce", "clients", "demo.json"), "{}");
  const admin = adminConfig();
  const env: Env = {
    HOME: home, PATH: process.env.PATH, WF_BACKUP_DIR: join(root, "backups", "local"), WF_BACKUP_MIN_FREE_MB: "1",
    WF_SALES_CONTACT_KEY: "made-up-contact-key-for-tests",
    ...(admin.host ? { PGHOST: admin.host } : {}), ...(admin.port ? { PGPORT: String(admin.port) } : {}), PGUSER: String(admin.user), ...(typeof admin.password === "string" ? { PGPASSWORD: admin.password } : {}),
  };
  const envelope = join(root, "stick", "keys.envelope");
  if (o.seal !== false) await sealKeys({ env, to: envelope, passphrase: PASSPHRASE });
  return { root, env, envelope, master, privateKey: async () => openEnvelope(PASSPHRASE, (await import("node:fs")).readFileSync(envelope, "utf8")).backupKeys.privateKey };
}
export const target = (database: string) => ({ ...(adminConfig() as { host?: string; port?: number; user?: string; password?: string }), database });

/** A made-up test company of the owner's own, with one real encrypted file. */
export async function testCompanyWithFile(db: Db, master: Buffer, company = "acme") {
  const api = calls(db.pool);
  await api.owner("ws_owner_create_test_company", "owner", company, `Company ${company}`);
  const invite = "a".repeat(63) + "1";
  await api.owner("ws_owner_invite_admin", "owner", company, `boss@${company}.test`, "Boss", invite);
  const boss = await api.accept(invite, company, `boss@${company}.test`);
  const ring = keyRingFrom(master, "test");
  const dataKey = newDataKey();
  const w = wrapDataKey(ring, company, dataKey);
  await api.member("ws_file_key_set", boss.token, w.wrapped, w.masterVersion);
  const blob = randomUUID();
  const sealed = sealBlob(dataKey, company, blob, 1, Buffer.from("made-up file of a made-up company"));
  await api.member("ws_file_add", boss.token, "finance", "made-up.txt", "txt", blob, 1, sealed.nonce, sealed.content);
  return { api, boss };
}
