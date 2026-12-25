import { CONSOLE_FONTS } from "../../../src/console/look/assets.ts";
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
import { crawl } from "../../../test/db/crawl.ts";
import { asRoleCommit, createObjective, createTask, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { makers, WORK } from "../../../test/db/outcome-helpers.ts";
import { agents, calls, files } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";
import { loadScene } from "../../../src/console/scene.ts";
import { ownerTownFiles } from "../../owner-town-files.ts";

/**
 * ADR-0055, ADR-0056: every page of the owner's console that can be reached, and
 * the ones typed by hand, for a company that is not his test company. A secret
 * word is in everything the company wrote or its agents made. What a company
 * sends to the owner on purpose (Get help, feedback, an agent request) is not
 * planted: that is written to him.
 */
const SECRET = "zarzuela";
const s = (what: string) => `${SECRET} ${what}`;
const PW = "correct horse battery staple";
/** What the company's agents spent: he sees a limit and a percentage of it, never the amount (ADR-0059). */
const SPENT = "83.7137", SPENT_SHOWN = "83.71";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../../domains/shopify-bi/clients/demo.json"), "utf8"));
let db: TestDb, dir: string, runner: TestRunner, server: ConsoleServer, c: ConsoleClient;
const typed: string[] = [];

beforeAll(async () => {
  db = await freshDb();
  const api = calls(db.pool);
  const mk = makers(db.pool);
  const boss = await api.company("acme"); // the admin the owner invited is "Boss"
  const fay = await api.person(boss, `${SECRET}fay`, ["finance", "sales", "hr"]);
  const file = await files(api).add(fay.token, "finance", `${SECRET}-budget.csv`);
  await api.member("ws_parcel_send_file", fay.token, file, "sales", s("parcel note"));
  await api.member("ws_parcel_send_request", fay.token, "finance", "sales", s("request title"), s("request note"));
  const a = agents(db.pool, api);
  await a.drop(fay.token, "finance", `${SECRET}-drop.txt`, s("words in a file"));
  await a.suggest((await a.claim())!, "finance", { sure: false, why: s("sorter reason") });
  await api.member("ws_ask", fay.token, "hr", s("asked question"));
  await api.member("ws_schedule_set", boss.token, "finance", s("regular work"), "week", 1);
  const d = await mk.diagnosis("acme", { title: s("check title"), summary: s("summary"), claim: s("claim"), files: [`${SECRET}.csv`], tryNext: [s("next")] });
  const lead = await mk.draft("acme", { business: s("Cafe"), body: s("draft body") });
  const job = (await mk.askClaim())!;
  await mk.askFinish(job.ask, job.fence, { ...WORK, title: s("answer title"), answer: s("answer"), agent: s("helper") });
  await mk.dash.run();
  const sales = (await db.pool.query(`SELECT id FROM wf.ws_results WHERE department = 'sales'`)).rows[0]!.id as string;
  await api.member("ws_result_not_right", fay.token, sales, s("why not right"));
  await api.member("ws_stop", boss.token, s("why we stopped"));

  // The pipelines' own tables: a task, an approval, a problem an agent reported, a rule it proposed.
  const run = (await db.pool.query(`SELECT run_id FROM wf.diag_reports WHERE id = $1`, [d.report])).rows[0].run_id as string;
  const figure = (await db.pool.query(`SELECT id FROM wf.diag_results WHERE project_id = 'acme'`)).rows[0].id as string;
  const objective = await createObjective(db.pool, "acme");
  const task = await createTask(db.pool, objective, { project: "acme" });
  await db.pool.query(`UPDATE wf.tasks SET description = $2 WHERE id = $1`, [task, s("task")]);
  await db.pool.query(`UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = $2 WHERE id = $1`, [task, s("cancel reason")]);
  await asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES ($1, $2, 'accept_with_caveats', $3)`, [objective, task, s("approval")]));
  const approval = (await db.pool.query(`SELECT id FROM wf.approvals`)).rows[0].id as string;
  await db.pool.query(`INSERT INTO wf.problem_reports (task_id, objective_id, project_id, kind, detail, reported_by) VALUES ($1, $2, 'acme', 'data_missing', $3, 'w')`, [task, objective, s("problem detail")]);
  await db.pool.query(`INSERT INTO wf.improvement_changes (class, key, project_id, scope, proposed_text, reason, status) VALUES ('client_note', 'k', 'acme', 'client', $1, $2, 'queued')`, [s("rule text"), s("rule reason")]);

  // A rejected report and an escalated task, written straight in (test-only: the guards are set aside).
  const stuck = await createTask(db.pool, objective, { project: "acme" });
  await db.pool.query(`UPDATE wf.tasks SET description = $2 WHERE id = $1`, [stuck, s("stuck task")]);
  const x = await db.pool.connect();
  await x.query(`SET session_replication_role = replica`);
  await x.query(`UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated', idempotency_key = 'plan:draft' WHERE id = $1`, [stuck]);
  await x.query(`INSERT INTO wf.verdicts (task_id, output_version, method, passed, reasons, decision, gate, enforced) VALUES ($1, 1, 'schema', false, $2, 'fail', 'schema', true)`, [stuck, JSON.stringify([s("rejection reason")])]);
  await x.query(`INSERT INTO wf.usage_records (objective_id, project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ($1, 'acme', 'worker', 'claude-sonnet-5-6', 1, 1, $2)`, [objective, SPENT]);
  await x.query(`INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES ('test', 'month_cap_warning', 'acme', $1), ('test', 'spend_cap_alert', $2, $3)`, [
    JSON.stringify({ usedUsd: Number(SPENT), capUsd: 100, agent: "worker" }), stuck,
    JSON.stringify({ mode: "enforce", project: "acme", agent: "worker", taskUsd: Number(SPENT), taskCapUsd: 90, projectMonthUsd: Number(SPENT), projectMonthCapUsd: 100, stopped: false }),
  ]);
  await x.query(`SET session_replication_role = DEFAULT`);
  x.release();

  typed.push(
    `/approvals/${approval}`, `/approvals/${approval}/edit`, `/tasks/${task}`,
    "/diagnosis?client=acme", `/diagnosis/reports/${d.report}`, `/diagnosis/runs/acme/${run}`, `/diagnosis/evidence/acme/${figure}?key=twice`, "/diagnosis/deletion/acme", "/diagnosis/consent/acme", "/diagnosis/upload/acme",
    "/sales?client=acme", `/sales/leads/${lead.lead}`, `/sales/drafts/${lead.draft}`, "/sales/digest/acme", `/sales/leads/${lead.lead}/erase`, "/sales/retention/acme", "/sales/settings/acme",
    "/companies/acme", "/companies/acme/reset-link", "/clients/acme/edit",
  );

  dir = await mkdtemp(join(tmpdir(), "wf-closed-all-"));
  process.env.WF_BENCH_DIR = join(dir, "bench"); // not this machine's own AI trial runs
  const clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "acme", name: "acme" });
  await writeFile(join(dir, "acme.json"), JSON.stringify(clients.get("acme")));
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(db.pool) });
  c = new ConsoleClient(`http://127.0.0.1:${await server.listen(0)}`);
  expect(await c.login("owner", PW)).toBe(303);
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

// The owner's town (ADR-0084): its page, its feed and every file, each held to the same as any page.
const TOWN = ["/town", "/town/feed", ...loadScene("/town", ownerTownFiles()).paths];
const lists = [...TOWN, "/access", "/", "/simple", "/runs", "/verifier", "/costs", "/alerts", "/improvements", "/test-runs", "/import", "/clients", "/stop", "/companies", "/diagnosis", "/sales", "/maker", "/help", "/owner", "/owner/payments", "/owner/dashboard.json", "/owner/worth.csv", "/bench"];

// Sign-in and its files hold nothing of a company; a request and a help message are written to the owner;
// no practice run can exist for a closed company (starting one is refused); an AI trial run is read from the
// bench's own files, made-up companies only, and no company's work is ever written there (ADR-0062).
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const NOT_VISITED = [
  `^\\/help\\/t\\/${UUID}$`, "^\\/login$", "^\\/login\\/code$", `^\\/maker\\/r\\/${UUID}$`,
  "^\\/bench\\/run\\/([a-z0-9-]{1,80})$",
  "^\\/static\\/console\\.css$", ...CONSOLE_FONTS.map((f) => `^\\/static\\/fonts\\/${f.replaceAll(".", "\\.")}$`), "^\\/static\\/passkey\\.js$", "^\\/test-runs\\/([0-9a-f-]{36})$",
];

describe("a closed company in the owner's console", () => {
  it("the planted rejection and stuck task are on the pages that would show them", async () => {
    expect((await c.get("/verifier")).text).toContain(`/tasks/`);
    expect((await c.get("/")).text).toMatch(/Escalated tasks[\s\S]*acme/);
    // The rows with an amount are there, without it.
    expect((await c.get("/costs")).text).toMatch(/acme[\s\S]*84%[\s\S]*80% of the cap reached/);
    expect((await c.get("/alerts")).text).toMatch(/Spend caps[\s\S]*acme[\s\S]*Spend at 80%[\s\S]*acme/);
  });

  it("no page holds a word the company wrote", async () => {
    const pages = await crawl((p) => c.get(p), [...lists, ...typed]);
    expect(pages.size).toBeGreaterThan(30);
    for (const [path, page] of pages) {
      expect(page.status, path).toBeLessThan(500);
      expect(page.text.toLowerCase(), path).not.toContain(SECRET);
      expect.soft(page.text.includes(SPENT_SHOWN), `${path} shows what the company spent`).toBe(false);
    }
    // A page added later must be visited here, or named below with why it holds nothing of theirs.
    const gets = (server as unknown as { routes: Array<{ method: string; path: RegExp }> }).routes.filter((r) => r.method === "GET");
    const missed = gets.filter((r) => ![...pages.keys()].some((p) => r.path.test(p.split("?")[0]!))).map((r) => r.path.source);
    expect(missed.sort()).toEqual(NOT_VISITED.sort());
  });
});
