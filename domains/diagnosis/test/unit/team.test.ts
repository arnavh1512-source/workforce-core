import { describe, expect, it } from "vitest";
import { queryRecords, type Query } from "../../src/compute/query.ts";
import type { ComputeResult } from "../../src/compute/result.ts";
import type { StoredRecord } from "../../src/records.ts";
import { evaluate, RunResults } from "../../src/team/results.ts";
import { overlaps, RunState, teamTools } from "../../src/team/run-state.ts";
import { display, type FindingContent } from "../../src/team/types.ts";

const res = (figures: Array<[string, number | null, number[]?]>, tool = "compute_x", params: ComputeResult["params"] = {}): ComputeResult => ({ tool, params, figures: figures.map(([key, value, recordIds = [1]]) => ({ key, label: key, value, unit: "paise", recordIds, ...(value === null ? { unknown: "not recorded" } : {}) })), confidence: { level: "high", reason: "ok" }, assumptions: [], skipped: [], notes: [] });
const tx = (id: number, date: string, amount: number, category: string | null = "Rent"): StoredRecord => ({ id, type: "transaction", data: { date, amount, description: "d", category, counterparty: null, balance: null, fee: null }, source: { file: "bank.csv", row: id + 1 } });

describe("display: one way to write a figure", () => {
  it("Indian grouping, sign first, unknown is a word", () => {
    expect([display({ value: 12_500_000, unit: "paise" }), display({ value: -5, unit: "paise" }), display({ value: 1250, unit: "bp" }), display({ value: 123456, unit: "count" }), display({ value: 3.5, unit: "months" }), display({ value: 1, unit: "days" }), display({ value: null, unit: "paise" })])
      .toEqual(["₹1,25,000.00", "-₹0.05", "12.50%", "1,23,456", "3.5 months", "1 day", "unknown"]);
  });
});

describe("calculate", () => {
  const r = new RunResults();
  const a = r.add(res([["rent", 10_000, [1, 2]], ["gap", null, [3]]]));
  const calc = (expression: string, o: { key?: string; assumptions?: Array<{ name: string; value: number; reason: string }> } = {}) => r.calculate({ label: "x", expression, unit: "paise", inputs: [{ name: "a", resultId: a, key: o.key ?? "rent" }], assumptions: o.assumptions ?? [] });
  it("arithmetic only, on cited figures, carrying their records", () => {
    expect(calc("(a + a) * 12 / 100").figures[0]).toMatchObject({ value: 2400, recordIds: [1, 2] });
    expect(evaluate("-2 * (3 - 5) / 4", new Map()).value).toBe(1);
    for (const bad of ["a; process.exit()", "a.constructor", "a ** 2", "a +", "(a", "", "b", "a[0]", "12 * 100"]) expect(() => calc(bad), bad).toThrow();
    expect(() => calc("a / (a - a)")).toThrow(/zero/);
    expect(() => r.calculate({ label: "x", expression: "a", unit: "paise", inputs: [{ name: "a", resultId: a, key: "nope" }], assumptions: [] })).toThrow(/no figure/);
  });
  it("a constant other than 12 and 100 must be a named assumption with a reason", () => {
    expect(() => calc("a * 1.3")).toThrow(/named assumption/);
    expect(calc("a * growth", { assumptions: [{ name: "growth", value: 1.3, reason: "the owner's plan" }] })).toMatchObject({ assumptions: ["growth = 1.3: the owner's plan"], confidence: { level: "medium" } });
    expect(() => calc("a * growth", { assumptions: [{ name: "growth", value: 1.3, reason: " " }] })).toThrow(/reason/);
  });
  it("an unknown input gives an unknown answer, never zero", () => {
    expect(calc("a * 12", { key: "gap" }).figures[0]).toMatchObject({ value: null, unknown: expect.stringContaining("not recorded") });
  });
});

describe("query_records", () => {
  const rs: StoredRecord[] = [tx(1, "2026-01-05", -100), tx(2, "2026-01-20", -50, null), tx(3, "2026-02-01", 500, "Sales"),
    { id: 4, type: "item", data: { date: "2026-01-01", name: "Chai", kind: "sale", quantity: 2, unitPrice: null, unitCost: null, supplier: null, customerRef: null }, source: { file: "f", row: 2 } }];
  const q = (o: Partial<Query>): ComputeResult => queryRecords(rs, { type: "transaction", measure: "sum", field: "amount", where: [], groupBy: null, ...o });
  it("filters, groups and adds up; what is missing is left out and said, not counted as zero", () => {
    expect(q({ where: [{ field: "direction", op: "eq", value: "out" }] }).figures).toEqual([expect.objectContaining({ key: "all", value: -150, recordIds: [1, 2] })]);
    expect(q({ groupBy: "month" }).figures.map((f) => [f.key, f.value])).toEqual([["2026-02", 500], ["2026-01", -150]]);
    expect(q({ where: [{ field: "category", op: "missing", value: null }], measure: "count", field: null }).figures[0]).toMatchObject({ value: 1, recordIds: [2] });
    expect(q({ where: [{ field: "date", op: "from", value: "2026-01-20" }, { field: "date", op: "to", value: "2026-01-31" }] }).figures[0]!.value).toBe(-50);
    const chai = q({ type: "item", field: "line" });
    expect(chai.figures[0]).toMatchObject({ value: null, unknown: "line is not recorded" });
    expect(q({ where: [{ field: "date", op: "from", value: "2030-01-01" }] }).figures[0]).toMatchObject({ value: null, unknown: "no matching records" });
    expect(q({}).confidence.level).toBe("low");
  });
  it("only known fields; anything else is refused", () => {
    expect(() => q({ groupBy: "description" })).toThrow(/no field/);
    expect(() => q({ field: "balance; DROP TABLE" })).toThrow(/can add up only/);
    expect(() => q({ type: "users" as never })).toThrow(/unknown record type/);
  });
});

describe("recompute and overlaps", () => {
  const records = [tx(1, "2026-01-05", -100), tx(2, "2026-01-20", -50)];
  const state = () => new RunState({ project: "p", runId: "r", domain: null as never, records, computes: { compute_sum: (rs) => ({ ...res([["total", rs.reduce((n, r) => n + (r.type === "transaction" ? r.data.amount : 0), 0), [1, 2]]]), tool: "compute_sum" }) } });
  it("a result computes again to the same figures; a tampered input breaks everything calculated from it", () => {
    const s = state();
    const id = s.compute("compute_sum", {});
    const y = s.results.add(s.results.calculate({ label: "y", expression: "t * 12", unit: "paise", inputs: [{ name: "t", resultId: id, key: "total" }], assumptions: [] }));
    expect(s.recompute(s.results.get(y)!)!.figures).toEqual(s.results.get(y)!.figures);
    const bad = s.results.add({ ...res([["total", -999, [1, 2]]]), tool: "compute_sum" });
    const z = s.results.add(s.results.calculate({ label: "z", expression: "t * 12", unit: "paise", inputs: [{ name: "t", resultId: bad, key: "total" }], assumptions: [] }));
    expect(s.recompute(s.results.get(z)!)).toBeNull();
    expect(s.recompute({ ...res([]), tool: "made_up" })).toBeNull();
  });
  it("calculations nested in calculations recompute each input once per call, and from the records every call", () => {
    let calls = 0;
    const s = new RunState({ project: "p", runId: "r", domain: null as never, records, computes: { compute_sum: () => (calls++, { ...res([["value", 1, [1]]]), tool: "compute_sum" }) } });
    let id = s.compute("compute_sum", {});
    // 4 levels of 12 inputs each: 20,736 recomputations if every use were repeated.
    const names = "abcdefghijkl".split("");
    for (let level = 0; level < 4; level++) id = s.results.add(s.results.calculate({ label: "sum", expression: names.join("+"), unit: "count", inputs: names.map((name) => ({ name, resultId: id, key: "value" })), assumptions: [] }));
    calls = 0;
    expect(s.recompute(s.results.get(id)!)!.figures[0]!.value).toBe(12 ** 4);
    expect(calls).toBe(1);
    s.recompute(s.results.get(id)!);
    expect(calls).toBe(2);
  });
  it("two findings that rest on the same records, or on the same invoice in two files, overlap; others do not", () => {
    const inv = (id: number, number: string, file: string): StoredRecord => ({ id, type: "invoice", data: { number, date: "2026-01-01", dueDate: null, party: "Shah", direction: "sale", total: 100, tax: null, paidOn: null }, source: { file, row: 2 } });
    const s = new RunState({ project: "p", runId: "r", domain: null as never, records: [...records, inv(3, "INV-1", "a"), inv(4, "inv-1", "b"), inv(5, "INV-2", "b")], computes: {} });
    const f = (...ids: number[]): FindingContent => ({ domains: ["finance"], claim: "claim", figures: [], twelveMonthValue: { value: 1, resultId: s.results.add(res([["v", 1, ids]])), key: "v" }, confidence: "high", confidenceReason: "ok", unknowns: [] });
    expect(overlaps(f(1, 2), f(2), s)).toEqual({ reason: "same_rows", recordIds: [2] });
    expect(overlaps(f(3), f(4), s)).toEqual({ reason: "same_keys", recordIds: [3, 4] });
    expect(overlaps(f(3), f(5), s)).toBeNull();
    expect(overlaps(f(1), { ...f(1), twelveMonthValue: undefined }, s)).toBeNull();
  });
  it("a tool bound to one client refuses another client's session", async () => {
    const t = teamTools(state(), () => "analyst").find((x) => x.name === "list_results")!;
    await expect(t.execute({}, { identity: { projectId: "someone-else" } } as never)).rejects.toThrow(/another client/);
  });
});
