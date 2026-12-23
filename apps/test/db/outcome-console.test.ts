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
import { asRoleCommit, createObjective, createTask, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { makers } from "../../../test/db/outcome-helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";

/**
 * ADR-0055: the app's owner does not see a company's business. Every page is
 * asked for a company ("acme") and for the owner's own test company ("mine"),
 * each holding words that must, and must not, appear.
 */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../../domains/shopify-bi/clients/demo.json"), "utf8"));
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, c: ConsoleClient;
type Seeded = { report: string; run: string; result: string; lead: string; draft: string; task: string; approval: string };
const seeded: Record<"acme" | "mine", Seeded> = {} as never;
const word = (company: string) => `Kumquat${company}`;

async function seed(company: "acme" | "mine"): Promise<Seeded> {
  const mk = makers(db.pool);
  const w = word(company);
  const d = await mk.diagnosis(company, { title: `${w} title`, summary: `${w} summary`, claim: `${w} claim`, files: [`${w}.csv`], tryNext: [`${w} next`] });
  const run = (await db.pool.query(`SELECT run_id FROM wf.diag_reports WHERE id = $1`, [d.report])).rows[0].run_id as string;
  const result = (await db.pool.query(`SELECT id FROM wf.diag_results WHERE project_id = $1`, [company])).rows[0].id as string;
  const s = await mk.draft(company, { business: `${w} Cafe`, body: `${w} body` });
  const objective = await createObjective(db.pool, company);
  const task = await createTask(db.pool, objective, { project: company });
  await db.pool.query(`UPDATE wf.tasks SET description = $2 WHERE id = $1`, [task, `${w} task`]);
  await db.pool.query(`UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = $2 WHERE id = $1`, [task, `${w} reason`]);
  await asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES ($1, $2, 'accept_with_caveats', $3)`, [objective, task, `${w} approval`]));
  const approval = (await db.pool.query(`SELECT id FROM wf.approvals WHERE objective_id = $1`, [objective])).rows[0].id as string;
  return { report: d.report, run, result, lead: s.lead, draft: s.draft, task, approval };
}

beforeAll(async () => {
  db = await freshDb();
  const api = calls(db.pool);
  await api.owner("ws_owner_create_company", "owner", "acme", "Acme");
  await api.owner("ws_owner_create_test_company", "owner", "mine", "Mine");
  seeded.acme = await seed("acme");
  seeded.mine = await seed("mine");
  dir = await mkdtemp(join(tmpdir(), "wf-closed-"));
  const clients = new ClientRegistry();
  for (const id of ["acme", "mine"]) {
    clients.add({ ...DEMO, id, name: id });
    await writeFile(join(dir, `${id}.json`), JSON.stringify(clients.get(id)));
  }
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool, { clients: () => ["acme", "mine"] }) });
  c = new ConsoleClient(`http://127.0.0.1:${await server.listen(0)}`);
  expect(await c.login("owner", PW)).toBe(303);
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const lists = ["/", "/runs", "/verifier", "/costs", "/alerts", "/improvements", "/test-runs", "/import", "/clients", "/stop", "/companies", "/diagnosis", "/sales"];
const about = (company: "acme" | "mine") => {
  const s = seeded[company];
  return [
    `/approvals/${s.approval}`, `/tasks/${s.task}`,
    `/diagnosis?client=${company}`, `/diagnosis/reports/${s.report}`, `/diagnosis/runs/${company}/${s.run}`, `/diagnosis/evidence/${company}/${s.result}?key=twice`,
    `/diagnosis/deletion/${company}`, `/diagnosis/consent/${company}`,
    `/sales?client=${company}`, `/sales/leads/${s.lead}`, `/sales/drafts/${s.draft}`, `/sales/digest/${company}`, `/sales/leads/${s.lead}/erase`, `/sales/retention/${company}`, `/sales/settings/${company}`,
    `/companies/${company}`,
  ];
};

describe("what the owner sees of a company", () => {
  it("no page anywhere holds a word of its business", async () => {
    for (const path of [...lists, ...about("acme")]) {
      const p = await c.get(path);
      expect(p.status, path).toBeLessThan(500);
      expect(p.text.toLowerCase(), path).not.toContain(word("acme").toLowerCase());
    }
  });

  it("his own test company is shown, and marked", async () => {
    let seen = "";
    for (const path of [...lists, ...about("mine")]) seen += (await c.get(path)).text;
    for (const part of ["title", "summary", "claim", "task", "body", "approval", " Cafe"]) expect(seen, part).toContain(`${word("mine")}${part === " Cafe" ? part : ` ${part}`}`);
    for (const path of ["/diagnosis", "/sales", "/companies", "/companies/mine", "/"]) {
      expect((await c.get(path === "/diagnosis" || path === "/sales" ? `${path}?client=mine` : path)).text, path).toMatch(/test compan/i);
    }
  });

  it("shows that its work ran, failed or waits", async () => {
    const home = await c.get("/");
    expect(home.text).toContain("Waiting in companies, not shown to you: acme (1)");
    expect((await c.get("/companies/acme")).text).toContain("Sales drafts");
    expect((await c.get(`/tasks/${seeded.acme.task}`)).text).toContain("CANCELLED");
  });

  it("nothing of a company is decided from the console", async () => {
    await c.get("/companies/acme");
    const s = seeded.acme;
    // The real hash: only the refusal for a company stands between this and an approval.
    const hash = (await db.pool.query(`SELECT content_hash FROM wf.sales_drafts WHERE id = $1`, [s.draft])).rows[0].content_hash as string;
    const posts: Array<[string, Record<string, string>]> = [
      [`/approvals/${s.approval}/decide`, { note: "n" }], [`/approvals/${s.approval}/approve`, { content_hash: "a".repeat(64) }],
      [`/approvals/${s.approval}/reject`, { reason: "r" }], [`/approvals/${s.approval}/edit`, {}],
      [`/sales/drafts/${s.draft}/decide`, { decision: "approve", hash }], [`/sales/drafts/${s.draft}/sent`, {}],
      [`/sales/leads/${s.lead}/outcome`, { outcome: "won" }], [`/sales/leads/${s.lead}/dnc`, { kind: "phone", reason: "r" }],
      [`/sales/leads/${s.lead}/erase`, { fingerprint: "f", reason: "r" }],
      ["/test-runs", { client: "acme", weekStart: "2026-12-14" }],
    ];
    for (const [path, fields] of posts) expect((await c.post(path, fields)).status, path).toBe(403);
    expect((await db.pool.query(`SELECT status FROM wf.approvals WHERE id = $1`, [s.approval])).rows[0].status).toBe("PENDING");
    expect((await db.pool.query(`SELECT status FROM wf.sales_drafts WHERE id = $1`, [s.draft])).rows[0].status).toBe("draft");
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_leads WHERE project_id = 'acme'`)).rows[0].n).toBe(1);
  });

  it("a test company is chosen only when it is made", async () => {
    await c.get("/companies");
    expect((await c.post("/companies", { id: "trial", name: "Trial", test: "yes" })).status).toBe(303);
    expect((await c.get("/companies")).text).toMatch(/trial<\/a> \(your test company\)/);
  });
});
