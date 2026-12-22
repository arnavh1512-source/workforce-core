import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeCashRunway } from "../../src/compute/cash-runway.ts";
import { computeMarginByItem } from "../../src/compute/margin-by-item.ts";
import { computeNoshowRate } from "../../src/compute/noshow-rate.ts";
import { computeRepeatRate } from "../../src/compute/repeat-rate.ts";
import type { ComputeResult, Figure } from "../../src/compute/result.ts";
import type { RecordData, StoredRecord } from "../../src/records.ts";

const source = { file: "f.csv", row: 1 };
const tx = (id: number, date: string, amount: number, balance: number | null = null): StoredRecord => ({ id, type: "transaction", source, data: { date, amount, description: "x", category: null, counterparty: null, balance, fee: null } });
const item = (id: number, date: string, name: string, over: Partial<RecordData["item"]> = {}): StoredRecord => ({ id, type: "item", source, data: { date, name, kind: "sale", quantity: 1, unitPrice: 100, unitCost: null, supplier: null, customerRef: null, ...over } });
const visit = (id: number, date: string, customerRef: string | null) => item(id, date, "tea", { customerRef });
const appt = (id: number, date: string, status: RecordData["appointment"]["status"], over: Partial<RecordData["appointment"]> = {}): StoredRecord => ({ id, type: "appointment", source, data: { date, hour: 10, service: "Haircut", status, customerRef: null, ...over } });

const fig = (r: ComputeResult, key: string): Figure => {
  const f = r.figures.find((x) => x.key === key);
  if (!f) throw new Error(`no figure ${key} in ${r.figures.map((x) => x.key).join(" ")}`);
  return f;
};
const val = (r: ComputeResult, key: string) => fig(r, key).value;
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const cash = (rs: StoredRecord[]) => computeCashRunway(rs, { openingBalance: null, asOf: "2025-07-10" });
const YEAR = { from: "2025-01-01", to: "2025-12-31" };
const margin = (rs: StoredRecord[]) => computeMarginByItem(rs, YEAR);
const repeat = (rs: StoredRecord[]) => computeRepeatRate(rs, YEAR);
const noshow = (rs: StoredRecord[]) => computeNoshowRate(rs, YEAR);

// Dates run past both ends of every period above, so out-of-range rows are always in play.
const dayArb = fc.integer({ min: 0, max: 500 }).map((n) => addDays("2024-11-01", n));
const withIds = (arb: fc.Arbitrary<(id: number) => StoredRecord>) => fc.array(arb, { maxLength: 60 }).map((fs) => fs.map((f, i) => f(i + 1)));
const txArb = withIds(fc.tuple(dayArb, fc.integer({ min: -1e6, max: 1e6 }), fc.option(fc.integer({ min: -1e6, max: 1e8 }))).map(([d, a, b]) => (id) => tx(id, d, a, b)));
const money = fc.option(fc.integer({ min: 0, max: 100_000 }));
/** Quantities in thousandths, so the tests can work in exact integers. */
const itemArb = withIds(
  fc
    .record({ d: dayArb, name: fc.constantFrom("Tea", " tea ", "TEA", "Green  Tea", "green tea", "Bun"), kind: fc.constantFrom("sale" as const, "sale" as const, "purchase" as const, "wastage" as const), q: fc.integer({ min: 0, max: 50_000 }), unitPrice: money, unitCost: money, ref: fc.constantFrom("a", "b", "c", "d", null) })
    .map((x) => (id) => item(id, x.d, x.name, { kind: x.kind, quantity: x.q / 1000, unitPrice: x.unitPrice, unitCost: x.unitCost, customerRef: x.ref })),
);
const apptArb = withIds(
  fc
    .record({ d: dayArb, hour: fc.option(fc.integer({ min: 9, max: 12 })), service: fc.constantFrom("Haircut", "haircut ", "Shave"), status: fc.constantFrom("attended" as const, "no_show" as const, "cancelled" as const, "unknown" as const), ref: fc.constantFrom("a", "b", "c", null) })
    .map((x) => (id) => appt(id, x.d, x.status, { hour: x.hour, service: x.service, customerRef: x.ref })),
);
const visitArb = fc.tuple(itemArb, apptArb).map(([a, b]) => [...a, ...b.map((r) => ({ ...r, id: r.id + 1000 }))]);

const BAD_DAY = "2025-02-31";
const tools = [
  { name: "cash-runway", run: cash, arb: txArb, bad: [tx(9999, BAD_DAY, 5e6), tx(9999, "2025-03-03", 1.5), tx(9999, "2025-03-03", Number.NaN)] },
  { name: "margin-by-item", run: margin, arb: itemArb, bad: [item(9999, BAD_DAY, "Tea"), item(9999, "2025-03-03", "Tea", { quantity: -4 }), item(9999, "2025-03-03", "Tea", { unitPrice: -5 }), item(9999, "2025-03-03", "Tea", { unitCost: -5 }), item(9999, "2025-03-03", "  "), item(9999, "2025-03-03", "Tea", { quantity: 1e9, unitPrice: 1e13 }), item(9999, "2025-03-03", "Tea", { unitPrice: null })] },
  { name: "repeat-rate", run: repeat, arb: visitArb, bad: [visit(9999, BAD_DAY, "a"), item(9999, "2025-03-03", "Tea", { customerRef: "a", quantity: -1 }), visit(9999, "2025-03-03", null), visit(9999, "2025-03-03", " ")] },
  { name: "noshow-rate", run: noshow, arb: apptArb, bad: [appt(9999, BAD_DAY, "no_show"), appt(9999, "2025-03-03", "no_show", { hour: 99 }), appt(9999, "2025-03-03", "no_show", { service: " " }), appt(9999, "2025-03-03", "maybe" as never)] },
];

describe.each(tools)("$name: rules every tool keeps", ({ name, run, arb, bad }) => {
  it("gives unknown, not zero, for empty input", () => {
    const r = run([]);
    expect(r.tool).toBe(name);
    expect(r.figures.length).toBeGreaterThan(0);
    for (const f of r.figures) expect([f.value, typeof f.unknown, f.recordIds]).toEqual([null, "string", []]);
    expect(r.confidence.level).toBe("low");
  });

  it("does not depend on input order", async () => {
    const pair = arb.chain((rs) => fc.tuple(fc.constant(rs), fc.shuffledSubarray(rs, { minLength: rs.length })));
    await fc.assert(
      fc.property(pair, ([rs, mixed]) => {
        expect(run(mixed)).toEqual(run(rs));
      }),
    );
  });

  it("skips one bad row with a reason and leaves every figure as it was", async () => {
    await fc.assert(
      fc.property(arb, fc.constantFrom(...bad), (rs, b) => {
        const r = run([...rs, b]);
        expect(r.figures).toEqual(run(rs).figures);
        expect(r.skipped.filter((s) => s.recordId === 9999)).toEqual([{ recordId: 9999, why: expect.stringMatching(/\w/) }]);
      }),
    );
  });

  it("never throws on a row with no data, and a value is null exactly when a reason is given", async () => {
    await fc.assert(
      fc.property(arb, (rs) => {
        const given = new Set(rs.map((r) => r.id));
        for (const type of ["transaction", "item", "appointment"]) run([...rs, { id: 9999, type, source, data: null } as never]);
        for (const f of run(rs).figures) {
          expect(f.value === null).toBe(f.unknown !== undefined);
          expect(f.value === null || (Number.isFinite(f.value) && !Object.is(f.value, -0))).toBe(true);
          expect(f.recordIds).toEqual([...new Set(f.recordIds)].sort((a, b) => a - b));
          expect(f.recordIds.every((id) => given.has(id))).toBe(true);
          if (f.value !== null) expect(f.recordIds.length).toBeGreaterThan(0);
        }
      }),
    );
  });

  it("does not throw on a period that is not a real day", () => {
    const fn = { "cash-runway": () => computeCashRunway([tx(1, "2025-01-01", 1)], { openingBalance: 5, asOf: BAD_DAY }), "margin-by-item": () => computeMarginByItem([item(1, "2025-01-01", "Tea")], { from: "2025-02-01", to: "2025-01-01" }), "repeat-rate": () => computeRepeatRate([visit(1, "2025-01-01", "a")], { from: BAD_DAY, to: "x" }), "noshow-rate": () => computeNoshowRate([appt(1, "2025-01-01", "no_show")], { from: "x", to: BAD_DAY }) }[name]!;
    expect(fn().notes.join()).toMatch(/not (a real|valid)/);
  });
});

describe("computeCashRunway", () => {
  // Apr: +1000 - 4000 = -3000. May: -1000. Jun: -2000. Average (-3000 - 1000 - 2000) / 3 = -2000.
  const three = [tx(1, "2025-04-01", 1000), tx(2, "2025-04-30", -4000), tx(3, "2025-05-15", -1000), tx(4, "2025-06-30", -2000)];

  it("works out expected, best and worst from the client's own months", () => {
    // 9000 / 2000 = 4.5; best (May) 9000 / 1000 = 9; worst (Apr) 9000 / 3000 = 3.
    const r = computeCashRunway([...three, tx(5, "2025-07-01", -50_000)], { openingBalance: 9000, asOf: "2025-07-31" });
    expect(val(r, "net:2025-04")).toBe(-3000);
    expect([val(r, "avg_net"), val(r, "burn"), val(r, "balance")]).toEqual([-2000, 2000, 9000]);
    expect([val(r, "months_left.expected"), val(r, "months_left.best"), val(r, "months_left.worst")]).toEqual([4.5, 9, 3]);
    expect(fig(r, "months_left.expected").recordIds).toEqual([1, 2, 3, 4]);
    expect(fig(r, "months_left.worst").recordIds).toEqual([1, 2]);
    expect(r.figures.some((f) => f.key === "net:2025-07")).toBe(false); // asOf's own month is not complete
    expect(r.confidence.level).toBe("medium");
  });

  it("rounds the runway down", () => {
    // 3999 / 2000 = 1.9995, shown as 1.9 and not 2.
    expect(val(computeCashRunway(three, { openingBalance: 3999, asOf: "2025-07-01" }), "months_left.expected")).toBe(1.9);
  });

  it("says a gap is a gap and does not average it as zero", () => {
    // Mar -3000, Apr nothing, May -1000: -4000 / 2 = -2000 (counting April as zero would give -1333).
    const r = computeCashRunway([tx(1, "2025-03-05", -3000), tx(2, "2025-05-05", -1000)], { openingBalance: 4000, asOf: "2025-06-10" });
    expect([val(r, "avg_net"), val(r, "burn"), val(r, "months_left.expected")]).toEqual([-2000, 2000, 2]);
    expect(r.notes.join()).toContain("2025-04");
    expect(r.figures.some((f) => f.key === "net:2025-04")).toBe(false);
    expect(r.confidence).toEqual({ level: "low", reason: expect.stringContaining("1 missing") });
  });

  it("reports months missing at the end, and knows nothing when all six are missing", () => {
    const r = computeCashRunway([tx(1, "2024-11-05", -3000)], { openingBalance: 4000, asOf: "2025-06-10" });
    expect(r.notes.join()).toContain("2024-12 to 2025-05");
    expect([val(r, "burn"), val(r, "months_left.expected"), val(r, "net:2024-11")]).toEqual([null, null, -3000]);
  });

  it("averages only the last six months", () => {
    // Nov 2024 is month seven back from June 2025 and must not count: six months of -100.
    const months = ["2024-12", "2025-01", "2025-02", "2025-03", "2025-04", "2025-05"].map((m, i) => tx(i + 2, `${m}-10`, -100));
    const r = computeCashRunway([tx(1, "2024-11-10", -90_000), ...months], { openingBalance: 1000, asOf: "2025-06-10" });
    expect([val(r, "burn"), val(r, "months_left.worst"), r.confidence.level]).toEqual([100, 10, "high"]);
  });

  it("gives null, not infinity, when cash is not burning", () => {
    // +500 and -200: average +150. The worst month still burns: 1000 / 200 = 5.
    const r = computeCashRunway([tx(1, "2025-05-05", 500), tx(2, "2025-06-05", -200)], { openingBalance: 1000, asOf: "2025-07-10" });
    for (const k of ["expected", "best"]) expect(fig(r, `months_left.${k}`)).toMatchObject({ value: null, unknown: "not burning cash" });
    expect([val(r, "months_left.worst"), val(r, "avg_net"), val(r, "burn")]).toEqual([5, 150, null]);
  });

  it("falls back to the last balance, and is unknown without one", () => {
    const r = cash([...three, tx(9, "2025-07-02", -10, 6000), tx(10, "2025-07-11", 1, 999)]);
    expect(fig(r, "balance")).toMatchObject({ value: 6000, recordIds: [9] }); // row 10 is after asOf
    expect(fig(r, "months_left.expected")).toMatchObject({ value: 3, recordIds: [1, 2, 3, 4, 9] }); // 6000 / 2000
    const none = cash([tx(8, "2025-04-02", 0, 6000), ...three]);
    expect([val(none, "balance"), val(none, "months_left.expected"), val(none, "burn")]).toEqual([null, null, 2000]);
    expect(fig(none, "months_left.expected").unknown).toContain("balance");
  });

  it("finds the closing balance of the last day whichever way the statement runs", () => {
    // 1000 -> -300 -> 700 -> -200 -> 500. The day closes at 500.
    const first = (id: number) => tx(id, "2025-07-02", -300, 700);
    const second = (id: number) => tx(id, "2025-07-02", -200, 500);
    expect(val(cash([first(1), second(2)]), "balance")).toBe(500);
    expect(val(cash([second(1), first(2)]), "balance")).toBe(500);
  });

  it("gives zero months when the money is already gone", () => {
    expect(val(computeCashRunway(three, { openingBalance: -5, asOf: "2025-07-01" }), "months_left.expected")).toBe(0);
  });

  it("property: monthly nets add up to the input, and worst <= expected <= best", async () => {
    await fc.assert(
      fc.property(txArb, fc.integer({ min: 0, max: 1e8 }), (rs, openingBalance) => {
        const r = computeCashRunway(rs, { openingBalance, asOf: "2025-07-10" });
        const before = rs.filter((x) => x.type === "transaction" && x.data.date < "2025-07-01");
        const nets = r.figures.filter((f) => f.key.startsWith("net:"));
        expect(nets.reduce((s, f) => s + f.value!, 0)).toBe(before.reduce((s, x) => s + (x.data as RecordData["transaction"]).amount, 0));
        expect(nets.flatMap((f) => f.recordIds).sort((a, b) => a - b)).toEqual(before.map((x) => x.id));
        const [e, b, w] = ["expected", "best", "worst"].map((k) => val(r, `months_left.${k}`));
        if (e != null) expect(w!).toBeLessThanOrEqual(e);
        if (e != null && b != null) expect(e).toBeLessThanOrEqual(b);
      }),
    );
  });
});

describe("computeMarginByItem", () => {
  it("adds up revenue and margin per item, whatever the case and spacing of the name", () => {
    // tea: 2*100 + 3*100 = 500 revenue, cost 2*60 + 3*70 = 330, margin 170, 170/500 = 34%.
    // bun: 1.5 * 333 = 499.5 -> 500 revenue, cost 1.5 * 201 = 301.5 -> 302, margin 198, 39.6%.
    const r = margin([item(1, "2025-01-05", "Tea", { quantity: 2, unitCost: 60 }), item(2, "2025-01-06", "  TEA ", { quantity: 3, unitCost: 70 }), item(3, "2025-01-06", "Bun", { quantity: 1.5, unitPrice: 333, unitCost: 201 }), item(4, "2026-01-01", "Tea"), item(5, "2025-01-06", "Tea", { kind: "wastage" })]);
    expect([val(r, "item_revenue:tea"), val(r, "item_margin:tea"), val(r, "item_margin_bp:tea")]).toEqual([500, 170, 3400]);
    expect([val(r, "item_revenue:bun"), val(r, "item_margin:bun"), val(r, "item_margin_bp:bun")]).toEqual([500, 198, 3960]);
    // 368 / 1000 = 36.8%.
    expect(["revenue", "revenue_known_cost", "margin_known", "margin_known_bp", "items_unknown_cost"].map((k) => val(r, k))).toEqual([1000, 1000, 368, 3680, 0]);
    expect(fig(r, "revenue").recordIds).toEqual([1, 2, 3]);
    expect(r.confidence.level).toBe("low"); // 3 lines
  });

  it("rounds a half up despite float noise", () => {
    // 0.145 * 100 is 14.5, so 15; plain floating point gives 14.499999999999998.
    expect(val(margin([item(1, "2025-01-05", "Tea", { quantity: 0.145 })]), "revenue")).toBe(15);
  });

  it("uses the latest purchase cost on or before the sale", () => {
    const rs = [
      item(1, "2024-12-20", "tea", { kind: "purchase", unitPrice: 40 }), // before the period, still the cost
      item(2, "2025-02-01", "Tea", { kind: "purchase", unitPrice: null, unitCost: 50 }),
      item(3, "2025-03-01", "Tea", { kind: "purchase", unitPrice: 90 }),
      item(4, "2025-01-10", "Tea"), // 100 - 40
      item(5, "2025-02-01", "Tea"), // 100 - 50, same day
      item(6, "2025-02-20", "Tea"), // 100 - 50, the purchase of March is not known yet
    ];
    const r = margin(rs);
    expect(fig(r, "item_margin:tea")).toMatchObject({ value: 160, recordIds: [1, 2, 4, 5, 6] }); // 60 + 50 + 50
    expect(fig(r, "revenue").recordIds).toEqual([4, 5, 6]);
  });

  it("keeps an unknown cost unknown while still reporting revenue", () => {
    // tea has one of two lines without a cost; bun is known: 100 - 30 = 70.
    const r = margin([item(1, "2025-01-05", "Tea", { unitCost: 60 }), item(2, "2025-01-05", "Tea"), item(3, "2025-01-06", "Tea", { kind: "purchase", unitCost: 1 }), item(4, "2025-01-05", "Bun", { unitCost: 30 })]);
    expect(fig(r, "item_margin:tea")).toMatchObject({ value: null, unknown: expect.stringContaining("1 of 2") });
    expect(["item_revenue:tea", "revenue", "revenue_known_cost", "margin_known", "items_unknown_cost"].map((k) => val(r, k))).toEqual([200, 300, 100, 70, 1]);
    expect(fig(r, "items_unknown_cost").recordIds).toEqual([2]);
  });

  it("says when a sale has no price", () => {
    const r = margin([item(1, "2025-01-05", "Tea", { unitPrice: null, unitCost: 5 }), item(2, "2025-01-05", "Bun", { unitCost: 5 })]);
    expect(r.skipped).toEqual([{ recordId: 1, why: expect.stringContaining("no unit price") }]);
    expect(r.notes.join()).toContain("understated");
  });

  it("property: totals match an independent count in exact integers, and unknown cost never becomes zero", async () => {
    const norm = (s: string) => s.trim().split(/\s+/).join(" ").toLowerCase();
    await fc.assert(
      fc.property(itemArb, (rs) => {
        const r = margin(rs);
        const data = rs.map((x) => ({ id: x.id, ...(x.data as RecordData["item"]) }));
        const line = (q: number, p: number) => Number((BigInt(Math.round(q * 1000)) * BigInt(p) + 500n) / 1000n);
        let revenue = 0;
        const unknown = new Set<string>();
        const margins = new Map<string, number>();
        const sales = data.filter((d) => d.kind === "sale" && d.unitPrice !== null && d.date >= YEAR.from && d.date <= YEAR.to);
        for (const s of sales) {
          const name = norm(s.name);
          let cost = s.unitCost;
          let best = "";
          if (cost === null) for (const p of data) if (p.kind === "purchase" && norm(p.name) === name && p.date <= s.date && p.date >= best && (p.unitCost ?? p.unitPrice) !== null) [cost, best] = [p.unitCost ?? p.unitPrice, p.date];
          revenue += line(s.quantity, s.unitPrice!);
          if (cost === null) unknown.add(name);
          else margins.set(name, (margins.get(name) ?? 0) + line(s.quantity, s.unitPrice!) - line(s.quantity, cost));
        }
        if (!sales.length) {
          expect(val(r, "revenue")).toBeNull();
          return;
        }
        expect(val(r, "revenue")).toBe(revenue);
        expect(val(r, "items_unknown_cost")).toBe(unknown.size);
        for (const name of new Set(sales.map((s) => norm(s.name)))) expect(val(r, `item_margin:${name}`)).toBe(unknown.has(name) ? null : margins.get(name)!);
        const sum = (prefix: string) => r.figures.filter((f) => f.key.startsWith(prefix)).reduce((s, f) => s + (f.value ?? 0), 0);
        expect(sum("item_revenue:")).toBe(revenue);
        expect(val(r, "margin_known") ?? 0).toBe(sum("item_margin:"));
      }),
    );
  });
});

describe("computeRepeatRate", () => {
  it("counts returns inside each window, once per day", () => {
    // a: back on day 30. b: back on day 31. c: twice on the first day only. d: back on day 90.
    // 30 days: a = 1/4. 60 days: a, b = 2/4. 90 days: a, b, d = 3/4.
    const r = repeat([visit(1, "2025-01-01", "a"), visit(2, "2025-01-31", "a"), visit(3, "2025-01-01", "b"), visit(4, "2025-02-01", "b"), visit(5, "2025-01-01", "c"), visit(6, "2025-01-01", " c "), visit(7, "2025-01-01", "d"), appt(8, "2025-04-01", "attended", { customerRef: "d" }), appt(9, "2025-01-03", "no_show", { customerRef: "c" }), item(10, "2025-01-04", "tea", { kind: "purchase", customerRef: "c" })]);
    expect(["customers", "repeat_30d", "repeat_60d", "repeat_90d"].map((k) => val(r, k))).toEqual([4, 2500, 5000, 7500]);
    expect(val(r, "cohort:2025-01:repeat_60d")).toBe(5000);
    expect(fig(r, "repeat_30d").recordIds).toEqual([1, 2, 3, 5, 6, 7]);
    expect(r.skipped).toEqual([]);
  });

  it("leaves out customers whose window has not passed, even if they already came back", () => {
    // to = 31 Mar. a (1 Jan): 30, 60 and 89 days on, so judged at 30 and 60. b (1 Mar): exactly 30 days on.
    // c (2 Mar): 29 days, not judged, though back on 5 Mar. 30 days: a no, b no = 0/2.
    const r = computeRepeatRate([visit(1, "2025-01-01", "a"), visit(2, "2025-03-01", "b"), visit(3, "2025-03-02", "c"), visit(4, "2025-03-05", "c")], { from: "2025-01-01", to: "2025-03-31" });
    expect(["repeat_30d", "excluded_30d", "repeat_60d", "excluded_60d", "repeat_90d", "excluded_90d"].map((k) => val(r, k))).toEqual([0, 1, 0, 2, null, 3]);
    expect(fig(r, "excluded_30d").recordIds).toEqual([3]);
    expect(fig(r, "repeat_30d").label).toContain("0 of 2, low sample; 1 excluded");
    expect(fig(r, "repeat_90d").unknown).toContain("90 days");
    expect(val(r, "cohort:2025-03:customers")).toBe(2);
    expect(r.notes.join()).toContain("1 customer left out of the 30-day rate");
  });

  it("states confidence from the number of customers judged", () => {
    const many = (n: number) => repeat(Array.from({ length: n }, (_, i) => visit(i + 1, "2025-01-01", `c${i}`)));
    expect([29, 30, 99, 100].map((n) => many(n).confidence.level)).toEqual(["low", "medium", "medium", "high"]);
  });

  it("property: matches an independent count, and cohorts add up to the total", async () => {
    await fc.assert(
      fc.property(visitArb, (rs) => {
        const r = repeat(rs);
        const seen: Record<string, Set<string>> = {};
        for (const x of rs) {
          const d = x.data as Partial<RecordData["item"] & RecordData["appointment"]>;
          if ((d.kind === "sale" || d.status === "attended") && d.customerRef && d.date!.startsWith("2025")) (seen[d.customerRef] ??= new Set()).add(d.date!);
        }
        const people = Object.values(seen).map((s) => [...s].sort());
        expect(val(r, "customers") ?? 0).toBe(people.length);
        expect(r.figures.filter((f) => /^cohort:.*:customers$/.test(f.key)).reduce((s, f) => s + f.value!, 0)).toBe(people.length);
        for (const days of [30, 60, 90]) {
          const judged = people.filter((p) => addDays(p[0]!, days) <= YEAR.to);
          const back = judged.filter((p) => p[1] !== undefined && p[1] <= addDays(p[0]!, days));
          expect(val(r, `repeat_${days}d`)).toBe(judged.length ? Math.round((back.length * 10_000) / judged.length) : null);
          expect(val(r, `excluded_${days}d`) ?? 0).toBe(people.length - judged.length);
        }
      }),
    );
  });
});

describe("computeNoshowRate", () => {
  it("leaves cancelled and unknown out of the rate and counts them apart", () => {
    // 2025-01-06 is a Monday. Monday: 1 missed of 2 = 50%. Tuesday: 0 of 2. Overall 1 of 4 = 25%.
    const r = noshow([appt(1, "2025-01-06", "no_show"), appt(2, "2025-01-06", "attended", { hour: 11 }), appt(3, "2025-01-07", "attended", { hour: null }), appt(4, "2025-01-07", "attended", { service: " HAIRCUT" }), appt(5, "2025-01-07", "cancelled", { service: "Shave" }), appt(6, "2025-01-07", "unknown"), appt(7, "2024-12-31", "no_show")]);
    expect(["noshow_rate", "attended", "no_show", "cancelled", "unknown_status"].map((k) => val(r, k))).toEqual([2500, 3, 1, 1, 1]);
    expect(["weekday:mon", "weekday:tue", "hour:10", "hour:11", "hour:unknown", "service:haircut"].map((k) => val(r, k))).toEqual([5000, 0, 5000, 0, 0, 2500]);
    expect(fig(r, "service:shave")).toMatchObject({ value: null, unknown: expect.any(String) }); // only a cancellation
    expect(fig(r, "noshow_rate").recordIds).toEqual([1, 2, 3, 4]);
    expect(r.confidence.level).toBe("low");
  });

  it("flags groups under ten appointments", () => {
    const n = (count: number) => fig(noshow(Array.from({ length: count }, (_, i) => appt(i + 1, "2025-01-06", "attended"))), "weekday:mon").label;
    expect(n(9)).toContain("low sample");
    expect(n(10)).not.toContain("low sample");
  });

  it("property: counts match the input and each breakdown covers it exactly", async () => {
    await fc.assert(
      fc.property(apptArb, (rs) => {
        const r = noshow(rs);
        const inRange = rs.filter((x) => (x.data as RecordData["appointment"]).date.startsWith("2025")).map((x) => ({ id: x.id, status: (x.data as RecordData["appointment"]).status }));
        const n = (s: string) => inRange.filter((x) => x.status === s).length;
        expect([val(r, "attended"), val(r, "no_show"), val(r, "cancelled"), val(r, "unknown_status")]).toEqual(inRange.length ? [n("attended"), n("no_show"), n("cancelled"), n("unknown")] : [null, null, null, null]);
        const base = n("attended") + n("no_show");
        expect(val(r, "noshow_rate")).toBe(base ? Math.round((n("no_show") * 10_000) / base) : null);
        const baseIds = inRange.filter((x) => x.status === "attended" || x.status === "no_show").map((x) => x.id);
        for (const by of ["weekday:", "hour:", "service:"]) expect(r.figures.filter((f) => f.key.startsWith(by)).flatMap((f) => f.recordIds).sort((a, b) => a - b)).toEqual(baseIds);
      }),
    );
  });
});
