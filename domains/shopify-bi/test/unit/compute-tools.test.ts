import { describe, expect, it } from "vitest";
import * as F from "../../src/compute/functions.ts";
import { collectMetrics, formatInr } from "../../src/compute/metric.ts";
import { COMPUTATION_NAMES } from "../../src/compute/registry.ts";
import { HOSTILE } from "../../src/fakes/seed.ts";
import { BiHost } from "../../src/host.ts";
import type { AbandonedCheckout, AdRow, Customer, Order, Product, Settlement, Shipment } from "../../src/model.ts";
import { assertNoUntrustedText, computeTools, UntrustedTextLeak } from "../../src/tools/compute.ts";
import { fakeClient, registryOf, sessionFor, twoClients } from "../helpers.ts";

// ---- a tiny hand-made dataset; every expected number below is worked by hand --
const order = (id: string, day: string, o: Partial<Order> = {}): Order => ({
  id: `ord_${id}`, createdAt: `${day}T10:00:00Z`, customerId: "cust_a", lineItems: [{ productId: "prod_1", quantity: 1, unitPrice: 10000 }],
  subtotal: 10000, discount: 0, shipping: 0, total: 10000, currency: "INR", paymentMethod: "prepaid", financialStatus: "paid", refundedAmount: 0,
  cancelled: false, pincode: "110001", note: "", tags: [], ...o,
});
const ship = (id: string, orderId: string, o: Partial<Shipment> = {}): Shipment => ({
  id: `shp_${id}`, orderId: `ord_${orderId}`, courier: "delhivery", status: "delivered", rtoReason: null, remarks: "", pincode: "110001", shippingCost: 5000, createdAt: "2026-11-02T18:00:00Z", ...o,
});
const cust = (id: string, first: string, o: Partial<Customer> = {}): Customer => ({ id: `cust_${id}`, firstOrderAt: `${first}T09:00:00Z`, name: "n", email: "e", phone: "p", optIn: { email: false, whatsapp: false }, ...o });

describe("computations, checked against hand-worked numbers", () => {
  it("weekly metrics", () => {
    const orders = [
      order("1", "2026-11-02", { subtotal: 10000, discount: 1000, shipping: 500, total: 9500, paymentMethod: "cod" }),
      order("2", "2026-11-03", { subtotal: 20000, total: 20000, refundedAmount: 5000, financialStatus: "partially_refunded", customerId: "cust_b" }),
      order("3", "2026-11-04", { cancelled: true }),
      order("4", "2026-10-28", { total: 15000, subtotal: 15000 }), // previous week
    ];
    const r = F.weeklyMetrics({ weekStart: "2026-11-02" }, { orders, customers: [cust("a", "2026-06-01"), cust("b", "2026-11-03")] }) as Record<string, any>;
    expect(r.orders.value).toBe(2); // cancelled excluded
    expect(r.grossSales.value).toBe(30000);
    expect(r.discounts.value).toBe(1000);
    expect(r.refunds.value).toBe(5000);
    expect(r.netSales.value).toBe(24500); // 9500 + (20000 - 5000)
    expect(r.averageOrderValue.value).toBe(12250);
    expect(r.codShare.display).toBe("50.00%");
    expect(r.newCustomers.value).toBe(1); // b
    expect(r.returningCustomers.value).toBe(1); // a
    expect(r.previousWeek.netSales.value).toBe(15000);
    expect(r.netSalesChange.display).toBe("63.33%"); // (24500-15000)/15000
    expect(r.netSales.recordIds).toEqual(["ord_1", "ord_2"]);
    expect(r.netSales.display).toBe("₹245.00");
  });

  it("COD and RTO", () => {
    const orders = [order("1", "2026-11-02", { paymentMethod: "cod" }), order("2", "2026-11-02", { paymentMethod: "cod", pincode: "781001" }), order("3", "2026-11-02", { paymentMethod: "cod" }), order("4", "2026-11-02")];
    const shipments = [ship("1", "1"), ship("2", "2", { status: "rto", pincode: "781001", rtoReason: HOSTILE[0] }), ship("3", "3", { status: "in_transit" }), ship("4", "4", { status: "rto", courier: "bluedart", shippingCost: 7000 })];
    const r = F.codRtoAnalysis({ from: "2026-11-01", to: "2026-11-30" }, { orders, shipments }) as Record<string, any>;
    expect(r.codShipments.value).toBe(2); // in-transit excluded
    expect(r.codRtoRate.display).toBe("50.00%");
    expect(r.prepaidRtoRate.display).toBe("100.00%");
    expect(r.rtoShippingCost.value).toBe(12000);
    expect(r.byPincode[0]).toMatchObject({ key: "781001", rto: { value: 1 }, rtoRate: { display: "100.00%" } });
    expect(JSON.stringify(r)).not.toContain(HOSTILE[0]);
  });

  it("cart recovery", () => {
    const a = (id: string, v: number, o: Partial<AbandonedCheckout> = {}): AbandonedCheckout => ({ id: `chk_${id}`, createdAt: "2026-11-02T12:00:00Z", customerId: "cust_a", value: v, productIds: [], recoveredOrderId: null, note: "", ...o });
    const r = F.cartRecoveryPotential({ from: "2026-11-01", to: "2026-11-30", assumedRecoveryPct: 20 }, {
      abandoned: [a("1", 10000), a("2", 30000, { customerId: "cust_b" }), a("3", 5000, { recoveredOrderId: "ord_9" }), a("4", 7000, { customerId: null })],
      customers: [cust("a", "2026-01-01", { optIn: { email: false, whatsapp: true } }), cust("b", "2026-01-01")],
    }) as Record<string, any>;
    expect(r.abandoned.value).toBe(4);
    expect(r.recoveryRate.display).toBe("25.00%");
    expect(r.unrecoveredValue.value).toBe(47000);
    expect(r.contactableUnrecoveredValue.value).toBe(10000); // only a opted in
    expect(r.potentialAtAssumedRate.value).toBe(2000);
    expect(r.potentialAtAssumedRate.method).toMatch(/^ASSUMPTION: 20%/);
  });

  it("customer segments", () => {
    const orders = [
      order("1", "2026-07-01", { customerId: "cust_a", total: 50000 }),
      order("2", "2026-07-10", { customerId: "cust_a", total: 50000 }),
      order("3", "2026-11-20", { customerId: "cust_b", total: 1000 }),
      order("4", "2026-11-21", { customerId: "cust_c", total: 2000 }),
    ];
    const r = F.customerSegments({ asOf: "2026-11-30", lapsedDays: 90 }, { orders }) as Record<string, any>;
    expect(r.customers.value).toBe(3);
    expect(r.repeatCustomers.recordIds).toEqual(["cust_a"]);
    expect(r.repeatRate.display).toBe("33.33%");
    expect(r.lapsedCustomers.recordIds).toEqual(["cust_a"]); // last order 2026-07-10 < 2026-09-01
    expect(r.topSpenders.recordIds).toEqual(["cust_a"]); // ceil(0.3) = 1
    expect(r.topSpendersShare.display).toBe("97.09%"); // 100000/103000
    expect(r.cohorts.map((c: any) => [c.cohort, c.retained30.display])).toEqual([["2026-07", "100.00%"], ["2026-11", "0.00%"]]);
  });

  it("inventory risk", () => {
    const products: Product[] = [
      { id: "prod_1", title: HOSTILE[0], sku: "a", price: 1, unitCost: 1, inventory: 5, createdAt: "x" },
      { id: "prod_2", title: "b", sku: "b", price: 1, unitCost: 1, inventory: 100, createdAt: "x" },
      { id: "prod_3", title: "c", sku: "c", price: 1, unitCost: 1, inventory: 0, createdAt: "x" },
      { id: "prod_4", title: "d", sku: "d", price: 1, unitCost: 1, inventory: 28, createdAt: "x" },
    ];
    const orders = [
      order("1", "2026-11-20", { lineItems: [{ productId: "prod_1", quantity: 14, unitPrice: 1 }] }),
      order("2", "2026-11-21", { lineItems: [{ productId: "prod_3", quantity: 1, unitPrice: 1 }, { productId: "prod_4", quantity: 28, unitPrice: 1 }] }),
    ];
    const r = F.inventoryRisk({ asOf: "2026-11-28", lookbackDays: 28, leadTimeDays: 14 }, { orders, products }) as Record<string, any>;
    const by = Object.fromEntries(r.products.map((p: any) => [p.productId, p]));
    expect(by.prod_1.status).toBe("stock_out_risk"); // 5 / (14/28) = 10 days < 14
    expect(by.prod_1.daysOfCover.display).toBe("10.0 days");
    expect(by.prod_2.status).toBe("slow_moving"); // stock, no sales
    expect(by.prod_3.status).toBe("stocked_out");
    expect(by.prod_4).toBeUndefined(); // 28 days of cover: ok
    expect(r.stockOutRisk.recordIds).toEqual(["prod_1", "prod_3"]);
    expect(JSON.stringify(r)).not.toContain(HOSTILE[0]);
  });

  it("ad efficiency and profit leaks", () => {
    const orders = [order("1", "2026-11-02", { total: 30000, subtotal: 30000, shipping: 0, discount: 0 }), order("2", "2026-11-02", { total: 10000, refundedAmount: 10000, financialStatus: "refunded" })];
    const ad = (id: string, cmp: string, spend: number, attributed: string[]): AdRow => ({ id: `ad_${id}`, date: "2026-11-02", campaignId: `cmp_${cmp}`, campaignName: HOSTILE[4], spend, impressions: 1, clicks: 1, attributedOrderIds: attributed });
    const metaAds = [ad("1", "x", 10000, ["ord_1"]), ad("2", "x", 5000, []), ad("3", "y", 4000, [])];
    const r = F.adEfficiency({ from: "2026-11-01", to: "2026-11-30" }, { orders, metaAds, googleAds: { unavailable: "not connected" } }) as Record<string, any>;
    const x = r.meta.campaigns[0];
    expect(x.spend.value).toBe(15000);
    expect(x.roas.display).toBe("2.00x"); // 30000/15000
    expect(x.costPerOrder.value).toBe(15000);
    expect(r.meta.wastedSpend.value).toBe(4000); // campaign y
    expect(r.google).toEqual({ unavailable: "google ads: not connected" });
    const settlements: Settlement[] = [{ id: "stl_1", date: "2026-11-02", gateway: "razorpay", orderIds: [], gross: 0, fees: 300, net: -300 }];
    const leaks = F.profitLeaks({ from: "2026-11-01", to: "2026-11-30" }, { orders, shipments: [ship("1", "1", { shippingCost: 6000 }), ship("2", "2", { status: "rto", shippingCost: 4000 })], metaAds, googleAds: { unavailable: "n/c" }, settlements, products: [] }) as Record<string, any>;
    expect(leaks.components.refunds.value).toBe(10000);
    expect(leaks.components.shippingSubsidy.value).toBe(10000); // 10000 cost - 0 charged
    expect(leaks.components.rtoShipping.value).toBe(4000);
    expect(leaks.components.adWaste.value).toBe(4000);
    expect(leaks.components.paymentFees.value).toBe(300);
    expect(leaks.components.unsettledPrepaid.value).toBe(30000); // ord_1 paid prepaid, in no settlement
    expect(leaks.total.value).toBe(10000 + 0 + 10000 + 4000 + 4000 + 300 + 30000);
    expect(JSON.stringify(leaks)).not.toContain(HOSTILE[4]);
  });

  it("anomalies: stated thresholds, tripped exactly at the threshold, not below it", () => {
    const orders: Order[] = [];
    // baseline: 28 days x 10000 = 70000 per week; last 7 days: 3 x 10000 = 30000 -> drop 57.14%
    for (let i = 0; i < 28; i++) orders.push(order(`b${i}`, new Date(Date.parse("2026-11-01T00:00:00Z") + i * 864e5).toISOString().slice(0, 10)));
    for (let i = 0; i < 3; i++) orders.push(order(`c${i}`, "2026-12-03"));
    const run = (salesDropPct: number) => F.anomalies({ asOf: "2026-12-05", thresholds: { salesDropPct } }, { orders, shipments: [] }) as Record<string, any>;
    const r = run(30);
    expect(r.salesDrop.change.display).toBe("57.14%");
    expect(r.salesDrop.tripped).toBe(true);
    expect(run(57.14).salesDrop.tripped).toBe(true); // at the threshold
    expect(run(57.15).salesDrop.tripped).toBe(false); // just above
    expect(r.salesDrop.rule).toBe("trips when the drop is at least 30%");
    expect(r.rtoSpike.tripped).toBe(false); // no shipments: rates unavailable, not tripped
  });

  it("forecast is labelled an estimate", () => {
    const orders = Array.from({ length: 28 }, (_, i) => order(`f${i}`, new Date(Date.parse("2026-11-01T00:00:00Z") + i * 864e5).toISOString().slice(0, 10)));
    const r = F.forecast({ asOf: "2026-11-28", horizonDays: 14 }, { orders }) as Record<string, any>;
    expect(r.estimate).toBe(true);
    expect(r.label).toMatch(/^ESTIMATE/);
    expect(r.expectedNetSales.value).toBe(140000); // 10000/day x 14
  });

  it("formats rupees with Indian grouping", () => {
    expect(formatInr(12345678)).toBe("₹1,23,456.78");
    expect(formatInr(-500)).toBe("-₹5.00");
  });
});

describe("compute tools", () => {
  const ARGS: Record<string, unknown> = {
    compute_weekly_metrics: { weekStart: "2026-11-16" },
    compute_cod_rto_analysis: { from: "2026-11-01", to: "2026-11-30" },
    compute_cart_recovery_potential: { from: "2026-11-01", to: "2026-11-30" },
    compute_customer_segments: { asOf: "2026-12-20" },
    compute_inventory_risk: { asOf: "2026-12-20" },
    compute_ad_efficiency: { from: "2026-11-01", to: "2026-11-30" },
    compute_profit_leaks: { from: "2026-11-01", to: "2026-11-30" },
    compute_anomalies: { asOf: "2026-12-20" },
    compute_forecast: { asOf: "2026-12-20" },
  };

  it.each(COMPUTATION_NAMES)("%s: trusted, no taint, no outside text, every number with method and real record ids", async (name) => {
    const { host, acme } = twoClients();
    const s = sessionFor(registryOf(computeTools(host)), "acme", [name], ["bi:compute"]);
    const out = (await s.invoke(name, ARGS[name])) as { status: string; trust: string; data: { result: unknown } };
    expect(out).toMatchObject({ status: "ok", trust: "trusted" });
    expect(s.tainted).toBe(false);
    const text = JSON.stringify(out.data);
    for (const h of HOSTILE) expect(text).not.toContain(h);
    const metrics = collectMetrics(out.data.result);
    expect(metrics.length).toBeGreaterThan(0);
    const known = new Set([
      ...acme.data.orders, ...acme.data.products, ...acme.data.customers, ...acme.data.abandoned, ...acme.data.shipments,
      ...acme.data.metaAds, ...acme.data.googleAds, ...acme.data.settlements,
    ].map((x) => x.id));
    for (const { metric } of metrics) {
      expect(metric.method.length).toBeGreaterThan(0);
      expect(typeof metric.display).toBe("string");
      for (const id of metric.recordIds) expect(known.has(id)).toBe(true);
      if (metric.value !== null && metric.value !== 0) expect(metric.recordIds.length).toBeGreaterThan(0);
    }
  });

  it.each(COMPUTATION_NAMES)("%s: says data unavailable when its sources are not connected", async (name) => {
    const host = new BiHost().register("solo", {});
    const s = sessionFor(registryOf(computeTools(host)), "solo", [name], ["bi:compute"]);
    const out = (await s.invoke(name, ARGS[name])) as { data: { result: unknown } };
    expect(JSON.stringify(out.data.result)).toMatch(/not connected/);
    for (const { metric } of collectMetrics(out.data.result)) expect(metric.value === null || metric.value === 0).toBe(true);
  });

  it("the guard withholds any result that carries outside text", async () => {
    const acme = fakeClient("acme", 1);
    const untrusted = new Set([HOSTILE[0]]);
    expect(() => assertNoUntrustedText("t", { a: `x ${HOSTILE[0]} y` }, untrusted)).toThrow(UntrustedTextLeak);
    expect(() => assertNoUntrustedText("t", { a: 1, b: "ord_acme-1" }, untrusted)).not.toThrow();
    expect(acme.data.products.some((p) => p.title.includes(HOSTILE[0]))).toBe(true); // the seed does carry hostile text
  });

  it("thresholds from the input reach the anomaly rules; a sales shock trips the drop rule", async () => {
    const shocked = fakeClient("acme", 1, { shock: { from: "2026-12-14", factor: 0.2 } });
    const host = new BiHost().register("acme", shocked.sources());
    const s = sessionFor(registryOf(computeTools(host)), "acme", ["compute_anomalies"], ["bi:compute"]);
    const r = ((await s.invoke("compute_anomalies", { asOf: "2026-12-20" })) as { data: { result: any } }).data.result;
    expect(r.salesDrop.tripped).toBe(true);
    const high = ((await s.invoke("compute_anomalies", { asOf: "2026-12-20", thresholds: { salesDropPct: 99 } })) as { data: { result: any } }).data.result;
    expect(high.salesDrop.tripped).toBe(false);
    expect(high.salesDrop.rule).toBe("trips when the drop is at least 99%");
  });
});
