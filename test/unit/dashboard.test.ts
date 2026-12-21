import { describe, expect, it } from "vitest";
import { fixtures, runService, type Service } from "../../apps/dashboard/services.ts";

describe("Workforce service runner", () => {
  it("refuses unknown services, inherited names and non-fixture inputs", async () => {
    for (const name of ["toString", "__proto__", "other"]) {
      await expect(runService(name as Service, "in-g01")).rejects.toThrow("Unknown scenario");
    }
    await expect(runService("audit", "example.invalid")).rejects.toThrow("Unknown scenario");
    await expect(runService("report", "2026-02-30")).rejects.toThrow("Unknown scenario");
    await expect(runService("reply", "new customer input")).rejects.toThrow("Unknown scenario");
  });

  it.each(fixtures.report)("returns weekly metrics with source counts for %s", async week => {
    const r = await runService("report", week);
    expect(r.items.map(x => x.label)).toEqual(["Net sales", "Orders", "Refunds", "Gross sales"]);
    expect(r.items[0]!.detail).toMatch(/\d+ source records/);
    expect(r.items[0]!.value).toContain("₹");
  });

  it.each(fixtures.audit)("checks the recorded sales site %s", async site => {
    const r = await runService("audit", site);
    expect(r.items.find(x => x.label.includes("https"))!.value).toBe(site === "plainhttp-hotel.in" ? "fail" : "pass");
  });

  it.each(fixtures.reply)("only returns a checked fixture answer for %s", async id => {
    const r = await runService("reply", id);
    expect(r.items[0]!.label).toBe("Draft");
    expect(r.items[0]!.value.length).toBeGreaterThan(0);
    expect(r.items.length).toBeGreaterThan(1);
    expect(r.items.slice(1).every(x => x.value === "pass")).toBe(true);
  });
});
