import { describe, expect, it } from "vitest";
import { validatePlan, type PlannerOutput } from "../../src/orchestrator/plan.ts";
import { runCheck } from "../../src/verification/checks.ts";

const limits = { maxTasks: 10, defaultAgent: "worker", taskAgents: new Set(["worker", "summariser"]) };
const crit = [{ text: "not empty", check: { type: "non_empty" } }];
const t = (key: string, dependsOn: string[] = [], extra: Partial<PlannerOutput["tasks"][number]> = {}) => ({ key, description: `do ${key}`, dependsOn, acceptanceCriteria: crit, ...extra });
const fan = (tasks: PlannerOutput["tasks"]): PlannerOutput => ({ mode: "fan_out_synthesis", delegationReason: "independent_parallel_work", estimatedTokenMultiple: 3, tasks });
const problems = (r: ReturnType<typeof validatePlan>) => (r.ok ? [] : r.problems).join(" | ");

describe("plan validation", () => {
  it("accepts the three allowed patterns and returns tasks in dependency order", () => {
    expect(validatePlan({ mode: "single_agent", delegationReason: "none", tasks: [t("only")] }, limits).ok).toBe(true);
    const seq = validatePlan({ mode: "sequential", delegationReason: "context_bloat", estimatedTokenMultiple: 2, tasks: [t("b", ["a"]), t("a"), t("c", ["b"])] }, limits);
    expect(seq.ok && seq.plan.tasks.map((x) => x.key)).toEqual(["a", "b", "c"]);
    const f = validatePlan(fan([t("s", ["x", "y"]), t("x"), t("y")]), limits);
    expect(f.ok && f.plan.tasks.map((x) => x.key)).toEqual(["x", "y", "s"]);
  });

  it("rejects shapes outside the allowed patterns", () => {
    expect(problems(validatePlan({ mode: "sequential", delegationReason: "context_bloat", estimatedTokenMultiple: 2, tasks: [t("a"), t("b"), t("c", ["a", "b"])] }, limits))).toMatch(/single chain/);
    expect(problems(validatePlan(fan([t("x"), t("y"), t("s", ["x"])]), limits))).toMatch(/synthesis/);
    expect(problems(validatePlan(fan([t("x"), t("s", ["x"])]), limits))).toMatch(/at least two independent/);
  });

  it("requires a stated reason and cost estimate to delegate, and none for one agent", () => {
    expect(problems(validatePlan({ mode: "sequential", delegationReason: "none", tasks: [t("a"), t("b", ["a"])] }, limits))).toMatch(/delegationReason other than none.*estimatedTokenMultiple/);
    expect(problems(validatePlan({ mode: "single_agent", delegationReason: "context_bloat", tasks: [t("a"), t("b")] }, limits))).toMatch(/exactly one task.*delegationReason none/);
  });

  it("rejects cycles, unknown or self dependencies, duplicate keys, unknown agents and too many tasks", () => {
    expect(problems(validatePlan({ mode: "sequential", delegationReason: "context_bloat", estimatedTokenMultiple: 2, tasks: [t("a", ["b"]), t("b", ["a"])] }, limits))).toMatch(/cycle/);
    expect(problems(validatePlan(fan([t("x", ["ghost"]), t("y"), t("s", ["x", "y"])]), limits))).toMatch(/unknown task "ghost"/);
    expect(problems(validatePlan(fan([t("x", ["x"]), t("y"), t("s", ["x", "y"])]), limits))).toMatch(/depends on itself/);
    expect(problems(validatePlan(fan([t("x"), t("x"), t("s", ["x"])]), limits))).toMatch(/used twice/);
    expect(problems(validatePlan(fan([t("x", [], { agent: "verifier" }), t("y"), t("s", ["x", "y"])]), limits))).toMatch(/cannot run tasks/);
    const many = Array.from({ length: 11 }, (_, i) => t(`k${i}`));
    expect(problems(validatePlan(fan([...many, t("s", many.map((m) => m.key))]), limits))).toMatch(/at most 10/);
  });

  it("refuses tasks that could run at the same time while sharing a resource; ordering them is fine", () => {
    const shared = { sharedResources: ["ledger-file"] };
    expect(problems(validatePlan(fan([t("x", [], shared), t("y", [], shared), t("s", ["x", "y"])]), limits))).toMatch(/both use shared resource "ledger-file"/);
    expect(validatePlan({ mode: "sequential", delegationReason: "context_bloat", estimatedTokenMultiple: 2, tasks: [t("x", [], shared), t("y", ["x"], shared)] }, limits).ok).toBe(true);
  });

  it.each(["constructor", "__proto__", "toString"])("checks parallel use of %s like any other resource", (resource) => {
    const shared = { sharedResources: [resource] };
    const r = validatePlan(fan([t("x", [], shared), t("y", [], shared), t("s", ["x", "y"])]), limits);
    expect(problems(r)).toContain(`both use shared resource "${resource}"`);
  });

  it("counts a writer once even with repeated explicit claims, but rejects a second writer", () => {
    const writer = { artifacts: [{ name: "report", access: "write" as const }] };
    const x = t("x", [], { ...writer, sharedResources: ["artifact:report", "artifact:report"] });
    const sink = t("s", ["x", "y"]);
    const r = validatePlan(fan([x, t("y"), sink]), limits);
    expect(r).toMatchObject({ ok: true, plan: { notes: { sharedResources: { "artifact:report": ["x"] } } } });
    expect(problems(validatePlan(fan([x, t("y", [], writer), sink]), limits))).toContain('both use shared resource "artifact:report"');
  });

  it("only all-executable criteria make a task verifiable; text-only criteria are recorded as unchecked", () => {
    const r = validatePlan(fan([t("x"), t("y", [], { acceptanceCriteria: [{ text: "reads well" }] }), t("s", ["x", "y"])]), limits);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.plan.tasks.find((x) => x.key === "x")!.verificationMethod).toBe("acceptance_checks");
      expect(r.plan.tasks.find((x) => x.key === "y")!.verificationMethod).toBe("none");
      expect(r.plan.notes.uncheckedCriteria).toEqual(["y/c1"]);
    }
    expect(problems(validatePlan(fan([t("x", [], { acceptanceCriteria: [{ text: "x", check: { type: "regex", pattern: "(a+)+$" } }] }), t("y"), t("s", ["x", "y"])]), limits))).toMatch(/criterion 1 is invalid/);
  });
});

describe("acceptance checks", () => {
  const c = (check: object) => ({ id: "c1", text: "t", check } as never);
  it.each([
    [{ type: "non_empty" }, "x", "  "],
    [{ type: "contains", value: "42" }, "answer 42", "answer 41"],
    [{ type: "not_contains", value: "TODO" }, "done", "TODO later"],
    [{ type: "equals", value: "yes" }, " yes ", "yes!"],
    [{ type: "one_of", values: ["a", "b"] }, "b", "c"],
    [{ type: "min_length", value: 3 }, "abc", "ab"],
    [{ type: "max_length", value: 3 }, "abc", "abcd"],
  ])("%o passes %j and fails %j", (check, good, bad) => {
    expect(runCheck(c(check), good)!.passed).toBe(true);
    expect(runCheck(c(check), bad)!.passed).toBe(false);
  });
  it("criteria without a check are not evaluated", () => {
    expect(runCheck({ id: "c1", text: "reads well" }, "anything")).toBeNull();
  });
});
