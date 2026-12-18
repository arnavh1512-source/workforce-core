import { describe, expect, it } from "vitest";
import { biEvalLog } from "../../src/cli/evals.ts";
import { checkGoldenExample, runBiGolden } from "../../src/evals/golden.ts";
import { twoClients } from "../helpers.ts";

/** Add-on F: the BI golden set against the report checks, 3 runs, every verdict as expected. */
describe("add-on F: the Shopify BI golden set", () => {
  it("every one of its 12+ examples gets the expected verdict from each check, in every run", async () => {
    const { host } = twoClients();
    const { report, results } = await runBiGolden(host, "acme", "beta");
    expect(report.cases).toBeGreaterThanOrEqual(10);
    expect(report.runs).toBe(3);
    expect(report.passRate).toMatchObject({ mean: 1, spread: 0 });
    expect(results.filter((r) => !r.ok)).toEqual([]);
    // Every check is exercised both ways by the set.
    for (const k of ["numbers", "causes", "complete"] as const) {
      expect(new Set(results.map((r) => r.expected[k]))).toEqual(new Set(["pass", "fail"]));
    }
  });

  it("a mismatch is reported, not hidden", async () => {
    const { host } = twoClients();
    const r = await checkGoldenExample(host, "acme", "beta", { id: "x", change: "value_off_by_one", expect: { numbers: "pass", causes: "pass", complete: "pass" } });
    expect(r).toMatchObject({ ok: false, got: { numbers: "fail" } });
    await expect(checkGoldenExample(host, "acme", "beta", { id: "y", change: "made_up", expect: { numbers: "pass", causes: "pass", complete: "pass" } })).rejects.toThrow(/unknown golden change/);
  });

  it("the log lists every example and says the set passed", async () => {
    const { md, ok } = await biEvalLog("now");
    expect(ok).toBe(true);
    expect(md).toMatch(/\| shopify-bi golden \(report checks\) \| 3 \| 12 \| 1\.00 \(±0\.00\) \|/);
    expect(md).toContain("| bi-g12 | fail | pass | pass | yes |");
  });
});
