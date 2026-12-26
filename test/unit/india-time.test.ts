import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isPastReview } from "../../src/agents/playbooks.ts";
import { when } from "../../src/console/html.ts";
import { indiaDay } from "../../src/core/india.ts";
import { demoFiles } from "../../src/workspace/demo-books.ts";
import { adviceLine } from "../../src/workspace/export/document.ts";

/** ADR-0091: every time a person reads, and every day the software counts, is India's. */
describe("India time", () => {
  it("is written in words, on a 24-hour clock", () => {
    expect(when("2026-12-26T07:46:59Z")).toBe("26 Dec 2026, 13:16");
    expect(when(new Date("2026-12-31T18:40:00Z"))).toBe("1 Jan 2027, 00:10");
    expect(when("2026-12-31T18:20:00Z")).toBe("31 Dec 2026, 23:50");
  });
  it("turns the day at India's midnight", () => {
    expect([indiaDay("2026-12-31T18:29:59Z"), indiaDay("2026-12-31T18:30:00Z")]).toEqual(["2026-12-31", "2027-01-01"]);
  });
  it("dates a downloaded result and a playbook review by India's day", () => {
    const made = { status: "accepted", decidedBy: "Fay", decidedAt: "2026-12-31T18:40:00Z", madeAt: "2026-12-31T18:20:00Z", agent: "Report writer", level: "mid", departmentName: "Finance" };
    expect(adviceLine(made as Parameters<typeof adviceLine>[0])).toBe("Advice, checked by Fay on 2027-01-01. Made by Report writer (mid-level job) on 2026-12-31, Finance.");
    expect(isPastReview({ review_by: "2026-12-31" }, new Date("2026-12-31T18:20:00Z"))).toBe(false);
    expect(isPastReview({ review_by: "2026-12-31" }, new Date("2026-12-31T18:40:00Z"))).toBe(true);
  });
  it("dates the made-up demo books from India's today", () => {
    const rows = (at: string) => demoFiles(new Date(at)).map((f) => f.text).join("\n");
    expect(rows("2026-12-31T18:40:00Z")).toBe(rows("2027-01-01T06:00:00Z"));
  });
  it("lights a company's town by India's clock, not the viewer's", () => {
    const main = readFileSync(resolve(import.meta.dirname, "../../apps/town/js/main.js"), "utf8");
    expect(main).toContain("timeZone: 'Asia/Kolkata'");
    expect(main).not.toContain("getHours()");
  });
});
