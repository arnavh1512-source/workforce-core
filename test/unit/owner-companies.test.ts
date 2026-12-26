import { describe, expect, it } from "vitest";
import { BUSINESS_KINDS } from "../../src/workspace/business-kinds.ts";
import { health, suggestDepartments, suggestId, type Overview } from "../../src/workspace/owner-companies.ts";

const NOW = Date.parse("2026-12-25T00:00:00Z");
const base: Overview = { id: "a", name: "A", createdAt: "2026-01-01T00:00:00Z", disabled: false, test: false, active: 3, admins: 1, departments: ["Sales"],
  work: { asked: 4, finished: 4, failed: 0, waiting: 0 }, lastUsed: "2026-12-24T00:00:00Z", aiKey: "working", percent: 10, help: 0, feedback: 0 };
const word = (o: Partial<Overview>) => health({ ...base, ...o }, NOW).words;

describe("one plain word for a company", () => {
  it("fine, quiet, needs you, closed", () => {
    expect(word({})).toBe("Fine");
    expect(word({ lastUsed: "2026-12-01T00:00:00Z" })).toBe("Quiet: not used for 14 days");
    expect(word({ lastUsed: null, createdAt: "2026-12-20T00:00:00Z" })).toBe("Fine");
    expect(word({ admins: 0, aiKey: null })).toBe("Needs you: no admin yet");
    expect(word({ aiKey: null })).toBe("Needs you: no AI key");
    expect(word({ aiKey: "not_working", percent: 100, help: 2 })).toBe("Needs you: 2 help messages waiting, AI limit reached, AI key not working");
    expect(word({ work: { asked: 9, finished: 6, failed: 3, waiting: 0 } })).toContain("many failures");
    expect(word({ work: { asked: 20, finished: 18, failed: 2, waiting: 0 } })).toBe("Fine");
    expect(word({ disabled: true, admins: 0 })).toBe("Closed");
    // Asked to be erased (ADR-0099): only once the waiting time is over is it the owner's turn.
    expect(word({ leaving: { from: "2027-01-05T00:00:00Z", due: false } })).toBe("Fine");
    expect(word({ leaving: { from: "2026-12-20T00:00:00Z", due: true } })).toBe("Needs you: asked to be erased, and may be now");
  });
  it("puts those that need the owner first", () => {
    const rank = (o: Partial<Overview>) => health({ ...base, ...o }, NOW).rank;
    expect([rank({ admins: 0 }), rank({ help: 1 }), rank({ lastUsed: "2026-01-01T00:00:00Z" }), rank({}), rank({ disabled: true })]).toEqual([1, 2, 50, 60, 100]);
  });
});

describe("the new company form", () => {
  it("makes an id from a name", () => {
    expect(suggestId("Acme Traders Pvt. Ltd.")).toBe("acme-traders-pvt-ltd");
    expect(suggestId("24x7 Café")).toBe("x7-cafe");
    expect(suggestId("क")).toBe("");
    expect(suggestId("a".repeat(80))).toHaveLength(40);
  });
  it("suggests departments for each kind, with Reports", () => {
    for (const kind of Object.keys(BUSINESS_KINDS)) expect(suggestDepartments(kind), kind).toContain("reports");
    expect(suggestDepartments("")).toBeNull();
    expect(suggestDepartments("constructor")).toBeNull();
  });
});
