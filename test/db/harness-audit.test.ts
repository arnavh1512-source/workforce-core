import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validatePlan } from "../../src/orchestrator/plan.ts";
import { auditDatabase } from "../../src/quality/harness.ts";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import { freshDb, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, queueFor } from "./queue-helpers.ts";

/** Improvement pass, batch 3: harness audit from recorded runs (ADR-0026). */
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

describe("harness audit from the database", () => {
  it("counts runs, changed outcomes and false alarms per gate, and marks gates that never changed anything", async () => {
    const o = await newObjective(q);
    const v = validatePlan({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: [{ text: "total", check: { type: "contains", value: "Total:" } }] }] }, { maxTasks: 5, defaultAgent: "worker", taskAgents: new Set(["worker"]) });
    if (!v.ok) throw new Error("plan");
    const t = (await q.persistPlan(o, v.plan)).get("only")!;
    const claim = async () => {
      const c = (await q.claim("w", 30, { project: lastProject })) as Claim;
      await q.start(c, "w");
      return c;
    };
    // v1: the enforcing gate fails it (changed outcome); the quorum observation agrees (no change).
    let c = await claim();
    await q.submitOutput(c, "w", { status: "completed", result: "no total" }, "trusted");
    await q.recordObservation({ taskId: t, outputVersion: 1, gate: "quorum", decision: "fail", reasons: ["x"], failedCriteria: ["c1"] });
    await q.reviewVersion({ taskId: t, outputVersion: 1, gate: "acceptance_checks", decision: "fail", method: "acceptance_checks", reasons: ["c1"], failedCriteria: ["c1"] });
    // v2: the quorum observation says fail, the enforcing gate passes: a disagreement and a false alarm.
    c = await claim();
    await q.submitOutput(c, "w", { status: "completed", result: "Total: 1" }, "trusted");
    await q.recordObservation({ taskId: t, outputVersion: 2, gate: "quorum", decision: "fail", reasons: ["x"], failedCriteria: ["c1"] });
    await q.recordObservation({ taskId: t, outputVersion: 2, gate: "real_check", decision: "pass", reasons: ["ok"], failedCriteria: [] });
    await q.reviewVersion({ taskId: t, outputVersion: 2, gate: "acceptance_checks", decision: "pass", method: "acceptance_checks", reasons: ["c1"], failedCriteria: [] });

    const items = await auditDatabase(db.pool, [{ id: "worker", role: "worker" }]);
    const gate = (id: string) => items.find((x) => x.kind === "gate" && x.id === id)!;
    expect(gate("acceptance_checks")).toMatchObject({ runs: 2, changedOutcome: 1, falseAlarms: 0, candidateToRemove: false, costPerRunUsd: 0 });
    expect(gate("quorum")).toMatchObject({ mode: "observe", runs: 2, changedOutcome: 1, falseAlarms: 1, candidateToRemove: false });
    expect(gate("real_check")).toMatchObject({ runs: 1, changedOutcome: 0, candidateToRemove: true });
    expect(gate("verifier_agent")).toMatchObject({ runs: 0, candidateToRemove: false }); // never ran: nothing to judge yet
    expect(items.find((x) => x.id === "correction_rounds")).toMatchObject({ kind: "review_step", runs: 1, changedOutcome: 1 });
    expect(items.find((x) => x.id === "worker")).toMatchObject({ kind: "role", candidateToRemove: false });
  });
});
