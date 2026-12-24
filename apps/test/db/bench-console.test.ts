import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { loadCases, runJob } from "../../bench/run.ts";
import { RunStore } from "../../bench/store.ts";
import { domainPages } from "../../pages.ts";

/** ADR-0062: the run reader in the real console, on a real console login. */
const PW = "correct horse battery staple";
const login = `wsbn_${randomBytes(3).toString("hex")}`;
let db: TestDb, dir: string, pool: pg.Pool, runner: TestRunner, server: ConsoleServer, base: string, runId: string;
const was = process.env.WF_BENCH_DIR;

beforeAll(async () => {
  db = await freshDb();
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: CONSOLE_ROLES, password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 5 });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-bench-console-"));
  process.env.WF_BENCH_DIR = join(dir, "bench");
  const c = loadCases("front-desk")[0]!;
  runId = (await runJob(new RunStore(), { real: null, ledger: null }, { department: "front-desk", input: c.input, expect: c.expect, caseId: c.id })).id;
  const clients = new ClientRegistry();
  const host = await buildHost(pool, clients);
  runner = new TestRunner({ pool, host, clients });
  server = new ConsoleServer({ pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(pool) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  if (was === undefined) delete process.env.WF_BENCH_DIR;
  else process.env.WF_BENCH_DIR = was;
  await runner?.stop();
  await server?.close();
  await pool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("the run reader in the console", () => {
  it("is not for anyone who is not signed in", async () => {
    for (const path of ["/bench", `/bench/run/${runId}`]) {
      const r = await fetch(`${base}${path}`, { redirect: "manual" });
      expect(r.status).not.toBe(200);
      expect(await r.text()).not.toContain("masala");
    }
    expect((await fetch(`${base}/bench/run/${runId}/label`, { method: "POST", redirect: "manual", body: new URLSearchParams({ label: "good" }) })).ok).toBe(false);
    expect(new RunStore().labels()).toEqual([]);
  });
  it("lists, shows and labels for the owner, with a token on the label", async () => {
    const c = new ConsoleClient(base);
    expect(await c.login("owner", PW)).toBe(303);
    expect((await c.get("/bench")).text).toContain(`/bench/run/${runId}`);
    expect((await c.get(`/bench/run/${runId}`)).text).toContain("Save label");
    expect((await c.post(`/bench/run/${runId}/label`, { label: "good" }, { csrf: "wrong" })).status).toBe(403);
    expect(new RunStore().labels()).toEqual([]);
    expect((await c.post(`/bench/run/${runId}/label`, { label: "good" })).status).toBe(303);
    expect(new RunStore().labels().map((l) => [l.run, l.label, l.who])).toEqual([[runId, "good", "owner"]]);
    const log = await db.pool.query(`SELECT 1 FROM wf.audit_log WHERE action LIKE '%bench_label%'`);
    expect(log.rowCount).toBe(1);
  });
});
