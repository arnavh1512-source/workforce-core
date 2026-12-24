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
import type { TaskServices } from "../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../test/db/domain-helpers.ts";
import { freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { queueFor } from "../../../test/db/queue-helpers.ts";
import { domainPages } from "../../pages.ts";

/** Sales batch 6 (and the composition root, ADR-0033): the Sales pages in the real console. Nothing is sent. */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../../domains/shopify-bi/clients/demo.json"), "utf8"));
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string, svc: TaskServices;
let draft: string, lead: string;
beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-sales-console-"));
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "owner-biz", name: "Owner" });
  await writeFile(join(dir, "owner-biz.json"), JSON.stringify(clients.get("owner-biz")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  const q = queueFor(db);
  await objectiveFor(q, "owner-biz", chainPlan([{ key: "t1" }]));
  svc = (await claimServices(q, "owner-biz")).services;
  lead = await svc.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: "n:console cafe|ahmedabad", business_name: "Console <b>Cafe</b>", category: "cafe", city: "Ahmedabad", source: "search" }]);
  draft = (await svc.domain!.call<{ id: string }>("d_sales_draft_add", [lead, "whatsapp", "Hi <script>alert(1)</script> call +91 98765 43210. Act now! Reply STOP and I won't message you again.", [], [{ check: "sales.no_fake_urgency", ok: false, problems: ['pressure or urgency ("Act now")'] }]])).id;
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
const status = async () => (await db.pool.query(`SELECT status FROM wf.sales_drafts WHERE id = $1`, [draft])).rows[0].status;

describe("Sales pages in the console", () => {
  it("need a login; the draft is shown as escaped, masked outside text with its failed check and gate mode", async () => {
    expect((await new ConsoleClient(base).get(`/sales/drafts/${draft}`)).status).toBe(303);
    const c = await login();
    const p = await c.get(`/sales/drafts/${draft}`);
    expect(p.status).toBe(200);
    expect(p.text).not.toContain("<script>alert(1)");
    expect(p.text).not.toContain("98765 43210");
    expect(p.text).toContain("sales.no_fake_urgency");
    expect(p.text).toContain("only warns");
    expect(p.text).toContain("Approve this exact text");
    expect(p.text).toContain('<a href="/sales">Sales leads</a>');
  });

  it("approval is bound to the text the owner saw; then 'I sent it manually' is refused while sending is off", async () => {
    const c = await login();
    await c.get(`/sales/drafts/${draft}`);
    const bad = await c.post(`/sales/drafts/${draft}/decide`, { hash: "0".repeat(64), decision: "approve", note: "" });
    expect(bad.text).toContain("WF118");
    expect(await status()).toBe("draft");
    expect((await c.post(`/sales/drafts/${draft}/decide`, { hash: "x", decision: "approve" }, { csrf: "wrong" })).status).toBe(403);
    const page = await c.get(`/sales/drafts/${draft}`);
    const hash = /name="hash" value="([0-9a-f]{64})"/.exec(page.text)![1]!;
    expect((await c.post(`/sales/drafts/${draft}/decide`, { hash, decision: "approve", note: "ok, observe-mode failure noted" })).status).toBe(303);
    expect(await status()).toBe("approved");
    const ev = (await db.pool.query(`SELECT kind FROM wf.sales_pipeline_events WHERE lead_id = $1 ORDER BY id`, [lead])).rows.map((r) => r.kind);
    expect(ev).toContain("checks_observed");
    const after = await c.get(`/sales/drafts/${draft}`);
    expect(after.text).toContain("Sending is switched off for this company");
    expect(after.text).not.toContain("Approve this exact text");
    expect(after.text).not.toContain("I sent it manually</button>");
    const refused = await c.post(`/sales/drafts/${draft}/sent`, {});
    expect(refused.text).toContain("WF121");
    expect(await status()).toBe("approved");
  });

  it("the owner turns sending on (with a reason), then records the manual send; every step is audited", async () => {
    const c = await login();
    await c.get("/sales/settings/owner-biz");
    expect((await c.post("/sales/settings/owner-biz", { enabled: "1", cap: "5", quietStart: "00:00", quietEnd: "00:00", tz: "Asia/Kolkata", note: "" })).text).toContain("a reason");
    expect((await c.post("/sales/settings/owner-biz", { enabled: "1", cap: "5", quietStart: "00:00", quietEnd: "00:00", tz: "Asia/Kolkata", note: "first clients this week" })).status).toBe(303);
    const page = await c.get(`/sales/drafts/${draft}`);
    expect(page.text).toContain("I sent it manually</button>");
    expect(page.text).toContain("The system never sends anything");
    expect((await c.post(`/sales/drafts/${draft}/sent`, {})).status).toBe(303);
    expect(await status()).toBe("sent_manually");
    expect((await c.post(`/sales/drafts/${draft}/sent`, {})).text).toContain("WF116"); // not twice
    const audit = (await db.pool.query(`SELECT action FROM wf.audit_log WHERE action LIKE 'console:sales%' ORDER BY id`)).rows.map((r) => r.action);
    expect(audit).toEqual(["console:sales_draft_approve", "console:sales_send_settings", "console:sales_marked_sent_manually"]);
  });
});
