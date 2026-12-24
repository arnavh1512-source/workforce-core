import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { keyedSecret } from "../../../../src/core/keyed-hash.ts";
import { freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { hashPassword } from "../../src/console/auth.ts";
import { operatorPut } from "../../src/console/db.ts";
import { buildHost } from "../../src/console/host-builder.ts";
import { ConsoleServer } from "../../src/console/server.ts";
import { TestRunner } from "../../src/console/test-runs.ts";
import type { BiHost } from "../../src/host.ts";
import { ConsoleClient, ORDERS_CSV, RETURNS_CSV } from "./console-helpers.ts";

/** T2 (review C2, C15): imports interplay and startup with an inconsistent stored state. */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
let runner: TestRunner, db: TestDb, dir: string, clients: ClientRegistry, host: BiHost, server: ConsoleServer, base: string;
beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-imp-"));
  clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "ia", name: "A", dataSource: { kind: "export" } });
  clients.add({ ...DEMO, id: "ib", name: "B", dataSource: { kind: "export" } });
  clients.add({ ...DEMO, id: "ifk", name: "Fake" });
  for (const c of clients.all()) await writeFile(join(dir, `${c.id}.json`), JSON.stringify(c));
  host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});
const login = async () => {
  const c = new ConsoleClient(base);
  expect(await c.login("owner", PW)).toBe(303);
  return c;
};
const upload = async (c: ConsoleClient, client: string, kind: "orders" | "returns", data: string, extra: Record<string, string> = {}) => {
  if (kind === "orders") return c.importOrders({ client, ...extra }, { name: "orders.csv", data });
  await c.get("/import");
  return c.upload("/import", { client, kind, ...extra }, { name: `${kind}.csv`, type: "text/csv", data });
};
const versions = async (client: string, key: string) => (await db.pool.query(`SELECT COALESCE(max(version), 0)::int AS v FROM wf.project_documents WHERE project_id = $1 AND kind = 'import' AND key = $2`, [client, key])).rows[0].v as number;
const without1004 = ORDERS_CSV.split("\r\n").filter((l) => !l.startsWith("#1004")).join("\r\n");

describe("imports: orders and returns together", () => {
  it("orders that no longer match the stored returns are refused and nothing is stored; the console still starts", async () => {
    const c = await login();
    expect((await upload(c, "ia", "orders", ORDERS_CSV)).status).toBe(200);
    expect((await upload(c, "ia", "returns", RETURNS_CSV)).status).toBe(200);
    const r = await upload(c, "ia", "orders", without1004);
    expect(r.status).toBe(422);
    expect(r.text).toContain("Nothing was stored");
    expect(r.text).toContain("return for unknown order 1004");
    expect(r.text).toContain("Discard the stored returns");
    expect(await versions("ia", "orders")).toBe(1);
    const again = await buildHost(db.pool, clients);
    expect(again.ids()).toContain("ia");
  });

  it("the operator can choose to discard the stored returns with the new orders export", async () => {
    const c = await login();
    const r = await upload(c, "ia", "orders", without1004, { discard_returns: "yes" });
    expect(r.status).toBe(200);
    expect(r.text).toContain("The stored returns were discarded");
    expect(await versions("ia", "orders")).toBe(2);
    expect(await versions("ia", "returns")).toBe(2);
    const orders = await host.forIdentity({ projectId: "ia" }).sources.shopify!.orders({ from: "2026-11-16", to: "2026-11-23" });
    expect(Array.isArray(orders) && orders.map((o) => o.id)).toEqual(["ord_ia-1005", "ord_ia-1001", "ord_ia-1002", "ord_ia-1003", "ord_ia-1006"]); // local days 16 to 23 Nov
  });

  it("an inconsistent stored state never stops startup: that client reports data unavailable, others still work", async () => {
    await operatorPut(db.pool, "ib", "import", "orders", { source: "uploaded export", kind: "orders", range: { from: "2026-11-16", to: "2026-11-23" }, orders: [], rowCount: 0, sha256: "", fileName: "o.csv", uploadedAt: "2026-11-23T00:00:00Z", operator: "t" }, "t", "seed");
    await operatorPut(db.pool, "ib", "import", "returns", { source: "uploaded export", kind: "returns", range: { from: "2026-11-16", to: "2026-11-23" }, returns: [{ orderId: "ord_ib-7", date: "2026-11-17", refund: 100, reason: "" }], rowCount: 1, sha256: "", fileName: "r.csv", uploadedAt: "2026-11-23T00:00:00Z", operator: "t" }, "t", "seed");
    const h = await buildHost(db.pool, clients);
    const got = await h.forIdentity({ projectId: "ib" }).sources.shopify!.orders({ from: "2026-11-16", to: "2026-11-23" });
    expect(got).toEqual({ unavailable: true, reason: expect.stringMatching(/^data unavailable: the stored exports do not fit together: return for unknown order 7/) });
    expect(Array.isArray(await h.forIdentity({ projectId: "ia" }).sources.shopify!.orders({ from: "2026-11-16", to: "2026-11-23" }))).toBe(true);
    expect(Array.isArray(await h.forIdentity({ projectId: "ifk" }).sources.shopify!.orders({ from: "2026-11-16", to: "2026-11-23" }))).toBe(true);
  });

  it("importing for a client whose data source is not an export warns that the data will not be used (review C15)", async () => {
    const c = await login();
    const r = await upload(c, "ifk", "orders", ORDERS_CSV.replaceAll("+0530", "+0530"));
    expect(r.status).toBe(200);
    expect(r.text).toContain('This company\'s data source is "fake", so this export is stored but not used until the source is set to "export".');
  });
});

describe("customer references in an upload (ADR-0045)", () => {
  const KEY = keyedSecret(createHash("sha256").update("console imports, tests only").digest("hex"), "test key", "tests only");
  const withCustomer = "Name,Created at,Total,Payment Method,Customer ID\n#1,2026-11-16 10:15:00 +0530,500,cod,9876543210\n";

  it("without a key the export is refused and nothing is stored", async () => {
    const c = await login();
    const before = await versions("ia", "orders");
    const r = await upload(c, "ia", "orders", withCustomer, { discard_returns: "yes" });
    expect(r.status).toBe(422);
    expect(r.text).toContain("WF_BI_CUSTOMER_KEY");
    expect(await versions("ia", "orders")).toBe(before);
  });

  it("with the console's key the stored reference is keyed, and the number is nowhere", async () => {
    const keyed = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: server.o.operator, host, testRunner: runner, customerKey: KEY });
    const c = new ConsoleClient(`http://127.0.0.1:${await keyed.listen(0)}`);
    try {
      expect(await c.login("owner", PW)).toBe(303);
      expect((await upload(c, "ia", "orders", withCustomer, { discard_returns: "yes" })).status).toBe(200);
      const stored = (await db.pool.query(`SELECT content::text AS t FROM wf.project_documents WHERE project_id = 'ia' AND kind = 'import' AND key = 'orders' ORDER BY version DESC LIMIT 1`)).rows[0].t as string;
      expect(stored).toMatch(/cust_ia-k[0-9a-f]{16}/);
      expect(stored).not.toContain("9876543210");
    } finally {
      await keyed.close();
    }
  });
});
