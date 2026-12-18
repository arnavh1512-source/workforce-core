import { describe, expect, it } from "vitest";
import { z } from "zod";
import { judgeClosed, Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { evaluateBasic, evaluateWithRegistry } from "../../src/verification/acceptance.ts";
import { interpretVerifierOutput } from "../../src/verification/verifier.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { Criterion } from "../../src/verification/checks.ts";
import type { Queue } from "../../src/queue/queue.ts";

/**
 * Add-on A: fail closed. Every way a judgement can go wrong (an error, a
 * timeout, a skipped check, an unknown answer) must end as "not passed".
 */
const crit: Criterion[] = [{ id: "c1", text: "says hello", check: { type: "contains", value: "hello" } }];

describe("add-on A: a judgement that goes wrong never passes", () => {
  it("an error escalates", async () => {
    const r = await judgeClosed("g", async () => {
      throw new Error("boom");
    }, 1000);
    expect(r.decision).toBe("escalate");
    expect(r.reasons.join()).toMatch(/could not judge: boom/);
  });

  it("a timeout escalates", async () => {
    const r = await judgeClosed("g", () => new Promise(() => {}), 20);
    expect(r.decision).toBe("escalate");
    expect(r.reasons.join()).toMatch(/timed out/);
  });

  it("an unknown verdict escalates (a made-up word, null, a missing decision)", async () => {
    for (const bad of [{ decision: "maybe", reasons: [], failedCriteria: [] }, null, { reasons: [] }, { decision: "PASS", reasons: [], failedCriteria: [] }]) {
      const r = await judgeClosed("g", async () => bad as never, 1000);
      expect(r.decision, JSON.stringify(bad)).toBe("escalate");
      expect(r.reasons.join()).toMatch(/unknown verdict/);
    }
  });

  it("a real pass still passes (control)", async () => {
    const r = await judgeClosed("g", async () => ({ decision: "pass", reasons: ["ok"], failedCriteria: [] }), 1000);
    expect(r.decision).toBe("pass");
  });

  it("nothing checked is not a pass", () => {
    const r = evaluateBasic({ status: "completed", result: "hello" }, [], "acceptance_checks");
    expect(r.decision).toBe("fail");
    expect(r.reasons.join()).toMatch(/no criteria were checked/);
  });

  it("registered checks alone still count as checked (control), and an unknown check name fails", async () => {
    const reg = new Map([["ok.check", async () => ({ passed: true, reason: "fine" })]]);
    const task = { projectId: "p", objectiveId: "o", taskId: "t" };
    const only: Criterion[] = [{ id: "r1", text: "x", check: { type: "registered", name: "ok.check" } } as Criterion];
    expect((await evaluateWithRegistry({ status: "completed", result: "x" }, only, "acceptance_checks", new Map(), reg as never, task)).decision).toBe("pass");
    const unknown: Criterion[] = [{ id: "r1", text: "x", check: { type: "registered", name: "no.such" } } as Criterion];
    expect((await evaluateWithRegistry({ status: "completed", result: "x" }, unknown, "acceptance_checks", new Map(), reg as never, task)).decision).toBe("fail");
  });

  it("a verifier finding counts as met only when met is exactly true", () => {
    for (const met of ["yes", 1, null, undefined]) {
      const r = interpretVerifierOutput({ verdict: "pass", findings: [{ criterionId: "c1", met: met as never, reason: "r" }] }, crit);
      expect(r.decision, String(met)).toBe("fail");
    }
    expect(interpretVerifierOutput({ verdict: "pass", findings: [{ criterionId: "c1", met: true, reason: "r" }] }, crit).decision).toBe("pass");
  });

  it("an unknown tool field is rejected at registration (strict input schemas)", () => {
    const loose = { name: "loose_tool", description: "d", inputSchema: z.object({ a: z.string() }).passthrough(), sideEffects: "none", idempotency: "not_applicable", outputTrust: "trusted", requiredPermissions: [], timeoutMs: 100, interruptible: true, execute: async () => null };
    expect(() => new ToolRegistry().register(loose as never)).toThrow(/strict object/);
  });
});

/** A queue stub with just what reviewPending touches. */
function stubQueue(over: Partial<Record<string, unknown>> = {}) {
  const verdicts: Array<{ decision: string; reasons: string[]; gate: string }> = [];
  const q = {
    tasksInReview: async () => [{ taskId: "t1", objectiveId: "o1", projectId: "p1", method: "acceptance_checks" }],
    deliverable: async () => ({ taskId: "t1", version: 1, content: { status: "completed", result: "hello" }, trust: "trusted", artifactVersions: {}, artifacts: [] }),
    criteria: async () => crit,
    recordObservation: async () => 1,
    baselineArtifacts: async () => new Map(),
    gateMode: async () => "enforce",
    reviewVersion: async (v: { decision: string; reasons: string[]; gate: string }) => {
      verdicts.push(v);
      return 1;
    },
    audit: async () => {},
    ...over,
  };
  return { q: q as unknown as Queue, verdicts };
}
function orch(q: Queue, extra: Record<string, unknown> = {}) {
  return new Orchestrator({ queue: q, definitions: new Map(), registry: new ToolRegistry(), providerFor: () => { throw new Error("no provider"); }, prices: {} as never, ...extra });
}

describe("add-on A: the review loop fails closed", () => {
  it("control: a good deliverable passes", async () => {
    const { q, verdicts } = stubQueue();
    await orch(q).reviewPending();
    expect(verdicts.map((v) => v.decision)).toEqual(["pass"]);
  });

  it("a review that errors part way escalates the task instead of leaving it", async () => {
    const { q, verdicts } = stubQueue({ criteria: async () => { throw new Error("criteria unreadable"); } });
    await orch(q).reviewPending();
    expect(verdicts).toHaveLength(1);
    expect(verdicts[0]!.decision).toBe("escalate");
    expect(verdicts[0]!.reasons.join()).toMatch(/could not be completed: criteria unreadable/);
  });

  it("a check that hangs past the review timeout escalates", async () => {
    const hang = new Map([["slow.check", () => new Promise(() => {})]]);
    const { q, verdicts } = stubQueue({ criteria: async () => [{ id: "r1", text: "x", check: { type: "registered", name: "slow.check" } }] });
    await orch(q, { checks: hang, reviewTimeoutMs: 30 }).reviewPending();
    expect(verdicts.map((v) => v.decision)).toEqual(["escalate"]);
    expect(verdicts[0]!.reasons.join()).toMatch(/timed out/);
  });

  it("an observer that throws is recorded as not passed and does not stop the review", async () => {
    const seen: string[] = [];
    const { q, verdicts } = stubQueue({ recordObservation: async (o: { gate: string; decision: string }) => { seen.push(`${o.gate}=${o.decision}`); return 1; } });
    await orch(q, { observers: [{ gate: "obs", judge: async () => { throw new Error("x"); } }] }).reviewPending();
    expect(seen).toEqual(["obs=escalate"]);
    expect(verdicts.map((v) => v.decision)).toEqual(["pass"]);
  });

  it("a gate with no row (unknown mode) never enforces a pass: a person decides", async () => {
    const { q, verdicts } = stubQueue({ gateMode: async () => null });
    await orch(q).reviewPending();
    expect(verdicts[0]!.decision).toBe("escalate");
    expect(verdicts[0]!.reasons[0]).toMatch(/observe mode/);
  });
});
