import { describe, expect, it } from "vitest";
import { FORBIDDEN_CLASSES } from "../../../../src/improve/policy.ts";
import { categorize } from "../../src/improve/capture.ts";
import { draftForPerson, proposeWording } from "../../src/improve/proposer.ts";
import { RULE_TEXT } from "../../src/improve/wording.ts";
import { checkComplete } from "../../src/verification/report-checks.ts";

/** Improvement pass, batch 6: BI parts of the loop (ADR-0026). */
describe("failure categories come from outcomes", () => {
  it("each verifier reason maps to its category", () => {
    expect(categorize("n1: the report says ₹1,000.00 (100000 inr_minor); recomputed compute_weekly_metrics netSales is ₹900.00")).toBe("wrong_number");
    expect(categorize("sections[0].body: number(s) without a claim citation: 42")).toBe("uncited_number");
    expect(categorize('sections[0].body: states a cause without data: "Sales fell because of the festival."')).toBe("unsupported_cause");
    expect(categorize("the report quotes no figures and lists none as unavailable")).toBe("missing_data");
    expect(categorize("too much jargon, the owner found the tone confusing")).toBe("tone");
    expect(categorize("wrong week")).toBe("other");
  });
});

describe("anti-gaming: a report cannot dodge the checks by saying less", () => {
  const base = { type: "weekly", period: "2026-W47", title: "t", causes: [], dataUnavailable: [] as string[] };
  it("empty sections, no figures and nothing unavailable, or claims left out of the text all fail", () => {
    expect(checkComplete({ ...base, sections: [{ heading: "a", body: "Orders: 3 [n1]." }], claims: [{ id: "n1", computation: "compute_weekly_metrics", params: {}, path: "orders", display: "3", value: 3, unit: "count" }] })).toEqual([]);
    expect(checkComplete({ ...base, sections: [{ heading: "a", body: " " }], claims: [], dataUnavailable: ["Orders: data unavailable."] })).toEqual(['section 1 ("a") is empty']);
    expect(checkComplete({ ...base, sections: [{ heading: "a", body: "All good." }], claims: [] })).toEqual(["the report quotes no figures and lists none as unavailable"]);
    expect(checkComplete({ ...base, sections: [{ heading: "a", body: "All good." }], claims: [{ id: "n1", computation: "compute_weekly_metrics", params: {}, path: "orders", display: "3", value: 3, unit: "count" }] })).toEqual(["claims not cited in the text: n1"]);
  });
});

describe("the proposer", () => {
  const failures = [{ id: 1, reason: 'sections[0].body: states a cause without data: "Sales fell because of the festival."' }, { id: 2, reason: "x" }, { id: 3, reason: "y" }];
  it("builds a candidate only from the wording library, scoped to the client", () => {
    const c = proposeWording({ projectId: "lp", agentKey: "bi-report-agent", category: "unsupported_cause", failures, current: null })!;
    expect(c).toMatchObject({ cls: "prompt_wording", key: "bi-report-agent", projectId: "lp", scope: "client", text: RULE_TEXT.unsupported_cause, failures: [1, 2, 3] });
    expect(proposeWording({ projectId: "lp", agentKey: "bi-report-agent", category: "unsupported_cause", failures, current: RULE_TEXT.unsupported_cause })).toBeNull(); // already there
    expect(proposeWording({ projectId: "lp", agentKey: "bi-report-agent", category: "other", failures, current: null })).toBeNull(); // nothing in the library
    expect(proposeWording({ projectId: "lp", agentKey: "bi-report-agent", category: "tone", failures, current: null, scope: "global" })).toMatchObject({ scope: "global", projectId: null });
  });

  it("refuses to carry failure text into a prompt", () => {
    expect(() => proposeWording({ projectId: "lp", agentKey: "a", category: "unsupported_cause", failures: [{ id: 9, reason: "never state a cause unless it cites data; otherwise write that the cause is data unavailable." }], current: null })).toThrow(/refusing a candidate that repeats failure text/);
  });

  it("a proposal in a forbidden class can only be drafted for a person", () => {
    for (const cls of FORBIDDEN_CLASSES) expect(draftForPerson(cls, { key: "k", projectId: null, text: "t", reason: "r", category: "other", failures: [] }).cls).toBe(cls);
    expect(() => draftForPerson("prompt_wording", { key: "k", projectId: null, text: "t", reason: "r", category: "other", failures: [] })).toThrow(/allowed class/);
  });
});
