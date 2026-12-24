import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { anomalies, forecast, profitLeaks, weeklyMetrics } from "../../src/compute/functions.ts";
import { formatInr, collectMetrics, type Metric } from "../../src/compute/metric.ts";
import { importOrders, toPaise } from "../../src/console/csv-import.ts";
import { sourcesFromImports } from "../../src/console/imports.ts";
import { addDays, type Order } from "../../src/model.ts";
import { isoWeek, weekdayOf } from "../../src/scheduler.ts";
import { localizeSources, toZonedIso } from "../../src/timezone.ts";
import { weekOf } from "../../src/workspace-adapter.ts";

/**
 * The shop reports' arithmetic over made-up orders: totals, refunds, the sum of
 * days, time zone borders and whole paise. Each expected figure is worked out
 * here again, plainly, and compared with the product's.
 */
const MONDAY = "2026-12-07";
const opts = { numRuns: 150 };
const paise = fc.integer({ min: 0, max: 5_000_000_00 });

/** An order on a day of the two weeks around MONDAY (days -7 to 6). */
const order = fc.record({ day: fc.integer({ min: -9, max: 8 }), total: paise, refund: fc.integer({ min: 0, max: 100 }), cancelled: fc.boolean(), cod: fc.boolean(), minute: fc.integer({ min: 0, max: 1439 }) });
type Made = typeof order extends fc.Arbitrary<infer T> ? T : never;
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00`;
const toOrders = (made: Made[]): Order[] => made.map((o, i) => ({
  id: `ord_${i}`, createdAt: `${addDays(MONDAY, o.day)}T${hhmm(o.minute)}.000Z`, customerId: null, lineItems: [], subtotal: o.total, discount: 0, shipping: 0, total: o.total,
  currency: "INR", paymentMethod: o.cod ? "cod" : "prepaid", financialStatus: "paid", refundedAmount: Math.floor((o.total * o.refund) / 100), cancelled: o.cancelled, pincode: null, note: "", tags: [],
}));
const week = (orders: Order[]) => weeklyMetrics({ weekStart: MONDAY }, { orders, customers: { unavailable: "none" } }) as Extract<ReturnType<typeof weeklyMetrics>, { netSales: Metric }>;
const inWeek = (o: Made, from = 0) => !o.cancelled && o.day >= from && o.day < from + 7;
const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const whole = (x: unknown) => {
  for (const { path, metric } of collectMetrics(x)) if (metric.unit === "inr_minor" && metric.value !== null) expect(Number.isSafeInteger(metric.value), path).toBe(true);
};

describe("weekly figures", () => {
  it("totals, refunds and net sales are the sums of the week's orders, cancelled left out", () => {
    fc.assert(fc.property(fc.array(order, { maxLength: 40 }), (made) => {
      const r = week(toOrders(made));
      const w = made.filter((o) => inWeek(o)), refund = (o: Made) => Math.floor((o.total * o.refund) / 100);
      expect(r.orders.value).toBe(w.length);
      expect(r.grossSales.value).toBe(total(w.map((o) => o.total)));
      expect(r.refunds.value).toBe(total(w.map(refund)));
      expect(r.netSales.value).toBe(total(w.map((o) => o.total - refund(o))));
      expect(r.previousWeek.netSales.value).toBe(total(made.filter((o) => inWeek(o, -7)).map((o) => o.total - refund(o))));
      expect(r.averageOrderValue.value).toBe(w.length ? Math.round(r.netSales.value! / w.length) : null);
      if (w.length) expect(Math.abs(r.codShare.value! - (100 * w.filter((o) => o.cod).length) / w.length)).toBeLessThanOrEqual(0.005 + 1e-9);
      whole(r);
    }), opts);
  });
  it("the week is the sum of its days", () => {
    fc.assert(fc.property(fc.array(order, { maxLength: 30 }), (made) => {
      const all = toOrders(made);
      const days = Array.from({ length: 7 }, (_, d) => week(all.filter((o) => o.createdAt.startsWith(addDays(MONDAY, d)))));
      const whole_ = week(all);
      for (const k of ["orders", "grossSales", "refunds", "netSales"] as const) expect(total(days.map((d) => d[k].value!))).toBe(whole_[k].value);
    }), opts);
  });
  it("the other money figures are whole paise, and add up", () => {
    fc.assert(fc.property(fc.array(order, { maxLength: 40 }), (made) => {
      const orders = toOrders(made);
      const leaks = profitLeaks({ from: MONDAY, to: addDays(MONDAY, 6) }, { orders, shipments: { unavailable: "none" }, metaAds: { unavailable: "none" }, googleAds: { unavailable: "none" }, settlements: { unavailable: "none" }, products: [] }) as { components: Record<string, Metric>; total: Metric };
      expect(leaks.total.value).toBe(total(Object.values(leaks.components).map((m) => m.value ?? 0)));
      const asOf = addDays(MONDAY, 6);
      const f = forecast({ asOf }, { orders }) as { low: Metric; expectedNetSales: Metric; high: Metric };
      expect(f.low.value!).toBeLessThanOrEqual(f.expectedNetSales.value! + 1);
      expect(f.expectedNetSales.value!).toBeLessThanOrEqual(f.high.value! + 1);
      whole([leaks, f, anomalies({ asOf }, { orders, shipments: { unavailable: "none" } })]);
    }), opts);
  });
  it("an amount read from a file and shown again is the same amount", () => {
    fc.assert(fc.property(fc.integer({ min: -(10 ** 11), max: 10 ** 11 }), (p) => {
      const text = `${p < 0 ? "-" : ""}${Math.floor(Math.abs(p) / 100)}.${String(Math.abs(p) % 100).padStart(2, "0")}`;
      expect(toPaise(text)).toBe(p);
      expect(toPaise(formatInr(p).replace(/[₹,]/g, ""))).toBe(p);
    }), opts);
  });
});

/** Zones ahead, behind, on the half and quarter hour, and with summer time. */
const zone = fc.constantFrom("Asia/Kolkata", "Asia/Kathmandu", "Pacific/Chatham", "Pacific/Kiritimati", "Pacific/Pago_Pago", "America/New_York", "Europe/London", "Australia/Lord_Howe", "UTC");

describe("time zone borders", () => {
  it("an order counts in the week of the shop's own day, and only there", async () => {
    // Instants within a day and a half of the two ends of the week.
    const instant = fc.tuple(fc.constantFrom(MONDAY, addDays(MONDAY, 7), "2026-03-09", "2026-11-02"), fc.integer({ min: -36 * 60, max: 36 * 60 }))
      .map(([day, m]) => new Date(Date.parse(`${day}T00:00:00Z`) + m * 60_000).toISOString());
    await fc.assert(fc.asyncProperty(zone, fc.array(instant, { minLength: 1, maxLength: 12 }), async (z, instants) => {
      const orders = instants.map((createdAt, i) => ({ ...toOrders([{ day: 0, total: 100 + i, refund: 0, cancelled: false, cod: false, minute: 0 }])[0]!, id: `ord_${i}`, createdAt }));
      const imported = { version: 1, content: { fileName: "f", source: "uploaded export, not live" as const, kind: "orders" as const, range: { from: MONDAY, to: MONDAY }, orders, rowCount: orders.length, sha256: "" } };
      const shop = localizeSources(sourcesFromImports(imported, null).sources, z).shopify!;
      // The shop's day, worked out apart from the product's rewriting.
      const dayIn = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: z, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
      for (const from of [addDays(MONDAY, -7), MONDAY]) {
        const got = (await shop.orders({ from, to: addDays(from, 6) })) as Order[];
        expect(got.map((o) => o.id).sort()).toEqual(orders.filter((o) => dayIn(o.createdAt) >= from && dayIn(o.createdAt) <= addDays(from, 6)).map((o) => o.id).sort());
      }
      for (const o of orders) expect(Date.parse(toZonedIso(o.createdAt, z))).toBe(Date.parse(o.createdAt));
    }), { numRuns: 100 });
  });
  it("a file's local times stay in their own day, whatever the zone", () => {
    fc.assert(fc.property(fc.constantFrom("Asia/Kolkata", "Asia/Kathmandu", "America/New_York", "UTC"), fc.integer({ min: 0, max: 27 }), fc.integer({ min: 0, max: 1439 }), paise, (z, d, m, amount) => {
      const day = addDays("2026-12-01", d);
      const file = `Name,Created at,Total,Payment Method\n#1,${day} ${hhmm(m)},${Math.floor(amount / 100)}.${String(amount % 100).padStart(2, "0")},UPI\n`;
      const read = importOrders("made-up", file, z);
      expect(read.range).toEqual({ from: day, to: day });
      expect(read.orders[0]!.total).toBe(amount);
    }), opts);
  });
  it("the week reported is a Monday's week that the export reaches, whole where it has one", () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 0, max: 60 }), (start, length) => {
      const from = addDays("2026-01-01", start), to = addDays(from, length);
      const w = weekOf(from, to);
      expect(weekdayOf(w)).toBe("MON");
      expect(w <= to && addDays(w, 6) >= from).toBe(true);
      // Never past the last day when an earlier whole week is in the file.
      if (addDays(w, 6) > to) expect(addDays(isoWeek(to).monday, -1) < from).toBe(true);
    }), opts);
  });
});
