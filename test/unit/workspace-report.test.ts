import { describe, expect, it } from "vitest";
import { knowHow } from "../../domains/diagnosis/src/advisor/tools.ts";
import { TOPICS } from "../../src/workspace/guide-topics.ts";
import { placeOf } from "../../src/workspace/news-pages.ts";
import { REPORT_WORDS } from "../../src/workspace/report-pages.ts";

/** Ambrose's regular report (ADR-0076): its words, where its notice leads, and the note Ambrose works by. */
describe("the regular report", () => {
  it("asks in words that follow how often", () => {
    expect(REPORT_WORDS).toEqual({
      day: "Yesterday's master report: how the business did, by department, compared with the same day last week, and the month so far.",
      week: "Last week's master report: how the business did, by department, compared with the week before.",
      month: "Last month's master report: how the business did, by department, compared with the month before.",
    });
  });
  it("a notice that one stopped leads to the reports page", () => {
    expect(placeOf({ kind: "report_ended", place: null })?.href).toBe("/reports");
  });
  it("is something the Guide knows, for admins", () => {
    const t = TOPICS.find((x) => x.words.includes("regular report"))!;
    expect(t.admin).toBe(true);
    expect(t.links.map((l) => l[0])).toEqual(["/reports"]);
  });
  it("has a note Ambrose finds by its title, in the five parts, not reviewed by a person", () => {
    const note = knowHow().get("reports-daily-master-report")!;
    expect(note.title.toLowerCase()).toContain("master report");
    expect(note.reviewed_by).toBe("not yet reviewed by a person");
    expect(note.for).toContain("advisor");
    for (const part of ["Good:", "Steps:", "Checks:", "Mistakes:", "Ask a person:"]) expect(note.body).toContain(part);
    expect(note.body).toContain("same weekday last week");
  });
});
