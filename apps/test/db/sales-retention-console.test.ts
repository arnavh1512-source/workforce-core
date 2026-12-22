import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { daysField } from "../../../domains/sales/src/console/retention.ts";
import { freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { domainPages } from "../../pages.ts";

/** Sales retention in the console (ADR-0040). Synthetic leads only. */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../../domains/shopify-bi/clients/demo.json"), "utf8"));
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string;
let n = 0;
async function lead(project: string, name: string, days: number): Promise<string> {
  const hash = String(++n).padStart(64, "0");
  const id = (await db.pool.query(
    `INSERT INTO wf.sales_leads (project_id, dedupe_key, business_name, category, city, phone_hash, phone_last4, source, trust, created_at)
     VALUES ($1, $2, $2, 'cafe', 'Ahmedabad', $3, '0001', 'import', 'untrusted', clock_timestamp() - make_interval(days => $4)) RETURNING id`, [project, name, hash, days])).rows[0].id;
  return id;
}
const count = async (project: string) => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_leads WHERE project_id = $1`, [project])).rows[0].n;
const field = (text: string, name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(text)?.[1] ?? "";
beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-sales-ret-"));
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "ret-a", name: "A" });
  await writeFile(join(dir, "ret-a.json"), JSON.stringify(clients.get("ret-a")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool) });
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

describe("Sales retention pages", () => {
  it("need a login and the CSRF token", async () => {
    const id = await lead("ret-a", "Csrf Cafe", 1);
    const anon = new ConsoleClient(base);
    for (const p of ["/sales/retention/ret-a", `/sales/leads/${id}/erase`]) {
      const r = await anon.get(p);
      expect(r.status).toBe(303);
      expect(r.headers.get("location")).toBe("/login");
    }
    const c = await login();
    for (const p of ["/sales/retention/ret-a", "/sales/retention/ret-a/run", `/sales/leads/${id}/erase`]) expect((await c.post(p, { reason: "x", noReply: "1" }, { csrf: "bad" })).status).toBe(403);
    expect(await count("ret-a")).toBe(1);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_retention_settings`)).rows[0].n).toBe(0);
  });

  it("no period: says nothing is ever deleted and offers no delete button; then set, look, delete, and see the log", async () => {
    await lead("ret-a", "Old Cafe", 100);
    const c = await login();
    let p = await c.get("/sales/retention/ret-a");
    expect(p.text).toContain("nothing will ever be deleted");
    expect(p.text).not.toContain("Delete exactly this");
    expect((await c.post("/sales/retention/ret-a", { noReply: "0", replied: "", reason: "x" })).text).toContain("whole days from 1 to 3650");
    expect((await c.post("/sales/retention/ret-a", { noReply: "90", replied: "", reason: " " })).text).toContain("WF118");
    expect((await c.post("/sales/retention/ret-a", { noReply: "90", replied: "", reason: "<b>policy</b> 98765 43210" })).status).toBe(303);
    p = await c.get("/sales/retention/ret-a");
    expect(p.text).toContain("<strong>90 days</strong>");
    expect(p.text).toContain("not chosen: never deleted");
    expect(p.text).toContain("&lt;b&gt;policy&lt;/b&gt;");
    expect(p.text).toMatch(/<td>Leads<\/td><td>1<\/td>/);
    expect(p.text).not.toContain("Old Cafe");
    expect(await count("ret-a")).toBe(2); // looking deletes nothing
    const form = { asOf: field(p.text, "asOf").replace(/&#43;/g, "+"), fingerprint: field(p.text, "fingerprint") };
    await lead("ret-a", "Also Old", 200);
    expect((await c.post("/sales/retention/ret-a/run", { ...form, reason: "monthly" })).text).toContain("changed since you looked");
    expect((await c.post("/sales/retention/ret-a/run", { ...form, asOf: "x'", reason: "monthly" })).text).toContain("changed since you looked");
    p = await c.get("/sales/retention/ret-a");
    expect((await c.post("/sales/retention/ret-a/run", { asOf: field(p.text, "asOf"), fingerprint: field(p.text, "fingerprint"), reason: "monthly, asked by +91 98765 43210" })).status).toBe(303);
    expect(await count("ret-a")).toBe(1);
    p = await c.get("/sales/retention/ret-a");
    expect(p.text).toContain("past its period");
    expect(p.text).toContain("Leads: 2");
    expect(p.text).toContain("Nothing is old enough");
    const kept = (await db.pool.query(`SELECT (SELECT string_agg(x::text, ' ') FROM wf.sales_deletions x) || (SELECT string_agg(x::text, ' ') FROM wf.audit_log x) || (SELECT string_agg(x::text, ' ') FROM wf.sales_retention_settings x) AS s`)).rows[0].s;
    expect(kept).not.toMatch(/98765|Old Cafe|Also Old/);
    expect((await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = 'console:sales_retention_run'`)).rows).toHaveLength(1);
  });

  it("one lead on request: shows what goes, refuses a reason that names it, then deletes only that lead; its client keeps a page", async () => {
    const id = await lead("ret-solo", "Ask <i>Cafe", 1);
    const c = await login();
    expect((await c.get(`/sales/leads/${id}`)).text).toContain(`/sales/leads/${id}/erase`);
    let p = await c.get(`/sales/leads/${id}/erase`);
    expect(p.text).toContain("Ask &lt;i&gt;Cafe");
    const fingerprint = field(p.text, "fingerprint");
    expect((await c.post(`/sales/leads/${id}/erase`, { fingerprint: "0".repeat(64), reason: "asked" })).text).toContain("WF141");
    expect((await c.post(`/sales/leads/${id}/erase`, { fingerprint, reason: "ask <i>cafe asked" })).text).toContain("must not name the lead");
    expect(await count("ret-solo")).toBe(1);
    const r = await c.post(`/sales/leads/${id}/erase`, { fingerprint, reason: "the owner asked by phone" });
    expect(r.headers.get("location")).toBe("/sales/retention/ret-solo");
    expect(await count("ret-solo")).toBe(0);
    p = await c.get("/sales/retention/ret-solo");
    expect(p.text).toContain("one lead, on request");
    expect((await c.get("/sales?client=ret-solo")).text).toContain("/sales/retention/ret-solo");
    expect((await c.get(`/sales/leads/${id}/erase`)).status).toBe(404);
    expect((await c.post(`/sales/leads/${id}/erase`, { fingerprint, reason: "again" })).status).toBe(404);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log x WHERE x::text LIKE '%' || $1 || '%'`, [id])).rows[0].n).toBe(0);
  });

  it("a days field is empty (never), a whole number from 1 to 3650, or refused", () => {
    expect(["", " ", "1", "3650"].map(daysField)).toEqual([null, null, 1, 3650]);
    for (const bad of ["0", "3651", "1.5", "-1", "1e3", "abc", "99999"]) expect(daysField(bad)).toBe("bad");
  });
});
