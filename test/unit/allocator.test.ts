import { afterEach, describe, expect, it, vi } from "vitest";
import { Allocator } from "../../src/core/allocator.ts";
import { FakeRateLimitedResource } from "../../src/testing/rate-limited.ts";

/**
 * Add-on B (ADR-0029): one allocator for shared limits. Ten fake agents
 * against a fake rate-limited resource. Fakes only; no network.
 */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function call(alloc: Allocator, res: FakeRateLimitedResource, resource: string, agent: string, tag: string, priority: "urgent" | "normal", order: string[]) {
  await alloc.acquire(resource, agent, { priority });
  const r = res.call(agent, tag);
  order.push(`${agent}:${tag}`);
  return r.status;
}

/**
 * One simulated clock for the allocator and the fake outside resource. On the
 * real clock they read the time at different moments, so a stall between the
 * two on a busy machine looked like a burst over the limit (seen twice).
 */
async function onOneClock<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers();
  let done = false;
  const p = work().finally(() => { done = true; });
  p.catch(() => {}); // reported by the await below
  for (let ms = 0; !done && ms < 60_000; ms++) await vi.advanceTimersByTimeAsync(1);
  if (!done) throw new Error("not finished after 60 simulated seconds");
  return p;
}
afterEach(() => void vi.useRealTimers());

describe("add-on B: the shared-limit allocator", () => {
  it("10 agents, urgent work queued after normal work still finishes first; the outside limit is never exceeded", () => onOneClock(async () => {
    // The bucket starts empty, so everything queues and the order is the allocator's.
    const alloc = new Allocator({ model_api: { capacity: 5, refillPerSec: 100, urgentReserve: 1, initialTokens: 0, promoteAfterMs: 10_000 } });
    const res = new FakeRateLimitedResource(5, 110);
    const order: string[] = [];
    const jobs: Array<Promise<number>> = [];
    for (let a = 0; a < 10; a++) for (let i = 0; i < 4; i++) jobs.push(call(alloc, res, "model_api", `agent-${a}`, `n${i}`, "normal", order));
    for (let a = 0; a < 10; a++) jobs.push(call(alloc, res, "model_api", `agent-${a}`, "urgent", "urgent", order));
    const statuses = await Promise.all(jobs);
    expect(statuses.every((s) => s === 200)).toBe(true);
    expect(res.rejected429).toBe(0);
    const lastUrgent = Math.max(...order.map((x, i) => (x.endsWith(":urgent") ? i : -1)));
    const firstNormal = order.findIndex((x) => !x.endsWith(":urgent"));
    expect(lastUrgent).toBeLessThan(firstNormal); // all 10 urgent before any of the 40 normal
    const s = alloc.stats("model_api");
    expect(s.limitHits).toBe(50); // the bucket started empty: every request had to wait
    expect(s.maxWaitMs.urgent).toBeLessThan(s.maxWaitMs.normal);
  }));

  it("no starvation: a greedy agent with 40 requests cannot crowd out 9 agents with 3 each", () => onOneClock(async () => {
    const alloc = new Allocator({ model_api: { capacity: 6, refillPerSec: 150, urgentReserve: 0, initialTokens: 0, agentShare: 1 / 3 } });
    const res = new FakeRateLimitedResource(6, 160);
    const order: string[] = [];
    const jobs: Array<Promise<number>> = [];
    for (let i = 0; i < 40; i++) jobs.push(call(alloc, res, "model_api", "greedy", `g${i}`, "normal", order));
    for (let a = 0; a < 9; a++) for (let i = 0; i < 3; i++) jobs.push(call(alloc, res, "model_api", `agent-${a}`, `n${i}`, "normal", order));
    await Promise.all(jobs);
    expect(res.rejected429).toBe(0);
    // Every agent got its first request in within the first round (10 grants), and finished long before the greedy one.
    for (let a = 0; a < 9; a++) {
      expect(order.indexOf(`agent-${a}:n0`)).toBeLessThan(10);
      expect(order.indexOf(`agent-${a}:n2`)).toBeLessThan(order.indexOf("greedy:g39"));
    }
    const lastSmall = Math.max(...order.map((x, i) => (x.startsWith("agent-") ? i : -1)));
    expect(lastSmall).toBeLessThan(40); // all 27 small requests are interleaved early, not left behind the 40 greedy ones
  }));

  it("a steady stream of urgent work does not starve normal work: it is promoted after its wait limit", () => onOneClock(async () => {
    const alloc = new Allocator({ model_api: { capacity: 2, refillPerSec: 200, urgentReserve: 1, initialTokens: 0, promoteAfterMs: 60 } });
    const res = new FakeRateLimitedResource(2, 220);
    const order: string[] = [];
    let flooding = true;
    const flood = (async () => {
      let i = 0;
      const pending: Array<Promise<number>> = [];
      while (flooding && i < 400) {
        pending.push(call(alloc, res, "model_api", `urgent-${i % 10}`, `u${i++}`, "urgent", order));
        await sleep(2);
      }
      await Promise.all(pending);
    })();
    const t0 = Date.now();
    await call(alloc, res, "model_api", "patient", "n0", "normal", order);
    const waited = Date.now() - t0;
    flooding = false;
    await flood;
    expect(waited).toBeLessThan(500);
    expect(alloc.stats("model_api").promoted).toBeGreaterThanOrEqual(1);
    expect(res.rejected429).toBe(0);
  }));

  it("each web domain has its own fetch rate; unknown resources are refused", async () => {
    const alloc = new Allocator({}, { "fetch:": { capacity: 1, refillPerSec: 20, urgentReserve: 0 } });
    const a = Allocator.fetchResource("https://Example.com/x");
    const b = Allocator.fetchResource("https://other.example/y");
    expect(a).toBe("fetch:example.com");
    const t0 = Date.now();
    await Promise.all([alloc.acquire(a, "x"), alloc.acquire(b, "x")]); // one token each: no wait
    expect(Date.now() - t0).toBeLessThan(30);
    await alloc.acquire(a, "x"); // the second on the same domain waits for its refill
    expect(alloc.stats(a).limitHits).toBe(1);
    expect(alloc.stats(b).limitHits).toBe(0);
    expect(() => alloc.acquire("smtp", "x")).toThrow(/unknown shared resource/);
  });

  it("the limit-hit report: a burst over the limit is absorbed with no 429s, urgent waits less, and each resource reports its hit rate", async () => {
    const { simulate, render } = await import("../../src/cli/allocator-sim.ts");
    const r = await simulate();
    expect(r.rejected429).toBe(0);
    const api = r.rows.find((x) => x.resource === "model_api")!;
    expect(api.requests).toBe(200);
    expect(api.limitHits).toBeGreaterThan(0);
    expect(r.urgentMeanMs).toBeLessThan(r.normalMeanMs);
    expect(render(r, "now")).toMatch(/\| model_api \| 200 \| \d+ \| [\d.]+% \|/);
  });

  it("normal work never takes the urgent reserve: an urgent request arriving after a rush is served at once", () => onOneClock(async () => {
    const alloc = new Allocator({ model_api: { capacity: 5, refillPerSec: 1, urgentReserve: 2 } });
    let granted = 0;
    const normal = Array.from({ length: 10 }, (_, i) => alloc.acquire("model_api", `agent-${i}`).then(() => granted++));
    await sleep(5);
    expect(granted).toBe(3); // 5 tokens, 2 kept back
    const t0 = Date.now();
    await alloc.acquire("model_api", "agent-urgent", { priority: "urgent" });
    expect(Date.now() - t0).toBeLessThan(20);
    expect(alloc.stats("model_api").maxWaitMs.urgent).toBe(0);
    await Promise.all(normal); // the rest are served as the bucket refills
    expect(granted).toBe(10);
  }));

  it("an agent at its share waits while another is waiting, and grant history does not grow under urgent-only traffic", async () => {
    let t = 0;
    const alloc = new Allocator({ r: { capacity: 3, refillPerSec: 1000, urgentReserve: 0, agentShare: 1 / 3, initialTokens: 0 } }, {}, () => t);
    const order: string[] = [];
    const all = ["a", "a", "b"].map((agent) => alloc.acquire("r", agent).then(() => order.push(agent)));
    t = 3;
    await Promise.all(all);
    expect(order).toEqual(["a", "b", "a"]);
    for (let i = 0; i < 200; i++) {
      t += 10;
      await alloc.acquire("r", "u", { priority: "urgent" });
    }
    const { recent } = (alloc as unknown as { resources: Map<string, { recent: unknown[] }> }).resources.get("r")!;
    expect(recent.length).toBeLessThanOrEqual(3);
  });
});
