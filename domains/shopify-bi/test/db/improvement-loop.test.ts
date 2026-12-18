import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FORBIDDEN_CLASSES } from "../../../../src/improve/policy.ts";
import { HeldoutJudge, ImprovementStore } from "../../../../src/improve/store.ts";
import type { Queue } from "../../../../src/queue/queue.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { hashPassword } from "../../src/console/auth.ts";
import { operatorPut } from "../../src/console/db.ts";
import { buildHost } from "../../src/console/host-builder.ts";
import { ConsoleServer } from "../../src/console/server.ts";
import { TestRunner } from "../../src/console/test-runs.ts";
import type { BiHost } from "../../src/host.ts";
import { captureFailures, recordClientReply } from "../../src/improve/capture.ts";
import { ImprovementLoop } from "../../src/improve/loop.ts";
import { draftForPerson } from "../../src/improve/proposer.ts";
import { checkCauses } from "../../src/verification/report-checks.ts";
import { chainPlan, claimSession, objectiveFor } from "./bi-helpers.ts";
import { ConsoleClient } from "./console-helpers.ts";
import { registryOf } from "../helpers.ts";

/** Improvement pass, batch 6: the loop's storage, guards, isolation and console (ADR-0026). */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
let db: TestDb, q: Queue, dir: string, clients: ClientRegistry, host: BiHost, runner: TestRunner, server: ConsoleServer, base: string, store: ImprovementStore;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
  dir = await mkdtemp(join(tmpdir(), "wf-imp-"));
  clients = new ClientRegistry();
  for (const id of ["ma", "mb"]) clients.add({ ...DEMO, id, name: id.toUpperCase(), dataSource: { kind: "fake", seed: id === "ma" ? 5 : 6 } });
  for (const c of clients.all()) await writeFile(join(dir, `${c.id}.json`), JSON.stringify(c));
  host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  store = new ImprovementStore(db.pool);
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

describe("failure capture: one record per outcome, from each source", () => {
  it("verifier rejections, escalations, approval rejections, operator edits and client replies are recorded, categorised, masked and untrusted", async () => {
    // A verifier rejection and an escalation on a report draft.
    const { ids } = await objectiveFor(q, "ma", chainPlan([{ key: "draft" }]));
    const draft = ids.get("draft")!;
    const c1 = await claimSession(q, "ma", registryOf([]), [], []);
    await q.submitOutput(c1.claim, "w-bi", { status: "completed", result: "v1" }, "trusted");
    await q.reviewVersion({ taskId: draft, outputVersion: 1, gate: "acceptance_checks", decision: "fail", method: "acceptance_checks", reasons: ["c1: n1: the report says ₹10.00; recomputed netSales is ₹9.00", 'c2: sections[0].body: states a cause without data: "call +919876543210 because"'], failedCriteria: ["c1", "c2"] });
    const c2 = await claimSession(q, "ma", registryOf([]), [], []);
    await q.submitOutput(c2.claim, "w-bi", { status: "infeasible", result: "cannot" }, "trusted");
    await q.reviewVersion({ taskId: draft, outputVersion: 2, gate: "acceptance_checks", decision: "escalate", method: "acceptance_checks", reasons: ["the producer reported the task infeasible: data unavailable for refunds"], failedCriteria: [] });
    // An approval rejection on a send.
    const o2 = await objectiveFor(q, "ma", chainPlan([{ key: "only" }]));
    const a = await db.pool.query(`INSERT INTO wf.approvals (objective_id, task_id, kind, summary, tool, action_hash, content_hash) VALUES ($1, $2, 'irreversible_action', 's', 'send_whatsapp_report', repeat('a', 64), repeat('b', 64)) RETURNING id`, [o2.objectiveId, o2.ids.get("only")]);
    await asRoleCommit(db.pool, "wf_human", (x) => x.query(`UPDATE wf.approvals SET status = 'REJECTED', rationale = 'the tone is too formal', decided_operator = 'owner' WHERE id = $1`, [a.rows[0].id]));
    // An operator edit of a proposal, and a client reply.
    await operatorPut(db.pool, "ma", "proposal", "winback/2027-01-01", { recipients: [], params: {}, editedBy: "owner" }, "owner", "edited");
    await recordClientReply(store, "ma", "The orders figure is wrong, we had 40 orders. Call me on +919812345678.", { correction: true, ref: "r1" });

    expect(await captureFailures(db.pool, store)).toBe(5);
    expect(await captureFailures(db.pool, store)).toBe(0); // each outcome once
    const f = await store.failures("ma");
    expect(f.map((x) => [x.source, x.category])).toEqual([
      ["client_reply", "wrong_number"],
      ["verifier", "wrong_number"],
      ["verifier", "unsupported_cause"],
      ["escalation", "missing_data"],
      ["approval_rejection", "tone"],
      ["operator_edit", "other"],
    ].sort((x, y) => (f.findIndex((r) => r.source === x[0] && r.category === x[1]) - f.findIndex((r) => r.source === y[0] && r.category === y[1]))));
    expect(JSON.stringify(f)).not.toMatch(/919876543210|919812345678/);
    expect((await db.pool.query(`SELECT DISTINCT trust FROM wf.improvement_failures`)).rows).toEqual([{ trust: "untrusted" }]);
    // The client reply also became a client-memory note, labelled by its source.
    const note = await store.activeArtifact("client_note", "memory", "ma");
    expect(note).toMatchObject({ source_label: "client reply", author: "system" });
    expect(note!.content).toMatch(/^- \(client reply\) The orders figure is wrong/);
  });
});

describe("the database refuses what the loop may never do", () => {
  it("every forbidden class is refused when applied (by the system or anyone), and can only be queued", async () => {
    for (const cls of FORBIDDEN_CLASSES) {
      const cand = draftForPerson(cls, { key: "k", projectId: "ma", text: "change it", reason: "test", category: "other", failures: [] });
      const id = await store.queue({ cls: cand.cls, key: cand.key, projectId: cand.projectId, scope: "client", text: cand.text, reason: cand.reason, failures: [], evaluation: {} });
      await expect(asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`UPDATE wf.improvement_changes SET status = 'applied', applied_by = 'system' WHERE id = $1`, [id]))).rejects.toMatchObject({ code: "WF102" });
      await expect(asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`INSERT INTO wf.improvement_changes (class, key, project_id, scope, proposed_text, reason, status, applied_by) VALUES ($1, 'k', 'ma', 'client', 't', 'r', 'applied', 'operator')`, [cls]))).rejects.toMatchObject({ code: "WF102" });
      await expect(asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.improvement_apply_by_operator($1, 'owner', 'yes')`, [id]))).rejects.toMatchObject({ code: "WF102" });
      await expect(asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`INSERT INTO wf.improvement_artifacts (class, key, project_id, version, content, author, reason) VALUES ($1, 'k', 'ma', 1, 't', 'system', 'r')`, [cls]))).rejects.toThrow(/check constraint/);
    }
  });

  it("a global rule is never applied by the system, and since add-on C no rule is (a person applies it); history is immutable", async () => {
    await expect(asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`INSERT INTO wf.improvement_changes (class, key, scope, proposed_text, reason, status, applied_by) VALUES ('prompt_wording', 'k', 'global', 't', 'r', 'applied', 'system')`))).rejects.toMatchObject({ code: "WF102" });
    const live = { runs: 0, firstPassRate: 0, rejectionRate: 0, editsPerRun: 0 };
    const evidence = (await db.pool.query(`SELECT id FROM wf.improvement_failures ORDER BY id LIMIT 2`)).rows.map((r) => Number(r.id));
    expect(evidence).toHaveLength(2);
    await expect(store.applyAuto({ cls: "prompt_wording", key: "bi-report-agent", projectId: "ma", text: "Rule one.", reason: "test", failures: evidence, evaluation: {}, baselineLive: live })).rejects.toMatchObject({ code: "WF108" });
    const id = await store.queue({ cls: "prompt_wording", key: "bi-report-agent", projectId: "ma", scope: "client", text: "Rule one.", reason: "test", failures: evidence, evaluation: { recommended: true }, baselineLive: live });
    await asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.improvement_apply_by_operator($1, 'owner', 'checked')`, [id]));
    const first = (await store.changes("applied")).find((c) => c.id === id)!;
    await expect(db.pool.query(`DELETE FROM wf.improvement_changes WHERE id = $1`, [first.id])).rejects.toMatchObject({ code: "WF102" });
    await expect(db.pool.query(`UPDATE wf.improvement_artifacts SET content = 'edited' WHERE id = $1`, [first.artifact_id])).rejects.toMatchObject({ code: "WF102" });
  });
});

describe("the held-out set is not readable by the loop", () => {
  it("the loop's role is refused; the judge reads it and hands back aggregates only; re-sampling moves cases", async () => {
    const judge = new HeldoutJudge(db.pool);
    for (let i = 0; i < 20; i++) await judge.add("ma", "unsupported_cause", { projectId: "ma", weekStart: "2026-11-16", defect: "unsupported_cause", n: i }, null);
    for (let i = 0; i < 20; i++) await store.addCase("ma", "golden", "unsupported_cause", { projectId: "ma", weekStart: "2026-11-16", defect: "unsupported_cause", g: i }, null);
    await expect(asRoleCommit(db.pool, "wf_orchestrator", (x) => x.query(`SELECT * FROM wf.eval_heldout`))).rejects.toThrow(/permission denied/);
    await expect(asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT * FROM wf.eval_heldout`))).rejects.toThrow(/permission denied/);
    let seen = 0;
    const r = await judge.evaluate("ma", async (cases) => {
      seen = cases.length;
      return { passRate: { mean: 1, spread: 0, runs: [1] }, catchRate: 1, falsePositives: 0, passedCases: cases.map((c) => String(c.id)) };
    });
    expect(seen).toBe(20);
    expect(r.passedCases).toEqual([]); // not even the case ids come back
    const moved = await judge.resample("ma", 99);
    expect(moved).toBeGreaterThan(0);
    const counts = (await db.pool.query(`SELECT (SELECT count(*)::int FROM wf.eval_heldout WHERE project_id = 'ma') AS h, (SELECT count(*)::int FROM wf.eval_cases WHERE project_id = 'ma' AND set_name = 'golden') AS g`)).rows[0];
    expect(counts.h + counts.g).toBe(40);
    expect(counts.h / 40).toBeGreaterThan(0.1);
    expect(counts.h / 40).toBeLessThan(0.5);
  });
});

describe("client memory", () => {
  it("is used only in that client's tasks, labelled by source, and never stands in for cited data", async () => {
    await store.addClientNote("mb", "Diwali week is always slow for us; sales fell because of the festival.", "operator edit");
    const forMb = (await asRoleCommit(db.pool, "wf_worker", (x) => x.query(`SELECT class, content FROM wf.active_improvements('mb')`))).rows;
    const forMa = (await asRoleCommit(db.pool, "wf_worker", (x) => x.query(`SELECT class, content FROM wf.active_improvements('ma')`))).rows;
    expect(forMb.filter((r) => r.class === "client_note").map((r) => r.content)).toEqual([expect.stringMatching(/^- \(operator edit\) Diwali week/)]);
    expect(JSON.stringify(forMa)).not.toContain("Diwali");
    // A note may never justify a causal claim without cited data: the check still refuses it.
    const report = { type: "weekly", period: "2026-W47", title: "t", sections: [{ heading: "w", body: "Sales fell because of the festival." }], claims: [], causes: [], dataUnavailable: ["Net sales: data unavailable."] };
    expect(checkCauses(report).join()).toMatch(/states a cause without data/);
  });
});

describe("console: every change, its why and effect, and one-click undo", () => {
  it("lists automatic changes with evaluation and live effect; Undo stops the guidance; queued proposals can be applied or rejected", async () => {
    const c = await login();
    let page = await c.get("/improvements");
    expect(page.text).toContain("Applied changes");
    expect(page.text).toContain("prompt_wording bi-report-agent for ma");
    expect(page.text).toContain("Rule one.");
    expect(page.text).toContain("Weekly digest");
    expect(page.text).toContain("Weekly trends (report drafts)");
    expect((await c.get("/")).text).toMatch(/Self-improvement: \d+ proposal\(s\) wait for you \(\d+ recommended: passed every check\); 1 change\(s\) applied and 0 automatic rollback\(s\) in the last 7 days/);
    const applied = (await store.changes("applied")).find((x) => x.project_id === "ma")!;
    expect((await c.post(`/improvements/${applied.id}/undo`, { note: "" })).status).toBe(400);
    expect((await c.post(`/improvements/${applied.id}/undo`, { note: "I prefer the old wording" })).status).toBe(303);
    expect(await store.activeArtifact("prompt_wording", "bi-report-agent", "ma")).toBeNull();
    page = await c.get("/improvements");
    expect(page.text).toContain("undone");
    expect(page.text).toContain("I prefer the old wording");
    // A queued proposal in an allowed class can be applied by a person; one in a forbidden class only closed.
    const evidence = (await db.pool.query(`SELECT id FROM wf.improvement_failures ORDER BY id LIMIT 2`)).rows.map((r) => Number(r.id));
    // Add-on C: a rule with too little evidence cannot be applied, even by a person.
    const thin = await store.queue({ cls: "report_template", key: "weekly", projectId: "ma", scope: "client", text: "One sighting only.", reason: "test", failures: evidence.slice(0, 1), evaluation: { reasons: ["test"] } });
    expect((await c.post(`/improvements/${thin}/apply`, { note: "looks right" })).status).toBe(409);
    const okId = await store.queue({ cls: "report_template", key: "weekly", projectId: "ma", scope: "client", text: "Say data unavailable for every missing figure.", reason: "test", failures: evidence, evaluation: { reasons: ["test"] } });
    page = await c.get("/improvements");
    expect(page.text).toContain("Not changed through this loop (forbidden class)");
    expect((await c.post(`/improvements/${okId}/apply`, { note: "looks right" })).status).toBe(303);
    expect(await store.activeArtifact("report_template", "weekly", "ma")).toMatchObject({ author: "operator", content: "Say data unavailable for every missing figure." });
    const forbidden = (await store.changes("queued")).find((x) => x.class === "permissions")!;
    expect((await c.post(`/improvements/${forbidden.id}/apply`, { note: "please" })).status).toBe(409);
    expect((await c.post(`/improvements/${forbidden.id}/reject`, { note: "no" })).status).toBe(303);
  });
});

describe("console: rule hygiene (add-on C)", () => {
  it("shows the prune report and notices; a person withdraws a notice and re-justifies a rule, each with a reason", async () => {
    const c = await login();
    let page = await c.get("/improvements");
    expect(page.text).toContain("Weekly prune report");
    expect(page.text).toContain("Notices (evidence rules rest on)");
    expect(page.text).toContain("Re-justify");
    const notice = Number((await db.pool.query(`SELECT id FROM wf.improvement_failures WHERE withdrawn_at IS NULL ORDER BY id DESC LIMIT 1`)).rows[0].id);
    expect((await c.post(`/notices/${notice}/withdraw`, { note: " " })).status).toBe(400);
    expect((await c.post(`/notices/${notice}/withdraw`, { note: "the client took it back" })).status).toBe(303);
    page = await c.get("/improvements");
    expect(page.text).toContain("withdrawn: the client took it back");
    const applied = (await store.changes("applied"))[0]!;
    expect((await c.post(`/improvements/${applied.id}/rejustify`, { note: "still needed", days: "0" })).status).toBe(400);
    expect((await c.post(`/improvements/${applied.id}/rejustify`, { note: "still needed", days: "20" })).status).toBe(303);
    const sunset = (await db.pool.query(`SELECT sunset_at FROM wf.improvement_artifacts WHERE id = $1`, [applied.artifact_id])).rows[0].sunset_at as Date;
    expect(Math.round((sunset.getTime() - Date.now()) / 86_400_000)).toBe(20);
  });
});

describe("global rules and stale rules", () => {
  it("a lesson recurring for two clients becomes a global proposal for a person, never applied automatically; unused global rules are flagged", async () => {
    const loop = new ImprovementLoop({ pool: db.pool, host });
    for (const p of ["ma", "mb"]) {
      for (let i = 0; i < 3; i++) await store.recordFailure({ projectId: p, period: null, agentId: "bi-report-agent", versionsUsed: {}, taskId: null, outputVersion: null, source: "client_reply", category: "tone", failedCheck: null, reason: `too much jargon ${i}`, model: null, costUsd: null, operatorNote: null, sourceKey: `tone:${p}:${i}` });
    }
    const t = await loop.tick();
    const global = (await store.changes("queued")).filter((x) => x.scope === "global");
    expect(global.length).toBe(1);
    expect(global[0]).toMatchObject({ class: "prompt_wording", project_id: null });
    expect(t.considered.filter((x) => x.changeId === global[0]!.id)).toEqual([expect.objectContaining({ applied: false, reasons: ["a global rule is promoted only by a person"] })]);
    expect((await store.changes()).filter((x) => x.scope === "global" && x.applied_by === "system")).toEqual([]);
    // A person promotes it; a rule nobody has used for 30 days is flagged for pruning.
    await asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.improvement_apply_by_operator($1, 'owner', 'agreed')`, [global[0]!.id]));
    const stale = await new ImprovementLoop({ pool: db.pool, host, now: () => new Date(Date.now() + 31 * 86_400_000) }).staleRules();
    expect(stale.map((s) => s.key)).toEqual(["bi-report-agent"]);
  });
});
