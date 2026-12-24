import { describe, expect, it } from "vitest";
import { localDate, mondayOf, weeklyDigest, type DigestEvent } from "../../src/digest.ts";

const ev = (leadId: string, kind: string, at: string, detail: Record<string, unknown> = {}): DigestEvent => ({ leadId, businessName: `Lead ${leadId}`, kind, at, detail });

describe("weekly digest (Sales batch 7)", () => {
  it("weeks run Monday to Sunday in India time; events just over the line fall in the right week", () => {
    expect(mondayOf("2026-12-13")).toBe("2026-12-07");
    expect(mondayOf("2026-12-14")).toBe("2026-12-14");
    expect(localDate("2026-12-13T18:45:00Z", "Asia/Kolkata")).toBe("2026-12-14"); // 00:15 Monday in India
    const d = weeklyDigest([ev("a", "lead_added", "2026-12-13T18:45:00Z"), ev("b", "lead_added", "2026-12-13T18:15:00Z")], "2026-12-16");
    expect(d).toMatchObject({ weekStart: "2026-12-14", weekEnd: "2026-12-20" });
    expect(d.counts.added).toBe(1);
  });

  it("counts every kind, lists observed problems, and shows due follow-ups unless the lead has since closed", () => {
    const events = [
      ev("a", "lead_added", "2026-12-14T05:00:00Z"), ev("a", "drafted", "2026-12-14T06:00:00Z"), ev("a", "checks_observed", "2026-12-14T07:00:00Z", { failed: ["sales.no_fake_urgency"] }),
      ev("a", "draft_approved", "2026-12-14T07:00:00Z"), ev("a", "sent_manually", "2026-12-15T05:00:00Z"), ev("a", "send_limits_observed", "2026-12-15T05:00:00Z", { problems: ["daily cap of 1 reached"] }),
      ev("a", "followup_planned", "2026-12-15T06:00:00Z", { on: "2026-12-19" }),
      ev("b", "followup_planned", "2026-12-08T06:00:00Z", { on: "2026-12-16" }), ev("b", "replied", "2026-12-15T09:00:00Z"),
      ev("c", "followup_planned", "2026-12-08T06:00:00Z", { on: "2026-12-25" }),
      ev("d", "won", "2026-12-16T09:00:00Z"), ev("e", "do_not_contact", "2026-12-17T09:00:00Z"), ev("f", "lead_added", "2026-12-01T05:00:00Z"),
    ];
    const d = weeklyDigest(events, "2026-12-14");
    expect(d.counts).toMatchObject({ added: 1, drafted: 1, approved: 1, sentManually: 1, replied: 1, won: 1, doNotContact: 1, checksObserved: 1, sendLimitsObserved: 1, lost: 0 });
    expect(d.followUpsDue).toEqual([{ leadId: "a", businessName: "Lead a", on: "2026-12-19" }]);
    expect(d.observed.map((o) => o.problems)).toEqual([["sales.no_fake_urgency"], ["daily cap of 1 reached"]]);
    expect(weeklyDigest([], "2026-12-14").counts.added).toBe(0);
  });
});
