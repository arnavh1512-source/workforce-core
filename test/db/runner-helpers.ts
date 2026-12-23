import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { departmentAdapters } from "../../apps/agent-adapters.ts";
import { dropLogin, provisionLogin } from "../../src/db/logins.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { carryOnce } from "../../src/workspace/carrier.ts";
import { createKeyFile } from "../../src/workspace/file-crypto.ts";
import { WorkspaceFiles } from "../../src/workspace/files.ts";
import { Runner, type RunnerOptions } from "../../src/workspace/runner.ts";
import { newToken, tokenHash, WorkspaceStore } from "../../src/workspace/store.ts";
import { adminConfig, baseConfig, freshDb, MIGRATIONS, tcpTarget } from "./helpers.ts";
import { calls, fakePassword } from "./workspace-helpers.ts";

/** A workspace with its runner on a real login of its own, as `pnpm workspace:login <name> runner` makes it. */
export async function runnerWorld() {
  // Migrated from scratch: role settings are per database and are not copied from a template.
  const db = await freshDb({ fromTemplate: false });
  await migrateUp(db.pool, MIGRATIONS);
  const login = `login_runner_${randomBytes(3).toString("hex")}`;
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: ["wf_runner", "wf_worker", "wf_orchestrator"], password });
  const pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  const carrier = new pg.Pool({ ...baseConfig(), database: db.name, max: 2, options: "-c role=wf_carrier" });
  const member = new pg.Pool({ ...baseConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  carrier.on("error", () => {});
  member.on("error", () => {});
  const dir = await mkdtemp(join(tmpdir(), "wf-runner-test-"));
  const masterKeyFile = join(dir, "master.key");
  createKeyFile(masterKeyFile);
  const api = calls(db.pool);
  const store = new WorkspaceStore(member);
  const files = new WorkspaceFiles(member, masterKeyFile);
  const lines: string[] = [];
  const runner = (o: Partial<RunnerOptions> = {}) => new Runner({ pool, masterKeyFile, adapters: departmentAdapters(), log: (l) => lines.push(l), ...o });

  /** A company whose admin is signed in with a raw token, as the site would hold it. */
  async function company(id: string) {
    await api.company(id);
    return session(id, `boss@${id}.test`);
  }
  async function session(company: string, email: string) {
    const [u] = await api.lookup(company, email);
    const raw = newToken();
    await api.member("ws_session_create", u!.user_id, u!.password_hash, tokenHash(raw), "c".repeat(43));
    return { company, token: raw, id: u!.user_id! };
  }
  type Who = Awaited<ReturnType<typeof session>>;
  const confirm = async (who: Who) => store.passwordConfirmed(who.token, await store.myPasswordHash(who.token), "ai_key", "", true);
  async function setKey(who: Who, key = `made-up-key-${who.company}-${randomBytes(8).toString("hex")}`) {
    await confirm(who);
    const sealed = await files.sealAiKey(who.token, key);
    await store.aiKeySet(who.token, sealed.version, sealed.nonce, sealed.content, key.slice(-4));
    return key;
  }
  const fixture = (name: string) => readFileSync(resolve(import.meta.dirname, "../../domains/diagnosis/fixtures/synthetic", name));
  async function choose(who: Who, department: string, list: Array<[string, Buffer | string]>, info = "", sector = "") {
    const ids: string[] = [];
    for (const [name, data] of list) ids.push(await files.add(who.token, department, name, Buffer.from(data)));
    await store.runnerSetupSet(who.token, department, ids, info, sector);
    return ids;
  }
  const finance = (who: Who) => choose(who, "finance", [["bank.csv", fixture("shop-bank-signed.csv")], ["sales.csv", fixture("cafe-pos-petpooja.csv")]], "", "cafe");
  const ask = (who: Who, department: string, question = "please") => store.ask(who.token, department, question);
  const line = async (who: Who, id: string) => (await store.outcome(who.token, {})).asks.find((a) => a.id === id)!;
  const carry = () => carryOnce(carrier);
  const results = async (who: Who) => (await store.outcome(who.token, {})).results;
  const rows = async <T = any>(sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows as T[];
  const close = async () => {
    await Promise.all([pool.end(), carrier.end(), member.end()]);
    await db.drop();
    const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
    await admin.connect();
    await dropLogin(admin, login);
    await admin.end();
    await rm(dir, { recursive: true, force: true });
  };
  return { db, pool, api, store, files, runner, lines, masterKeyFile, login, company, session, confirm, setKey, choose, finance, ask, line, carry, results, rows, fixture, close, fakePassword };
}
export type RunnerWorld = Awaited<ReturnType<typeof runnerWorld>>;
