import { describe, expect, it } from "vitest";
import { weeklyMetrics } from "../../src/compute/functions.ts";
import { runComputation } from "../../src/compute/registry.ts";
import { ImportError, importOrders, NeedsConfirmation } from "../../src/console/csv-import.ts";
import { parseAmount, parseDate, parsePayment, suggestField } from "../../src/console/csv-values.ts";
import type { Order, OrderDataField } from "../../src/model.ts";
import { sectionAvailability } from "../../src/report/sections.ts";

/** The forgiving orders importer (ADR-0025, "Forgiving CSV import"). */
const TZ = "Asia/Kolkata";

describe("values", () => {
  it("amounts: rupee signs, Rs/INR and Indian or Western grouping; nothing else", () => {
    expect([parseAmount("₹1,50,000.50"), parseAmount("Rs. 1,500"), parseAmount("rs 99"), parseAmount("INR 1,234,567.8"), parseAmount("1500.5"), parseAmount(" 7 ")]).toEqual([15000050, 150000, 9900, 123456780, 150050, 700]);
    for (const bad of ["1.500,50", "1500,50", "1,5000", "15,00,0", "-10", "12.345", "abc", "", "₹", "1e3"]) expect([bad, parseAmount(bad)]).toEqual([bad, null]);
  });

  it("payment values: COD and prepaid names are read; anything else is left for the operator", () => {
    for (const v of ["COD", "cod", "Cash on Delivery", "Cash on Delivery (COD)", "cash_on_delivery"]) expect([v, parsePayment(v)]).toEqual([v, "cod"]);
    for (const v of ["Prepaid", "UPI", "Paid", "Razorpay", "Credit card", "Net Banking"]) expect([v, parsePayment(v)]).toEqual([v, "prepaid"]);
    for (const v of ["Cash", "Partial COD", "Pending", "Store credit", ""]) expect([v, parsePayment(v)]).toEqual([v, null]);
  });

  it("dates: Shopify, ISO and Indian formats, local to the client; a day/month that reads two ways is a question", () => {
    expect(parseDate("2026-11-16 10:15:00 +0530", TZ)).toEqual({ iso: "2026-11-16T04:45:00.000Z" });
    expect(parseDate("16/11/2026", TZ)).toEqual({ iso: "2026-11-15T18:30:00.000Z", order: "dmy" });
    expect(parseDate("16-11-2026 3:30 PM", TZ)).toEqual({ iso: "2026-11-16T10:00:00.000Z", order: "dmy" });
    expect(parseDate("16.11.2026 10:15", TZ)).toEqual({ iso: "2026-11-16T04:45:00.000Z", order: "dmy" });
    expect(parseDate("16 Nov 2026", TZ)).toEqual({ iso: "2026-11-15T18:30:00.000Z" });
    expect(parseDate("16-Sept-2026", TZ)).toEqual({ iso: "2026-09-15T18:30:00.000Z" });
    expect(parseDate("2026-11-16", TZ)).toEqual({ iso: "2026-11-15T18:30:00.000Z" });
    expect(parseDate("05/06/2026", TZ)).toEqual({ ambiguous: true });
    expect(parseDate("05/06/2026", TZ, "dmy")).toEqual({ iso: "2026-06-04T18:30:00.000Z" });
    expect(parseDate("05/06/2026", TZ, "mdy")).toEqual({ iso: "2026-05-05T18:30:00.000Z" });
    expect(parseDate("06/06/2026", TZ)).toEqual({ iso: "2026-06-05T18:30:00.000Z" }); // the same date either way
    expect(parseDate("16/11/2026", TZ, "mdy")).toEqual({ error: "is not a month/day/year date" });
    for (const bad of ["31/02/2026", "yesterday", "16/11/26", "2026-13-01", "16/11/2026 25:00"]) expect([bad, "error" in parseDate(bad, TZ)]).toEqual([bad, true]);
  });

  it("header names: Shopify names and common variants are suggestions; unknown names are not", () => {
    expect(suggestField("Name")).toEqual({ field: "orderId", why: "shopify" });
    expect(suggestField("Order No")).toEqual({ field: "orderId", why: "variant" });
    expect(suggestField(" order id ")).toEqual({ field: "orderId", why: "variant" });
    expect(suggestField("Date")).toEqual({ field: "createdAt", why: "variant" });
    expect(suggestField("Amount")).toEqual({ field: "total", why: "variant" });
    expect(suggestField("Payment")).toEqual({ field: "paymentMethod", why: "variant" });
    expect(suggestField("Zip")).toEqual({ field: "pincode", why: "variant" });
    expect(suggestField("Pincode")).toEqual({ field: "pincode", why: "variant" });
    expect(suggestField("Gift Message")).toBeNull();
  });
});

describe("importing with a mapping", () => {
  const map4 = { fields: ["orderId", "createdAt", "total", "paymentMethod", "ignore"] as Array<"orderId" | "createdAt" | "total" | "paymentMethod" | "ignore"> };
  const csv = (rows: string[]) => ["Order No,Date,Amount,Payment,Gift Message", ...rows].join("\n");

  it("needs only order id, date, total and payment; other data is recorded as absent, never filled in", () => {
    const r = importOrders("fa", csv([`A-1,16/11/2026 10:15,"₹1,250.00",Cash on Delivery,hi`, "A-2,17/11/2026,499,UPI,"]), TZ, map4);
    expect(r.columns).toEqual(["orderId", "createdAt", "total", "paymentMethod"]);
    expect(r.ignoredColumns).toEqual(["Gift Message"]);
    expect(r.orders.map((o) => [o.id, o.total, o.paymentMethod, o.pincode, o.lineItems.length])).toEqual([["ord_fa-A-1", 125000, "cod", null, 0], ["ord_fa-A-2", 49900, "prepaid", null, 0]]);
  });

  it("dates that read two ways and unknown payment values are questions; nothing is assumed", () => {
    const ask = (text: string, m: Parameters<typeof importOrders>[3]) => {
      try {
        importOrders("fa", text, TZ, m);
        return null;
      } catch (e) {
        if (e instanceof NeedsConfirmation) return { dates: e.ambiguousDates, payments: e.unknownPayments };
        throw e;
      }
    };
    expect(ask(csv(["A-1,05/06/2026,100,Cash,", "A-2,07/06/2026,100,UPI,"]), map4)).toEqual({ dates: ["05/06/2026", "07/06/2026"], payments: ["Cash"] });
    expect(ask(csv(["A-1,05/06/2026,100,Cash,"]), { ...map4, dateOrder: "dmy", payment: { cash: "cod" } })).toBeNull();
    const done = importOrders("fa", csv(["A-1,05/06/2026,100,Cash,"]), TZ, { ...map4, dateOrder: "dmy", payment: { cash: "cod" } });
    expect(done.orders[0]).toMatchObject({ createdAt: "2026-06-04T18:30:00.000Z", paymentMethod: "cod" });
    expect(done.mapping).toMatchObject({ dateOrder: "dmy", payment: { cash: "cod" } });
  });

  it("a file that mixes day/month and month/day dates is refused; a required column mapped twice is refused", () => {
    expect(() => importOrders("fa", csv(["A-1,16/11/2026,100,UPI,", "A-2,11/17/2026,100,UPI,"]), TZ, map4)).toThrow(/mixes day\/month\/year and month\/day\/year/);
    expect(() => importOrders("fa", csv(["A-1,16/11/2026,100,UPI,"]), TZ, { fields: ["orderId", "createdAt", "total", "paymentMethod", "total"] })).toThrow(/more than one column is mapped to Total/);
    expect(() => importOrders("fa", csv(["A-1,16/11/2026,100,UPI,"]), TZ, { fields: ["orderId", "createdAt", "ignore", "paymentMethod", "ignore"] })).toThrow(ImportError);
  });
});

describe("computations never read data the export does not have", () => {
  const o = (id: string, day: string, total: number, method: "cod" | "prepaid"): Order => ({
    id, createdAt: `${day}T06:00:00.000Z`, customerId: null, lineItems: [], subtotal: 0, discount: 0, shipping: 0, total, currency: "INR", paymentMethod: method,
    financialStatus: "paid", refundedAmount: 0, cancelled: false, pincode: null, note: "", tags: [],
  });
  const orders = [o("ord_x-1", "2026-11-16", 125000, "cod"), o("ord_x-2", "2026-11-17", 49900, "prepaid")];
  const absent = new Set<OrderDataField>(["subtotal", "discount", "shipping", "refundedAmount", "financialStatus", "pincode", "lineItems", "customerId"]);

  it("weekly metrics: gross sales and AOV from order totals (and say so); discounts, refunds and net sales say what they need", () => {
    const m = weeklyMetrics({ weekStart: "2026-11-16" }, { orders, customers: { unavailable: "not in an export" } }, absent) as unknown as Record<string, { value: number | null; display: string; method: string; unavailable?: string }>;
    expect([m.orders!.display, m.grossSales!.display, m.averageOrderValue!.display, m.codShare!.display]).toEqual(["2", "₹1,749.00", "₹874.50", "50.00%"]);
    expect(m.grossSales!.method).toMatch(/the data has no Subtotal column/);
    expect(m.averageOrderValue!.method).toMatch(/the data has no refunds/);
    expect(m.discounts).toMatchObject({ value: null, unavailable: "data unavailable: needs Discount Amount" });
    expect(m.refunds).toMatchObject({ value: null, unavailable: "data unavailable: needs Refunded Amount (or a returns export)" });
    expect(m.netSales).toMatchObject({ value: null, unavailable: "data unavailable: needs Refunded Amount (or a returns export)" });
    // The placeholders (all 0) are never shown as values.
    expect(JSON.stringify(m)).not.toMatch(/"display":"₹0\.00"/);
  });

  it("a computation that needs missing data answers 'data unavailable: needs <column>'", async () => {
    const shopify = { orders: async () => orders, products: async () => [], customers: async () => [], abandonedCheckouts: async () => [], absentOrderFields: () => [...absent] };
    expect(await runComputation("compute_profit_leaks", { from: "2026-11-16", to: "2026-11-22" }, { shopify })).toEqual({ unavailable: "data unavailable: needs Refunded Amount (or a returns export), Discount Amount, Shipping, Financial Status" });
    expect(await runComputation("compute_inventory_risk", { asOf: "2026-11-22" }, { shopify })).toEqual({ unavailable: "data unavailable: needs Line item SKU, quantity and price" });
  });

  it("the report sections list agrees: what is available, and what each missing section needs", () => {
    const st = sectionAvailability([...absent], { courier: false });
    expect(st.map((x) => [x.section, x.available, x.note])).toEqual([
      ["Orders", true, ""],
      ["Gross sales", true, "from order totals (the data has no Subtotal column)"],
      ["Discounts", false, "data unavailable: needs Discount Amount"],
      ["Refunds", false, "data unavailable: needs Refunded Amount (or a returns export)"],
      ["Net sales", false, "data unavailable: needs Refunded Amount (or a returns export)"],
      ["Average order value", true, "from order totals (the data has no refunds)"],
      ["COD share of orders", true, ""],
      ["Change in net sales from the previous week", false, "data unavailable: needs Refunded Amount (or a returns export)"],
      ["COD RTO rate", false, "data unavailable: needs courier shipments (not in an orders export)"],
    ]);
    expect(sectionAvailability([], { courier: true }).every((x) => x.available && x.note === "")).toBe(true);
  });
});
