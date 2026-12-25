import { describe, expect, it } from "vitest";
import { z } from "zod";
import { compileSchema } from "../../src/agents/schema.ts";
import { MemoryEventSink, needsLane, ToolGateway } from "../../src/tools/gateway.ts";
import { MemoryLanes } from "../../src/tools/lane.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { TaskServices, ToolAdapter } from "../../src/tools/types.ts";

/** Add-on A (ADR-0028): irreversible steps run one at a time per client, through the lane. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let inside = new Map<string, number>();
let maxInside = new Map<string, number>();
let runs = 0;
const markSent: ToolAdapter<{ id: string }> = {
  name: "mark_sent",
  description: "Mark a draft as sent.",
  intent: "write",
  inputSchema: z.strictObject({ id: z.string() }),
  requiredPermissions: [],
  sideEffects: "internal_write",
  singleOwnerLane: true,
  idempotency: "native",
  outputTrust: "trusted",
  interruptible: false,
  timeoutMs: 2000,
  execute: async (_i, ctx) => {
    const p = ctx.identity.projectId;
    inside.set(p, (inside.get(p) ?? 0) + 1);
    maxInside.set(p, Math.max(maxInside.get(p) ?? 0, inside.get(p)!));
    await sleep(30);
    inside.set(p, inside.get(p)! - 1);
    return ++runs;
  },
};
const reg = new ToolRegistry().register(markSent);
const out = compileSchema({ type: "object", additionalProperties: false, properties: {} }, "o");
const session = (project: string, services: TaskServices) =>
  new ToolGateway(reg, new MemoryEventSink()).openSession(
    { agentId: "a", projectId: project, objectiveId: "o", taskId: `t-${Math.random()}`, grantedPermissions: new Set(), quarantined: false },
    ["mark_sent"],
    out,
    { services },
  );

describe("add-on A: the single-owner lane", () => {
  it("covers irreversible and outside writes always, and internal steps that declare it", () => {
    expect(needsLane({ sideEffects: "irreversible" })).toBe(true);
    expect(needsLane({ sideEffects: "external_write" })).toBe(true);
    expect(needsLane({ sideEffects: "internal_write", singleOwnerLane: true })).toBe(true);
    expect(needsLane({ sideEffects: "internal_write" })).toBe(false);
    expect(needsLane({ sideEffects: "none" })).toBe(false);
  });

  it("ADR-0051: stopped, or a switch that cannot be read: refused before anything, the lane included", async () => {
    runs = 0;
    for (const stopped of [async () => true, async () => Promise.reject(new Error("cannot read"))]) {
      expect(await session("p1", { stopped }).invoke("mark_sent", { id: "d1" })).toMatchObject({ status: "refused", refusal: { code: "stopped" } });
    }
    expect(runs).toBe(0);
  });

  it("ADR-0051: a stop that comes while waiting for the lane is seen before the step runs", async () => {
    runs = 0;
    let stopped = false;
    const lane = new MemoryLanes().for("p1");
    const slow: typeof lane = { acquire: async (...a) => (stopped = true, lane.acquire(...a)), renew: (...a) => lane.renew(...a), release: (...a) => lane.release(...a) };
    expect(await session("p1", { lane: slow, stopped: async () => stopped }).invoke("mark_sent", { id: "d1" })).toMatchObject({ status: "refused", refusal: { code: "stopped" } });
    expect(runs).toBe(0);
  });

  it("without a lane, an irreversible step is refused and nothing runs (fail closed)", async () => {
    runs = 0;
    expect(await session("p1", {}).invoke("mark_sent", { id: "d1" })).toMatchObject({ status: "refused", refusal: { code: "lane_unavailable" } });
    expect(runs).toBe(0);
  });

  it("one at a time per client; two clients run side by side", async () => {
    inside = new Map();
    maxInside = new Map();
    runs = 0;
    const lanes = new MemoryLanes();
    const calls = ["p1", "p1", "p1", "p1", "p2", "p2", "p2", "p2"].map((p, i) => session(p, { lane: lanes.for(p) }).invoke("mark_sent", { id: `d${i}` }));
    const results = await Promise.all(calls);
    expect(results.every((r) => r.status === "ok")).toBe(true);
    expect(runs).toBe(8);
    expect([maxInside.get("p1"), maxInside.get("p2")]).toEqual([1, 1]);
  });

  it("a lane that stays busy past the wait: a retryable error, and nothing runs", async () => {
    runs = 0;
    const busy = { acquire: async () => null, renew: async () => false, release: async () => {} };
    const r = await session("p1", { lane: busy }).invoke("mark_sent", { id: "d1" });
    expect(r).toMatchObject({ status: "error", retryable: true });
    expect(runs).toBe(0);
  });

  it("a holder that stops renewing loses the lane after its lease; the next holder gets it", async () => {
    const lanes = new MemoryLanes();
    const a = lanes.for("p1");
    const first = (await a.acquire(60, 0))!;
    expect(await a.acquire(60, 0)).toBeNull();
    await sleep(80);
    const second = await a.acquire(60, 0);
    expect(second).not.toBeNull();
    expect(await a.renew(first.fence, 60)).toBe(false); // the old holder cannot keep it
  });
});
