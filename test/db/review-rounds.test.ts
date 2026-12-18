import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { validatePlan, type PlannerOutput, type ValidatedPlan } from "../../src/orchestrator/plan.ts";
import type { PriceTable } from "../../src/providers/pricing.ts";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { freshDb, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, queueFor } from "./queue-helpers.ts";

/** Improvement pass, batch 1: completion checks and loop limits (ADR-0026). */
let db: TestDb;
let q: Queue;
let orch: Orchestrator;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
  orch = new Orchestrator({ queue: q, definitions: new Map(), registry: new ToolRegistry(), providerFor: () => { throw new Error("no model in this test"); }, prices: {} as PriceTable });
});
afterAll(async () => db?.drop());

const LIMITS = { maxTasks: 20, defaultAgent: "worker", taskAgents: new Set(["worker"]) };
function persist(raw: PlannerOutput): ValidatedPlan {
  const v = validatePlan(raw, LIMITS);
  if (!v.ok) throw new Error(v.problems.join("; "));
  return v.plan;
}
async function claimStart(worker = "w"): Promise<Claim> {
  const c = await q.claim(worker, 30, { project: lastProject });
  if (!c) throw new Error("nothing to claim");
  await q.start(c, worker);
  return c;
}
const status = async (t: string) => (await db.pool.query(`SELECT status, correction_round FROM wf.tasks WHERE id = $1`, [t])).rows[0];
const lastVerdict = async (t: string) => (await db.pool.query(`SELECT decision, reasons, failed_criteria FROM wf.verdicts WHERE task_id = $1 AND enforced ORDER BY id DESC LIMIT 1`, [t])).rows[0];

/** An author writes the artifact; an editor changes it and is judged on it. */
async function authorThenEditor(authorText: string, editorCriteria: PlannerOutput["tasks"][number]["acceptanceCriteria"], style: number[] = []) {
  const o = await newObjective(q);
  const plan = persist({
    mode: "sequential", delegationReason: "independent_parallel_work", estimatedTokenMultiple: 2,
    tasks: [
      { key: "author", description: "write", dependsOn: [], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }], artifacts: [{ name: "doc", access: "write" }] },
      { key: "editor", description: "edit", dependsOn: ["author"], acceptanceCriteria: editorCriteria, artifacts: [{ name: "doc", access: "write" }] },
    ],
  });
  for (const i of style) plan.tasks[1]!.criteria[i] = { ...plan.tasks[1]!.criteria[i]!, kind: "style" }; // a domain plan may mark style; a planner cannot
  const ids = await q.persistPlan(o, plan);
  const a = await claimStart("wa");
  await q.artifactCreate(a, "wa", "doc", authorText);
  await q.submitOutput(a, "wa", { status: "completed", result: "written" }, "trusted");
  await orch.reviewPending(o);
  expect((await status(ids.get("author")!)).status).toBe("COMPLETED");
  return { o, editor: ids.get("editor")! };
}
async function edit(o: string, text: string) {
  const e = await claimStart("we");
  const head = (await db.pool.query(`SELECT head_version FROM wf.artifacts WHERE objective_id = $1 AND name = 'doc'`, [o])).rows[0].head_version as number;
  await q.artifactWrite(e, "we", "doc", head, text);
  await q.submitOutput(e, "we", { status: "completed", result: "edited" }, "trusted");
  await orch.reviewPending(o);
}

describe("findings are tagged: new, pre-existing or style", () => {
  it("a problem already in the state before the task is reported but never blamed on the task", async () => {
    const { o, editor } = await authorThenEditor("draft TODO", [
      { text: "no TODO", check: { type: "not_contains", value: "TODO" }, artifact: "doc" },
      { text: "has a total", check: { type: "contains", value: "Total:" }, artifact: "doc" },
    ]);
    await edit(o, "Total: 3 TODO");
    expect((await status(editor)).status).toBe("COMPLETED");
    const v = await lastVerdict(editor);
    expect(v.decision).toBe("pass");
    expect(v.reasons).toEqual([expect.stringMatching(/^pre-existing \(not caused by this change, not blamed\): c1: contains forbidden text "TODO"/)]);
  });

  it("a problem the task introduced is new and fails it", async () => {
    const { o, editor } = await authorThenEditor("draft Total: 1", [
      { text: "keeps the total", check: { type: "contains", value: "Total:" }, artifact: "doc" },
      { text: "no TODO", check: { type: "not_contains", value: "TODO" }, artifact: "doc" },
    ]);
    await edit(o, "draft TODO");
    const v = await lastVerdict(editor);
    expect(v.decision).toBe("fail");
    expect(v.failed_criteria).toEqual(["c1", "c2"]);
  });

  it("style findings are dropped: they never fail a task and are not sent back", async () => {
    const { o, editor } = await authorThenEditor("draft", [
      { text: "has a total", check: { type: "contains", value: "Total:" }, artifact: "doc" },
      { text: "short wording", check: { type: "max_length", value: 5 }, artifact: "doc" },
    ], [1]);
    await edit(o, "Total: 12, written at length");
    const v = await lastVerdict(editor);
    expect(v.decision).toBe("pass");
    expect(JSON.stringify(v.reasons)).not.toContain("c2");
  });
});

describe("review rounds are capped", () => {
  it("a task never goes past its correction rounds (3); at the cap it escalates with everything that was tried", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, persist({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: [
      { text: "a", check: { type: "contains", value: "A" } }, { text: "b", check: { type: "contains", value: "B" } }, { text: "c", check: { type: "contains", value: "C" } }, { text: "d", check: { type: "contains", value: "D" } },
    ] }] }));
    const t = ids.get("only")!;
    // Progress each round (different criteria fail), so neither oscillation nor repeated failure stops it early.
    const outputs = ["BCD", "ACD", "ABD", "ABC", "never"];
    const rounds: number[] = [];
    for (const text of outputs) {
      const s = await status(t);
      if (s.status !== "READY") break;
      const c = await claimStart();
      await q.submitOutput(c, "w", { status: "completed", result: text }, "trusted");
      await orch.reviewPending(o);
      rounds.push((await status(t)).correction_round);
    }
    expect(rounds).toEqual([1, 2, 3, 3]);
    expect(await status(t)).toEqual({ status: "BLOCKED", correction_round: 3 });
    await expect(db.pool.query(`UPDATE wf.tasks SET correction_round = 4 WHERE id = $1`, [t])).rejects.toThrow();
    const esc = await q.messages(o, { type: "escalation" });
    expect(esc).toHaveLength(1);
    expect(esc[0]!.payload).toMatchObject({ kind: "correction_limit", rounds: 3 });
    const tried = (esc[0]!.payload as { tried: Array<{ version: number; failedCriteria: string[] }> }).tried;
    expect(tried.map((x) => [x.version, x.failedCriteria])).toEqual([[1, ["c1"]], [2, ["c2"]], [3, ["c3"]], [4, ["c4"]]]);
  });
});
