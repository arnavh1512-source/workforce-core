import { describe, expect, it } from "vitest";
import type { AgentDefinition } from "../../src/agents/loader.ts";
import type { Deliverable } from "../../src/queue/queue.ts";
import { fakeVoters, independenceCheck, independenceProblems, quorumDecision, realCheckRan, stampFor, stampText, type Voter } from "../../src/quality/verification.ts";
import { evaluateBasic, evaluateWithRegistry } from "../../src/verification/acceptance.ts";
import type { CheckRegistry, Criterion, RegisteredCheck } from "../../src/verification/checks.ts";

/** Improvement pass, batch 2: verification that can be trusted (ADR-0026). */
const d = (result: string): Deliverable => ({ taskId: "t", version: 1, content: { status: "completed", result }, trust: "trusted", artifactVersions: {}, artifacts: [] });
const C: Criterion[] = [
  { id: "c1", text: "has a total", check: { type: "contains", value: "Total:" } },
  { id: "c2", text: "no TODO", check: { type: "not_contains", value: "TODO" } },
];
const basic = (x: Deliverable, cr: Criterion[]) => evaluateBasic(x.content, cr, "acceptance_checks");
const voter = (id: string, judge: Voter["judge"]): Voter => ({ id, judge });

describe("quorum: a finding stands only if enough independent checks agree", () => {
  it("2 of 3 agreeing makes a finding stand; a finding raised by 1 of 3 does not", async () => {
    // Voter 1 sees everything, voter 2 is blind to c2, voter 3 to both: c1 is raised by 2 voters, c2 by only 1.
    const voters = fakeVoters(basic, [[], ["c2"], ["c1", "c2"]]);
    const r = await quorumDecision(voters, d("no total TODO"), C, 2);
    expect(r.decision).toBe("fail");
    expect(r.failedCriteria).toEqual(["c1"]);
    expect(r.reasons).toEqual(["c1: raised by 2 of 3 independent checks", "c2: raised by 1 of 3 checks, below the quorum of 2 (not standing)"]);
  });

  it("fail closed: a voter that errors or answers oddly is not a pass; too few valid checks is a failure", async () => {
    const boom = voter("boom", async () => { throw new Error("provider down"); });
    const odd = voter("odd", async () => ({ decision: "maybe" as never, reasons: [], failedCriteria: [] }));
    const ok = voter("ok", async (x, cr) => basic(x, cr));
    const r = await quorumDecision([boom, odd, ok], d("Total: 1"), C, 2);
    expect(r.decision).toBe("fail");
    expect(r.reasons[0]).toMatch(/not enough independent checks ran: 1 valid of 3, 2 needed \(counted as failed\)/);
    expect(r.votes.map((v) => v.decision)).toEqual(["error: provider down", "not counted: maybe", "pass"]);
    const allGood = await quorumDecision(fakeVoters(basic), d("Total: 1"), C, 2);
    expect(allGood.decision).toBe("pass");
  });

  it("a quorum larger than the voters is a configuration error", async () => {
    await expect(quorumDecision(fakeVoters(basic, [[]]), d("x"), C, 2)).rejects.toThrow(/needs at least that many voters/);
  });
});

describe("the verifier must not share the writer's model", () => {
  const def = (id: string, model: string) => ({ id, model: { provider: "anthropic", tiers: { small: model }, defaultTier: "small" } }) as unknown as AgentDefinition;
  it("finds the problem, reports it in observe mode, refuses in enforce mode unless a person overrode it", () => {
    const problems = independenceProblems(def("verifier", "m1"), [def("worker", "m1"), def("other", "m2")]);
    expect(problems).toEqual(['verifier "verifier" uses the same model as writer "worker" (anthropic/m1)']);
    expect(independenceCheck(problems, "observe").warnings).toEqual([`observe mode: ${problems[0]}`]);
    expect(() => independenceCheck(problems, "enforce")).toThrow(/refusing to start/);
    expect(() => independenceCheck(problems, "enforce", { approvedBy: " ", note: "x" })).toThrow(/refusing to start/);
    expect(independenceCheck(problems, "enforce", { approvedBy: "owner", note: "only one priced model until M1" }).override).toEqual({ approvedBy: "owner", note: "only one priced model until M1" });
    expect(independenceProblems(def("verifier", "m2"), [def("worker", "m1")])).toEqual([]);
  });
});

describe("a task is not done without a real check", () => {
  it("method none, or only length checks, is not a real check; exact-content and registered checks are", () => {
    expect(realCheckRan("none", []).ran).toBe(false);
    expect(realCheckRan("acceptance_checks", [{ id: "c1", text: "x", check: { type: "non_empty" } }, { id: "c2", text: "y", check: { type: "max_length", value: 5 } }]).ran).toBe(false);
    expect(realCheckRan("acceptance_checks", C).ran).toBe(true);
    expect(realCheckRan("acceptance_checks", [{ id: "c1", text: "x", check: { type: "registered", name: "bi.numbers_match" } }]).ran).toBe(true);
    expect(realCheckRan("acceptance_checks", [{ id: "c1", text: "x", check: { type: "contains", value: "a" }, kind: "style" }]).ran).toBe(false);
  });
});

describe("how it was verified is stamped", () => {
  it("names the gate, method, output version, each check and the artifact versions", () => {
    const s = stampFor({ output_version: 2, gate: "acceptance_checks", method: "acceptance_checks", decision: "pass", enforced: true, artifact_versions: { "0123456789abcdef": 3 }, created_at: "2026-12-18T10:00:00Z" }, [...C, { id: "c3", text: "z", check: { type: "registered", name: "bi.numbers_match" }, artifact: "report" }]);
    expect(stampText(s)).toBe("Verified by acceptance_checks (acceptance_checks) on output v2: pass. Checks: c1 contains; c2 not_contains; c3 registered:bi.numbers_match on report. Artifact versions: 01234567 v3. At 2026-12-18T10:00:00.000Z.");
  });
});

describe("checks fail closed; flaky checks are reported, never silently rerun", () => {
  const task = { projectId: "p", objectiveId: "o", taskId: "t" };
  const crit = (name: string): Criterion[] => [{ id: "c1", text: "x", check: { type: "registered", name } }];
  const run = (reg: CheckRegistry, name: string, opts = {}) => evaluateWithRegistry({ status: "completed", result: "r" }, crit(name), "acceptance_checks", new Map(), reg, task, opts);

  it("a check that errors, times out, answers oddly or is unknown counts as failed", async () => {
    const reg: CheckRegistry = new Map<string, RegisteredCheck>([
      ["x.throws", async () => { throw new Error("cannot read data"); }],
      ["x.slow", () => new Promise((r) => setTimeout(() => r({ passed: true, reason: "late" }), 200))],
      ["x.odd", async () => ({ passed: "yes" as unknown as boolean, reason: "?" })],
      ["x.none", async () => undefined as unknown as { passed: boolean; reason: string }],
    ]);
    expect((await run(reg, "x.throws")).reasons[0]).toMatch(/failed to run: cannot read data \(counted as failed\)/);
    expect((await run(reg, "x.slow", { checkTimeoutMs: 20 })).reasons[0]).toMatch(/timed out after 20 ms/);
    expect((await run(reg, "x.odd")).reasons[0]).toMatch(/gave an unknown result \(counted as failed\)/);
    expect((await run(reg, "x.none")).decision).toBe("fail");
    expect((await run(reg, "x.unknown")).reasons[0]).toMatch(/no registered check named x.unknown/);
  });

  it("a check declared flaky-prone runs twice by policy; disagreeing runs are reported as flaky and fail", async () => {
    let n = 0;
    const flip: RegisteredCheck & { flakyProbe?: boolean } = async () => ({ passed: n++ % 2 === 0, reason: "flip" });
    flip.flakyProbe = true;
    const r = await run(new Map([["x.flip", flip]]), "x.flip");
    expect(r.decision).toBe("fail");
    expect(r.reasons[0]).toMatch(/flaky check x.flip: two runs disagreed \(pass, then fail\); reported as flaky and counted as failed/);
    const steady: RegisteredCheck & { flakyProbe?: boolean } = async () => ({ passed: true, reason: "ok" });
    steady.flakyProbe = true;
    expect((await run(new Map([["x.steady", steady]]), "x.steady")).decision).toBe("pass");
  });
});
