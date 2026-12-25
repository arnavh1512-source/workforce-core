import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { hashPassword } from "../../src/console/auth.ts";
import { buildHost } from "../../src/console/host-builder.ts";
import { ConsoleServer } from "../../src/console/server.ts";
import { TestRunner } from "../../src/console/test-runs.ts";
import { ConsoleClient } from "./console-helpers.ts";

/** ADR-0045: the Costs page shows each company's month against its cap, and a person changes the cap there. */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string;
beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-spend-"));
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "spa", name: "SPA" });
  await writeFile(join(dir, "spa.json"), JSON.stringify(clients.get("spa")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  await db.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('sales-only', 'a', 'm', 0, 0, 85)`);
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});
const caps = async () => (await db.pool.query(`SELECT project_id, monthly_cap_usd::float8 AS cap, set_by FROM wf.project_spend_caps ORDER BY project_id`)).rows;

describe("spending caps on the Costs page", () => {
  it("shows used and cap for every company, with the default marked, and saves a change with its reason", async () => {
    const c = new ConsoleClient(base);
    expect(await c.login("owner", PW)).toBe(303);
    const page = await c.get("/costs");
    expect(page.status).toBe(200);
    // A registered client with no spend, and a company only a pipeline has spent for.
    for (const x of ["spa", "sales-only", "$85.00", "$100.00", "85%", "default (a proposal)", "only warns"]) expect(page.text).toContain(x);
    expect((await c.post("/costs/cap", { project: "spa", cap: "40.50", reason: "agreed <b>" })).status).toBe(303);
    expect(await caps()).toEqual([{ project_id: "spa", cap: 40.5, set_by: expect.stringContaining("owner") }]);
    const after = await c.get("/costs");
    expect(after.text).toContain("$40.50");
    expect(after.text).not.toContain("agreed <b>");
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'console:spend_cap_set'`)).rows[0].n).toBe(1);
  });

  it("refuses a change without a reason, a bad amount, no login or no form token", async () => {
    const c = new ConsoleClient(base);
    await c.login("owner", PW);
    await c.get("/costs");
    for (const bad of [{ project: "spa", cap: "5", reason: " " }, { project: "spa", cap: "-1", reason: "r" }, { project: "spa", cap: "1e9", reason: "r" }, { project: "spa", cap: "2000000", reason: "r" }, { project: "", cap: "5", reason: "r" }]) {
      expect((await c.post("/costs/cap", bad)).status).toBe(400);
    }
    expect((await c.post("/costs/cap", { project: "spa", cap: "5", reason: "r" }, { csrf: "wrong" })).status).toBe(403);
    expect((await new ConsoleClient(base).post("/costs/cap", { project: "spa", cap: "5", reason: "r" }, { csrf: null })).status).toBe(401);
    expect((await caps()).map((x) => x.cap)).toEqual([40.5]);
  });
});
