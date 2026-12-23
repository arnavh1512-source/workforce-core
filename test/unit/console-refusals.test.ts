import { describe, expect, it, vi } from "vitest";
import { OTHERS, RefusalLog } from "../../src/console/refusals.ts";

/** ADR-0045: what refused logins leave in the append-only log. */
type Row = [string, string, Record<string, unknown>];
const log = (o: ConstructorParameters<typeof RefusalLog>[1] = {}) => {
  const rows: Row[] = [];
  let now = Date.parse("2026-12-23T10:00:00Z");
  const refusals = new RefusalLog(async (...r) => void rows.push(r), { windowMs: 60_000, now: () => now, ...o });
  return { rows, refusals, pass: (ms: number) => (now += ms) };
};

describe("refused logins", () => {
  it("writes the first at once, and the rest of the window as one count with its times", async () => {
    const { rows, refusals, pass } = log();
    await refusals.record("login_failed", "10.0.0.1", false);
    expect(rows).toEqual([["login_failed", "10.0.0.1", { usernameMatched: false }]]);
    for (let i = 0; i < 1000; i++) {
      pass(10);
      await refusals.record("login_failed", "10.0.0.1", i < 3);
    }
    expect(rows).toHaveLength(1);
    pass(60_000);
    await refusals.record("login_failed", "10.0.0.1", false);
    expect(rows.slice(1)).toEqual([
      ["login_failed_summary", "10.0.0.1", { count: 1000, from: "2026-12-23T10:00:00.000Z", to: "2026-12-23T10:00:10.000Z", usernameMatched: 3 }],
      ["login_failed", "10.0.0.1", { usernameMatched: false }],
    ]);
  });
  it("keeps addresses and kinds apart, and a single refusal needs no summary", async () => {
    const { rows, refusals } = log();
    await refusals.record("login_failed", "a", false);
    await refusals.record("login_failed", "b", false);
    await refusals.record("login_rate_limited", "a");
    await refusals.flush();
    expect(rows.map((r) => r.slice(0, 2))).toEqual([["login_failed", "a"], ["login_failed", "b"], ["login_rate_limited", "a"]]);
  });
  it("stays bounded when the attack changes its address, and keeps a sample of the addresses", async () => {
    const { rows, refusals } = log({ maxAddresses: 2 });
    for (let i = 0; i < 100; i++) await refusals.record("login_failed", `ip${i}`, false);
    await refusals.flush();
    expect(rows).toHaveLength(4);
    const [action, subject, detail] = rows[3]!;
    expect([action, subject, detail.count]).toEqual(["login_failed_summary", OTHERS, 97]);
    expect((detail.addresses as string[]).slice(0, 2)).toEqual(["ip3", "ip4"]);
    expect(detail.addresses).toHaveLength(20);
  });
  it("writes the summary when the window ends, with no further attempt", async () => {
    vi.useFakeTimers();
    try {
      const { rows, refusals } = log();
      await refusals.record("login_failed", "a", false);
      await refusals.record("login_failed", "a", false);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(rows.map((r) => r[0])).toEqual(["login_failed", "login_failed_summary"]);
    } finally {
      vi.useRealTimers();
    }
  });
  it("does not lose a count when the summary cannot be written", async () => {
    const rows: Row[] = [];
    let down = false;
    const refusals = new RefusalLog(async (...r) => {
      if (down) throw new Error("no database");
      rows.push(r);
    }, { windowMs: 60_000 });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await refusals.record("login_failed", "a", false);
    await refusals.record("login_failed", "a", false);
    down = true;
    await refusals.flush();
    down = false;
    await refusals.flush();
    quiet.mockRestore();
    expect(rows.map((r) => [r[0], r[2].count])).toEqual([["login_failed", undefined], ["login_failed_summary", 1]]);
  });
});
