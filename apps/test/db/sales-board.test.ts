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
import { auditSite } from "../../../domains/sales/src/audit.ts";
import { leadContact } from "../../../domains/sales/src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../../domains/sales/src/fakes.ts";
import { fakeWeb } from "../../../domains/sales/src/fakes.ts";
import { recordAudit, recordScore } from "../../../domains/sales/src/record.ts";
import { scoreLead } from "../../../domains/sales/src/score.ts";
import { fetchLeadSite } from "../../../domains/sales/src/tools.ts";
import type { TaskServices } from "../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../test/db/domain-helpers.ts";
import { freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { queueFor } from "../../../test/db/queue-helpers.ts";
import { domainPages } from "../../pages.ts";

/** Sales batch 7: the board, lead detail and weekly digest in the console. */
const PW = "correct horse battery staple";
const NOW = new Date("2026-12-10T10:00:00Z");
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../../domains/shopify-bi/clients/demo.json"), "utf8"));
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, base: string, svc: Record<string, TaskServices> = {};
let lead: string, other: string;
beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-sales-board-"));
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "board-a", name: "A" });
  await writeFile(join(dir, "board-a.json"), JSON.stringify(clients.get("board-a")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  const q = queueFor(db);
  for (const p of ["board-a", "board-b"]) {
    await objectiveFor(q, p, chainPlan([{ key: "t1" }]));
    svc[p] = (await claimServices(q, p, `w-${p}`)).services;
  }
  const c = leadContact({ phone: "+91 90000 10001", website: "https://smiledental-ahd.in" }, SECRET);
  lead = await svc["board-a"]!.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: "d:smiledental-ahd.in", business_name: "Smile Dental Care", category: "dental_clinic", city: "Ahmedabad", source: "search", ...c }]);
  await svc["board-a"]!.domain!.call("d_sales_fact_add", [lead, "about", "Dental clinic in Navrangpura <img src=x onerror=alert(1)>", "https://smiledental-ahd.in/", "2026-12-10T10:00:00Z"], { untrusted: true });
  const audit = auditSite(await fetchLeadSite(fakeWeb(() => NOW).fetcher, "smiledental-ahd.in", "a"), NOW);
  await recordAudit(svc["board-a"]!.domain!, lead, audit);
  await recordScore(svc["board-a"]!.domain!, lead, scoreLead({ category: "dental_clinic", city: "Ahmedabad" }, audit));
  await svc["board-a"]!.domain!.call("d_sales_lead_add", [{ dedupe_key: "n:hostile name|ahmedabad", business_name: "<script>alert('board')</script> Cafe", category: "cafe", city: "Ahmedabad", source: "import" }]);
  other = await svc["board-b"]!.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: "n:other|surat", business_name: "Other Client Lead", category: "cafe", city: "Surat", source: "import" }]);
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

describe("Sales board, lead and digest", () => {
  it("the board shows one client at a time, by status, with scores; a client picker", async () => {
    const c = await login();
    const p = await c.get("/sales?client=board-a");
    expect(p.status).toBe(200);
    expect(p.text).toContain("Smile Dental Care");
    expect(p.text).toMatch(/scored<\/strong> \(1\)/);
    expect(p.text).not.toContain("Other Client Lead");
    expect(p.text).not.toContain("<script>alert('board')");
    expect(p.text).toContain("&lt;script&gt;");
    expect(p.text).toContain(`href="/sales?client&#61;board-b"`);
    expect((await c.get("/sales?client=board-b")).text).toContain("Other Client Lead");
    expect((await c.get("/sales?client=nope")).status).toBe(200);
  });

  it("lead detail: facts with their page, audit with evidence, score breakdown; outside text escaped; no full number", async () => {
    const c = await login();
    const p = await c.get(`/sales/leads/${lead}`);
    expect(p.text).toContain("https://smiledental-ahd.in/");
    expect(p.text).not.toContain("<img src=x");
    expect(p.text).toContain("Online booking or enquiry form");
    expect(p.text).toContain("missing: Online booking or enquiry form");
    expect(p.text).toContain("phone ending 0001");
    expect(p.text).not.toMatch(/90000 ?10001|9000010001/);
  });

  it("the owner records a reply, then blocks the number; the lead leaves the pipeline; both audited", async () => {
    const c = await login();
    await c.get(`/sales/leads/${lead}`);
    expect((await c.post(`/sales/leads/${lead}/outcome`, { outcome: "replied", note: "asked for prices" })).status).toBe(303);
    expect((await db.pool.query(`SELECT status FROM wf.sales_leads WHERE id = $1`, [lead])).rows[0].status).toBe("replied");
    expect((await c.post(`/sales/leads/${lead}/dnc`, { kind: "phone", reason: "" })).text).toContain("required is missing");
    expect((await c.post(`/sales/leads/${lead}/dnc`, { kind: "phone", reason: "said stop on WhatsApp" })).status).toBe(303);
    expect((await db.pool.query(`SELECT status FROM wf.sales_leads WHERE id = $1`, [lead])).rows[0].status).toBe("do_not_contact");
    const page = await c.get(`/sales/leads/${lead}`);
    expect(page.text).not.toContain("They replied</button>");
    const audit = (await db.pool.query(`SELECT action FROM wf.audit_log WHERE action IN ('console:sales_lead_outcome', 'console:sales_do_not_contact')`)).rows.length;
    expect(audit).toBe(2);
    expect((await c.post(`/sales/leads/${other}/outcome`, { outcome: "won" }, { csrf: "bad" })).status).toBe(403);
  });

  it("the weekly digest counts this week's events and shows what observe mode recorded", async () => {
    const c = await login();
    const p = await c.get("/sales/digest/board-a");
    expect(p.status).toBe(200);
    expect(p.text).toMatch(/<td>added<\/td><td>2<\/td>/);
    expect(p.text).toMatch(/<td>replied<\/td><td>1<\/td>/);
    expect(p.text).toMatch(/<td>doNotContact<\/td><td>1<\/td>/);
    expect(p.text).toContain("nothing is estimated");
    const old = await c.get("/sales/digest/board-a?week=2026-01-05");
    expect(old.text).toMatch(/<td>added<\/td><td>0<\/td>/);
  });
});
