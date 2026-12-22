import { describe, expect, it } from "vitest";
import { AttemptLimiter, Busy, Gate } from "../../src/workspace/limits.ts";

describe("workspace attempt limits", () => {
  it("counts when taken, records nothing when refused, and forgets after the window", () => {
    let now = 0;
    const l = new AttemptLimiter({ windowMs: 100, now: () => now });
    expect([1, 2, 3].map(() => l.take([["a", 2], ["ip", 10]]))).toEqual([true, true, false]);
    for (let i = 0; i < 8; i++) expect(l.take([[`x${i}`, 2], ["ip", 10]])).toBe(true); // the refused one did not count
    expect(l.take([["y", 2], ["ip", 10]])).toBe(false);
    now = 101;
    expect(l.take([["a", 2], ["ip", 10]])).toBe(true);
  });

  it("a success clears the account and gives back one try, not the address's earlier ones", () => {
    const l = new AttemptLimiter();
    for (let i = 0; i < 3; i++) l.take([["a", 5], ["ip", 3]]);
    l.forget("a");
    l.giveBack("ip");
    expect(l.take([["a", 5], ["ip", 3]])).toBe(true);
    expect(l.take([["a", 5], ["ip", 3]])).toBe(false);
  });

  it("runs only so many jobs at once, lines up a few more, and turns the rest away", async () => {
    const gate = new Gate(2, 3);
    let running = 0, most = 0;
    const job = async () => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 10));
      running--;
    };
    const out = await Promise.allSettled(Array.from({ length: 8 }, () => gate.run(job)));
    expect(most).toBe(2);
    expect(out.filter((o) => o.status === "fulfilled")).toHaveLength(5);
    expect(out.filter((o) => o.status === "rejected" && o.reason instanceof Busy)).toHaveLength(3);
    await gate.run(job); // a failed or finished job frees its place
    await expect(gate.run(async () => { throw new Error("x"); })).rejects.toThrow("x");
    await gate.run(job);
    await gate.run(job);
    await gate.run(job);
  });
});
