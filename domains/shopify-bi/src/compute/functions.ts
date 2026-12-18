import type { AbandonedCheckout, AdRow, Customer, Order, OrderDataField, Product, Settlement, Shipment } from "../model.ts";
import { addDays, dayOf, needsText } from "../model.ts";
import { count, days, money, percent, rate, ratio, unavailableMetric, type Metric } from "./metric.ts";

/**
 * Pure computations (batch 2). Input: records already fetched; output:
 * metrics with values, canonical display strings, methods and record ids.
 * No free text from the records is ever copied into an output: only ids,
 * numbers, pincodes, courier slugs and dates (checked again at run time by
 * the untrusted-text guard). A missing source gives "data unavailable".
 */

export type U<T> = T[] | { unavailable: string };
const isU = <T>(x: U<T>): x is { unavailable: string } => !Array.isArray(x);
const live = (orders: Order[]) => orders.filter((o) => !o.cancelled);
const net = (o: Order) => o.total - o.refundedAmount;
const ids = <T extends { id: string }>(xs: T[]) => xs.map((x) => x.id);
const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((s, x) => s + f(x), 0);
const inDays = (iso: string, from: string, to: string) => dayOf(iso) >= from && dayOf(iso) <= to;
const FINAL = new Set(["delivered", "rto", "lost"]);

// ---- weekly metrics ---------------------------------------------------------
/**
 * What each weekly metric needs beyond order id, date, total and payment method
 * (forgiving import). Gross sales without a Subtotal column is the sum of order
 * totals, and average order value without refund data is order totals divided
 * by orders; both say so in their method. The others become "data unavailable:
 * needs <column>".
 */
export const WEEKLY_NEEDS = {
  discounts: ["discount"],
  refunds: ["refundedAmount"],
  netSales: ["refundedAmount"],
  netSalesChange: ["refundedAmount"],
  previousWeekNetSales: ["refundedAmount"],
} as const satisfies Record<string, readonly OrderDataField[]>;

export function weeklyMetrics(p: { weekStart: string }, d: { orders: U<Order>; customers: U<Customer> }, absent: ReadonlySet<OrderDataField> = new Set()) {
  const cur = { from: p.weekStart, to: addDays(p.weekStart, 6) };
  const prev = { from: addDays(p.weekStart, -7), to: addDays(p.weekStart, -1) };
  if (isU(d.orders)) return { week: cur, unavailable: `orders: ${d.orders.unavailable}` };
  const w = live(d.orders).filter((o) => inDays(o.createdAt, cur.from, cur.to));
  const pw = live(d.orders).filter((o) => inDays(o.createdAt, prev.from, prev.to));
  const netSales = sum(w, net);
  const prevNet = sum(pw, net);
  const cod = w.filter((o) => o.paymentMethod === "cod");
  let newCustomers: Metric;
  let returningCustomers: Metric;
  if (isU(d.customers)) {
    newCustomers = unavailableMetric("count", [], "customers whose first order falls in the week", `customers: ${d.customers.unavailable}`);
    returningCustomers = unavailableMetric("count", [], "customers with an order in the week whose first order was earlier", `customers: ${d.customers.unavailable}`);
  } else {
    const byId = new Map(d.customers.map((c) => [c.id, c]));
    const buyers = [...new Set(w.map((o) => o.customerId).filter((x): x is string => x !== null))];
    const isNew = (id: string) => {
      const c = byId.get(id);
      return c ? inDays(c.firstOrderAt, cur.from, cur.to) : false;
    };
    newCustomers = count(buyers.filter(isNew).length, buyers.filter(isNew), "distinct customers with an order in the week whose first order falls in the week");
    returningCustomers = count(buyers.filter((b) => !isNew(b)).length, buyers.filter((b) => !isNew(b)), "distinct customers with an order in the week whose first order was earlier");
  }
  const lacks = (fields: readonly OrderDataField[]) => fields.filter((f) => absent.has(f));
  const needing = <M extends Metric>(fields: readonly OrderDataField[], unit: Metric["unit"], method: string, make: () => M): M | Metric => {
    const m = lacks(fields);
    return m.length ? unavailableMetric(unit, [], method, needsText(m)) : make();
  };
  const refundsKnown = !absent.has("refundedAmount");
  const totals = sum(w, (o) => o.total);
  return {
    week: cur,
    orders: count(w.length, ids(w), "orders created in the week, excluding cancelled"),
    grossSales: absent.has("subtotal")
      ? money(totals, ids(w), "sum of order totals: the data has no Subtotal column, so discounts and shipping are not separated")
      : money(sum(w, (o) => o.subtotal), ids(w), "sum of order subtotals (before discounts, shipping and refunds)"),
    discounts: needing(WEEKLY_NEEDS.discounts, "inr_minor", "sum of order discounts", () => money(sum(w, (o) => o.discount), ids(w.filter((o) => o.discount > 0)), "sum of order discounts")),
    refunds: needing(WEEKLY_NEEDS.refunds, "inr_minor", "sum of refunded amounts on the week's orders", () => money(sum(w, (o) => o.refundedAmount), ids(w.filter((o) => o.refundedAmount > 0)), "sum of refunded amounts on the week's orders")),
    netSales: needing(WEEKLY_NEEDS.netSales, "inr_minor", "sum of order totals minus refunded amounts", () => money(netSales, ids(w), "sum of order totals minus refunded amounts")),
    averageOrderValue: !w.length
      ? unavailableMetric("inr_minor", [], "net sales divided by orders", "no orders in the week")
      : refundsKnown
        ? money(Math.round(netSales / w.length), ids(w), "net sales divided by orders, rounded to the paisa")
        : money(Math.round(totals / w.length), ids(w), "order totals divided by orders, rounded to the paisa: the data has no refunds"),
    codShare: percent(cod.length, w.length, ids(w), "COD orders as a share of orders"),
    newCustomers,
    returningCustomers,
    previousWeek: {
      orders: count(pw.length, ids(pw), "orders created in the previous week, excluding cancelled"),
      netSales: needing(WEEKLY_NEEDS.previousWeekNetSales, "inr_minor", "previous week's net sales", () => money(prevNet, ids(pw), "previous week's net sales")),
    },
    netSalesChange: needing(WEEKLY_NEEDS.netSalesChange, "percent", "(net sales - previous week's net sales) / previous week's net sales", () => percent(netSales - prevNet, prevNet, [...ids(w), ...ids(pw)], "(net sales - previous week's net sales) / previous week's net sales")),
    ordersChange: percent(w.length - pw.length, pw.length, [...ids(w), ...ids(pw)], "(orders - previous week's orders) / previous week's orders"),
  };
}

// ---- COD and RTO ------------------------------------------------------------
type Group = { key: string; shipments: Metric; rto: Metric; rtoRate: Metric };
function groupRto(rows: Array<{ key: string; s: Shipment }>, label: string): Group[] {
  const by = new Map<string, Shipment[]>();
  for (const r of rows) by.set(r.key, [...(by.get(r.key) ?? []), r.s]);
  return [...by.entries()]
    .map(([key, ss]) => {
      const rto = ss.filter((s) => s.status === "rto");
      return {
        key,
        shipments: count(ss.length, ids(ss), `finished COD shipments for this ${label}`),
        rto: count(rto.length, ids(rto), `COD shipments returned to origin for this ${label}`),
        rtoRate: percent(rto.length, ss.length, ids(ss), `RTO shipments / finished COD shipments for this ${label}`),
      };
    })
    .sort((a, b) => (b.rto.value ?? 0) - (a.rto.value ?? 0) || a.key.localeCompare(b.key));
}

export function codRtoAnalysis(p: { from: string; to: string; top?: number }, d: { orders: U<Order>; shipments: U<Shipment> }) {
  if (isU(d.shipments)) return { range: p, unavailable: `shipments: ${d.shipments.unavailable}` };
  if (isU(d.orders)) return { range: p, unavailable: `orders: ${d.orders.unavailable}` };
  const orders = new Map(d.orders.map((o) => [o.id, o]));
  const finished = d.shipments.filter((s) => FINAL.has(s.status) && orders.has(s.orderId));
  const cod = finished.filter((s) => orders.get(s.orderId)!.paymentMethod === "cod");
  const prepaid = finished.filter((s) => orders.get(s.orderId)!.paymentMethod === "prepaid");
  const codRto = cod.filter((s) => s.status === "rto");
  const allRto = finished.filter((s) => s.status === "rto");
  const top = p.top ?? 10;
  const byProduct: Array<{ key: string; s: Shipment }> = [];
  for (const s of cod) for (const pid of new Set(orders.get(s.orderId)!.lineItems.map((l) => l.productId))) byProduct.push({ key: pid, s });
  return {
    range: { from: p.from, to: p.to },
    codShipments: count(cod.length, ids(cod), "finished (delivered, RTO or lost) shipments of COD orders created in the range"),
    codRtoRate: percent(codRto.length, cod.length, ids(cod), "RTO / finished shipments, COD orders; in-transit shipments excluded"),
    prepaidRtoRate: percent(prepaid.filter((s) => s.status === "rto").length, prepaid.length, ids(prepaid), "RTO / finished shipments, prepaid orders; in-transit excluded"),
    rtoShippingCost: money(sum(allRto, (s) => s.shippingCost), ids(allRto), "forward shipping cost of RTO shipments (return leg cost not available from the courier data)"),
    byPincode: groupRto(cod.map((s) => ({ key: s.pincode, s })), "pincode").slice(0, top),
    byCourier: groupRto(cod.map((s) => ({ key: s.courier, s })), "courier"),
    byProduct: groupRto(byProduct, "product").slice(0, top),
  };
}

// ---- cart recovery ------------------------------------------------------------
export function cartRecoveryPotential(p: { from: string; to: string; assumedRecoveryPct?: number }, d: { abandoned: U<AbandonedCheckout>; customers: U<Customer> }) {
  if (isU(d.abandoned)) return { range: p, unavailable: `abandoned checkouts: ${d.abandoned.unavailable}` };
  const a = d.abandoned;
  const rec = a.filter((x) => x.recoveredOrderId !== null);
  const open = a.filter((x) => x.recoveredOrderId === null);
  const assumed = p.assumedRecoveryPct ?? 10;
  let contactable: Metric;
  let potential: Metric;
  if (isU(d.customers)) {
    contactable = unavailableMetric("inr_minor", [], "value of unrecovered checkouts whose customer opted in to WhatsApp or email", `customers: ${d.customers.unavailable}`);
    potential = unavailableMetric("inr_minor", [], "assumed recovery rate x contactable value", `customers: ${d.customers.unavailable}`);
  } else {
    const opted = new Map(d.customers.map((c) => [c.id, c.optIn.whatsapp || c.optIn.email]));
    const ok = open.filter((x) => x.customerId !== null && opted.get(x.customerId) === true);
    const v = sum(ok, (x) => x.value);
    contactable = money(v, ids(ok), "value of unrecovered checkouts whose customer opted in to WhatsApp or email");
    potential = money(Math.round((v * assumed) / 100), ids(ok), `ASSUMPTION: ${assumed}% of the contactable unrecovered value; not a measured rate`);
  }
  return {
    range: { from: p.from, to: p.to },
    abandoned: count(a.length, ids(a), "checkouts started and not completed in the range"),
    abandonedValue: money(sum(a, (x) => x.value), ids(a), "sum of abandoned checkout values"),
    recovered: count(rec.length, ids(rec), "abandoned checkouts later converted to an order"),
    recoveryRate: percent(rec.length, a.length, ids(a), "recovered / abandoned"),
    unrecoveredValue: money(sum(open, (x) => x.value), ids(open), "sum of values of checkouts not recovered"),
    contactableUnrecoveredValue: contactable,
    potentialAtAssumedRate: potential,
    assumedRecoveryPct: assumed,
  };
}

// ---- customer segments ------------------------------------------------------
export function customerSegments(p: { asOf: string; lookbackDays?: number; lapsedDays?: number }, d: { orders: U<Order> }) {
  const lookback = p.lookbackDays ?? 365;
  const lapsedDays = p.lapsedDays ?? 90;
  const from = addDays(p.asOf, -lookback + 1);
  if (isU(d.orders)) return { asOf: p.asOf, unavailable: `orders: ${d.orders.unavailable}` };
  const os = live(d.orders).filter((o) => o.customerId !== null && inDays(o.createdAt, from, p.asOf));
  const by = new Map<string, Order[]>();
  for (const o of os) by.set(o.customerId!, [...(by.get(o.customerId!) ?? []), o]);
  const customers = [...by.entries()].map(([id, list]) => {
    const sorted = [...list].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return { id, orders: sorted, spend: sum(sorted, net), first: dayOf(sorted[0]!.createdAt), last: dayOf(sorted.at(-1)!.createdAt) };
  });
  const repeat = customers.filter((c) => c.orders.length >= 2);
  const lapsedCut = addDays(p.asOf, -lapsedDays);
  const lapsed = customers.filter((c) => c.last < lapsedCut);
  const ranked = [...customers].sort((a, b) => b.spend - a.spend || a.id.localeCompare(b.id));
  const topN = Math.ceil(ranked.length * 0.1);
  const top = ranked.slice(0, topN);
  const totalSpend = sum(customers, (c) => c.spend);
  const cohorts = new Map<string, typeof customers>();
  for (const c of customers) cohorts.set(c.first.slice(0, 7), [...(cohorts.get(c.first.slice(0, 7)) ?? []), c]);
  const orderIds = (cs: typeof customers) => cs.flatMap((c) => ids(c.orders));
  return {
    asOf: p.asOf,
    window: { from, to: p.asOf },
    customers: count(customers.length, customers.map((c) => c.id), "distinct customers with an order in the window"),
    repeatCustomers: count(repeat.length, repeat.map((c) => c.id), "customers with two or more orders in the window"),
    repeatRate: percent(repeat.length, customers.length, customers.map((c) => c.id), "repeat customers / customers"),
    lapsedCustomers: count(lapsed.length, lapsed.map((c) => c.id), `customers whose last order in the window is more than ${lapsedDays} days before ${p.asOf}`),
    topSpenders: count(top.length, top.map((c) => c.id), "top 10% of customers by net spend (rounded up)"),
    topSpendersShare: percent(sum(top, (c) => c.spend), totalSpend, orderIds(top), "top spenders' net spend / all customers' net spend"),
    cohorts: [...cohorts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, cs]) => {
        const kept = cs.filter((c) => c.orders.some((o) => dayOf(o.createdAt) > c.first && dayOf(o.createdAt) <= addDays(c.first, 30)));
        return {
          cohort: month,
          customers: count(cs.length, cs.map((c) => c.id), "customers whose first order in the window falls in this month"),
          retained30: percent(kept.length, cs.length, orderIds(cs), "share of the cohort with another order within 30 days of their first"),
        };
      }),
  };
}

// ---- inventory risk -----------------------------------------------------------
export function inventoryRisk(p: { asOf: string; lookbackDays?: number; leadTimeDays?: number; slowCoverDays?: number }, d: { orders: U<Order>; products: U<Product> }) {
  const lookback = p.lookbackDays ?? 28;
  const lead = p.leadTimeDays ?? 14;
  const slow = p.slowCoverDays ?? 180;
  const from = addDays(p.asOf, -lookback + 1);
  if (isU(d.products)) return { asOf: p.asOf, unavailable: `products: ${d.products.unavailable}` };
  if (isU(d.orders)) return { asOf: p.asOf, unavailable: `orders: ${d.orders.unavailable}` };
  const os = live(d.orders).filter((o) => inDays(o.createdAt, from, p.asOf));
  const rows = d.products.map((pr) => {
    const with_ = os.filter((o) => o.lineItems.some((l) => l.productId === pr.id));
    const units = sum(with_, (o) => sum(o.lineItems.filter((l) => l.productId === pr.id), (l) => l.quantity));
    const perDay = units / lookback;
    const cover = perDay > 0 ? pr.inventory / perDay : null;
    const status = pr.inventory <= 0 && units > 0 ? "stocked_out" : cover !== null && cover < lead ? "stock_out_risk" : units === 0 && pr.inventory > 0 ? "slow_moving" : cover !== null && cover > slow ? "slow_moving" : "ok";
    const rec = [pr.id, ...ids(with_)];
    return {
      productId: pr.id,
      status,
      inventory: count(pr.inventory, [pr.id], "units in stock now"),
      unitsSold: count(units, rec, `units sold in the ${lookback} days to ${p.asOf}`),
      velocity: rate(perDay, rec, `units sold / ${lookback} days`),
      daysOfCover: days(cover, rec, "inventory / daily velocity"),
    };
  });
  const risk = rows.filter((r) => r.status === "stocked_out" || r.status === "stock_out_risk");
  const slowRows = rows.filter((r) => r.status === "slow_moving");
  return {
    asOf: p.asOf,
    rules: { lookbackDays: lookback, leadTimeDays: lead, slowCoverDays: slow },
    stockOutRisk: count(risk.length, risk.map((r) => r.productId), `products out of stock with recent sales, or with less than ${lead} days of cover`),
    slowMoving: count(slowRows.length, slowRows.map((r) => r.productId), `products with stock and no sales in ${lookback} days, or more than ${slow} days of cover`),
    products: rows.filter((r) => r.status !== "ok"),
  };
}

// ---- ad efficiency ------------------------------------------------------------
export function adEfficiency(p: { from: string; to: string }, d: { orders: U<Order>; metaAds: U<AdRow>; googleAds: U<AdRow> }) {
  if (isU(d.orders)) return { range: p, unavailable: `orders: ${d.orders.unavailable}` };
  const orders = new Map(live(d.orders).map((o) => [o.id, o]));
  const platform = (rows: U<AdRow>, label: string) => {
    if (isU(rows)) return { unavailable: `${label}: ${rows.unavailable}` };
    const campaigns = new Map<string, AdRow[]>();
    for (const r of rows) campaigns.set(r.campaignId, [...(campaigns.get(r.campaignId) ?? []), r]);
    const list = [...campaigns.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([campaignId, rs]) => {
      const spend = sum(rs, (r) => r.spend);
      const attributed = [...new Set(rs.flatMap((r) => r.attributedOrderIds))].filter((id) => orders.has(id));
      const revenue = sum(attributed, (id) => net(orders.get(id)!));
      return {
        campaignId,
        spend: money(spend, ids(rs), "sum of daily spend"),
        attributedOrders: count(attributed.length, attributed, "distinct attributed orders that exist in the store data (cancelled excluded)"),
        attributedRevenue: money(revenue, attributed, "net sales of attributed orders"),
        roas: ratio(revenue, spend, [...ids(rs), ...attributed], "attributed net sales / spend"),
        costPerOrder: attributed.length ? money(Math.round(spend / attributed.length), [...ids(rs), ...attributed], "spend / attributed orders, rounded to the paisa") : unavailableMetric("inr_minor", ids(rs), "spend / attributed orders", "no attributed orders"),
        wasted: spend > 0 && attributed.length === 0,
      };
    });
    const waste = list.filter((c) => c.wasted);
    const spendIds = ids(rows);
    return {
      spend: money(sum(rows, (r) => r.spend), spendIds, "sum of spend across campaigns"),
      wastedSpend: money(sum(waste, (c) => c.spend.value ?? 0), waste.flatMap((c) => c.spend.recordIds), "spend of campaigns with no attributed orders"),
      campaigns: list,
    };
  };
  return { range: { from: p.from, to: p.to }, meta: platform(d.metaAds, "meta ads"), google: platform(d.googleAds, "google ads") };
}

// ---- profit leaks -----------------------------------------------------------
export function profitLeaks(
  p: { from: string; to: string },
  d: { orders: U<Order>; shipments: U<Shipment>; metaAds: U<AdRow>; googleAds: U<AdRow>; settlements: U<Settlement>; products: U<Product> },
) {
  if (isU(d.orders)) return { range: p, unavailable: `orders: ${d.orders.unavailable}` };
  const os = live(d.orders).filter((o) => inDays(o.createdAt, p.from, p.to));
  const components: Record<string, Metric> = {};
  const refunded = os.filter((o) => o.refundedAmount > 0);
  components.refunds = money(sum(refunded, (o) => o.refundedAmount), ids(refunded), "refunded amounts on orders in the range");
  const discounted = os.filter((o) => o.discount > 0);
  components.discounts = money(sum(discounted, (o) => o.discount), ids(discounted), "discounts given on orders in the range");
  if (isU(d.shipments)) {
    components.shippingSubsidy = unavailableMetric("inr_minor", [], "courier cost minus shipping charged", `shipments: ${d.shipments.unavailable}`);
    components.rtoShipping = unavailableMetric("inr_minor", [], "forward cost of RTO shipments", `shipments: ${d.shipments.unavailable}`);
  } else {
    const orderIds = new Set(ids(os));
    const ss = d.shipments.filter((s) => orderIds.has(s.orderId));
    const charged = sum(os, (o) => o.shipping);
    components.shippingSubsidy = money(Math.max(0, sum(ss, (s) => s.shippingCost) - charged), [...ids(ss), ...ids(os)], "courier shipping cost minus shipping charged to customers (0 if charged more)");
    const rto = ss.filter((s) => s.status === "rto");
    components.rtoShipping = money(sum(rto, (s) => s.shippingCost), ids(rto), "forward shipping cost of RTO shipments");
  }
  const ads = adEfficiency(p, d);
  const waste: Metric[] = [];
  const wasteUnavailable: string[] = [];
  for (const k of ["meta", "google"] as const) {
    const pl = (ads as Record<string, unknown>)[k] as { wastedSpend?: Metric; unavailable?: string };
    if (pl.wastedSpend) waste.push(pl.wastedSpend);
    else wasteUnavailable.push(pl.unavailable ?? k);
  }
  components.adWaste = wasteUnavailable.length === 2
    ? unavailableMetric("inr_minor", [], "spend of campaigns with no attributed orders", wasteUnavailable.join("; "))
    : money(sum(waste, (m) => m.value ?? 0), waste.flatMap((m) => m.recordIds), `spend of campaigns with no attributed orders${wasteUnavailable.length ? ` (excluding: ${wasteUnavailable.join("; ")})` : ""}`);
  if (isU(d.settlements)) {
    components.paymentFees = unavailableMetric("inr_minor", [], "gateway fees on settlements", `settlements: ${d.settlements.unavailable}`);
    components.unsettledPrepaid = unavailableMetric("inr_minor", [], "paid prepaid orders not covered by any settlement", `settlements: ${d.settlements.unavailable}`);
  } else {
    components.paymentFees = money(sum(d.settlements, (s) => s.fees), ids(d.settlements), "gateway fees on settlements dated in the range");
    const settled = new Set(d.settlements.flatMap((s) => s.orderIds));
    const missing = os.filter((o) => o.paymentMethod === "prepaid" && o.financialStatus === "paid" && !settled.has(o.id));
    components.unsettledPrepaid = money(sum(missing, (o) => o.total), ids(missing), "totals of paid prepaid orders that no settlement in the range covers");
  }
  const available = Object.entries(components).filter(([, m]) => m.value !== null);
  const excluded = Object.entries(components).filter(([, m]) => m.value === null).map(([k]) => k);
  const costMissing = isU(d.products) ? ["all products (products unavailable)"] : d.products.filter((x) => x.unitCost === null).map((x) => x.id);
  return {
    range: { from: p.from, to: p.to },
    components,
    total: money(sum(available, ([, m]) => m.value!), available.flatMap(([, m]) => m.recordIds), `sum of available components${excluded.length ? `; excluded (data unavailable): ${excluded.join(", ")}` : ""}`),
    marginNotComputed: { reason: "product cost of goods is not included in leaks", productsWithoutCost: costMissing },
  };
}

// ---- anomalies ------------------------------------------------------------------
export type AnomalyThresholds = { salesDropPct: number; rtoSpikePoints: number; refundSpikePct: number };
export const DEFAULT_THRESHOLDS: AnomalyThresholds = { salesDropPct: 30, rtoSpikePoints: 10, refundSpikePct: 50 };

export function anomalies(p: { asOf: string; thresholds?: Partial<AnomalyThresholds> }, d: { orders: U<Order>; shipments: U<Shipment> }) {
  const t = { ...DEFAULT_THRESHOLDS, ...(p.thresholds ?? {}) };
  const cur = { from: addDays(p.asOf, -6), to: p.asOf };
  const base = { from: addDays(p.asOf, -34), to: addDays(p.asOf, -7) };
  const out: Record<string, unknown> = { asOf: p.asOf, current: cur, baseline: base, thresholds: t };
  if (isU(d.orders)) return { ...out, unavailable: `orders: ${d.orders.unavailable}` };
  const os = live(d.orders);
  const c = os.filter((o) => inDays(o.createdAt, cur.from, cur.to));
  const b = os.filter((o) => inDays(o.createdAt, base.from, base.to));
  const cNet = sum(c, net);
  const bWeekly = Math.round(sum(b, net) / 4);
  const drop = percent(bWeekly - cNet, bWeekly, [...ids(c), ...ids(b)], "(baseline weekly net sales - last 7 days' net sales) / baseline weekly net sales; baseline = previous 28 days / 4");
  out.salesDrop = {
    rule: `trips when the drop is at least ${t.salesDropPct}%`,
    observed: money(cNet, ids(c), "net sales in the last 7 days"),
    baseline: money(bWeekly, ids(b), "average weekly net sales over the previous 28 days, rounded to the paisa"),
    change: drop,
    tripped: drop.value !== null && drop.value >= t.salesDropPct,
  };
  const cRef = sum(c, (o) => o.refundedAmount);
  const bRef = Math.round(sum(b, (o) => o.refundedAmount) / 4);
  const refundRise = percent(cRef - bRef, bRef, [...ids(c), ...ids(b)], "(last 7 days' refunds - baseline weekly refunds) / baseline weekly refunds");
  out.refundSpike = {
    rule: `trips when refunds rise by at least ${t.refundSpikePct}%`,
    observed: money(cRef, ids(c.filter((o) => o.refundedAmount > 0)), "refunded amounts on the last 7 days' orders"),
    baseline: money(bRef, ids(b.filter((o) => o.refundedAmount > 0)), "average weekly refunds over the previous 28 days"),
    change: refundRise,
    tripped: refundRise.value !== null && refundRise.value >= t.refundSpikePct,
  };
  if (isU(d.shipments)) {
    out.rtoSpike = { rule: `trips when the COD RTO rate rises by at least ${t.rtoSpikePoints} percentage points`, unavailable: `shipments: ${d.shipments.unavailable}`, tripped: false };
  } else {
    const byId = new Map(os.map((o) => [o.id, o]));
    const shipments = d.shipments;
    const codFinal = (orders: Order[]) => {
      const set = new Set(ids(orders));
      return shipments.filter((s: Shipment) => set.has(s.orderId) && FINAL.has(s.status) && byId.get(s.orderId)!.paymentMethod === "cod");
    };
    const cs = codFinal(c);
    const bs = codFinal(b);
    const cr = percent(cs.filter((s: Shipment) => s.status === "rto").length, cs.length, ids(cs), "COD RTO rate, last 7 days' orders");
    const br = percent(bs.filter((s: Shipment) => s.status === "rto").length, bs.length, ids(bs), "COD RTO rate, previous 28 days' orders");
    const points = cr.value !== null && br.value !== null ? Math.round((cr.value - br.value) * 100) / 100 : null;
    out.rtoSpike = {
      rule: `trips when the COD RTO rate rises by at least ${t.rtoSpikePoints} percentage points`,
      observed: cr,
      baseline: br,
      change: points === null ? unavailableMetric("percent", [], "difference in percentage points", "a rate is unavailable") : { value: points, unit: "percent", display: `${points.toFixed(2)} points`, recordIds: [...new Set([...cr.recordIds, ...br.recordIds])].sort(), method: "observed rate - baseline rate, in percentage points" },
      tripped: points !== null && points >= t.rtoSpikePoints,
    };
  }
  return out;
}

// ---- forecast ---------------------------------------------------------------------
export function forecast(p: { asOf: string; horizonDays?: number }, d: { orders: U<Order> }) {
  const h = p.horizonDays ?? 28;
  const from = addDays(p.asOf, -27);
  if (isU(d.orders)) return { asOf: p.asOf, unavailable: `orders: ${d.orders.unavailable}`, estimate: true };
  const os = live(d.orders).filter((o) => inDays(o.createdAt, from, p.asOf));
  const weeks = [0, 1, 2, 3].map((i) => {
    const f = addDays(from, i * 7);
    return sum(os.filter((o) => inDays(o.createdAt, f, addDays(f, 6))), net);
  });
  const total = sum(os, net);
  return {
    asOf: p.asOf,
    estimate: true,
    label: "ESTIMATE: a 28-day moving average extended over the horizon. No seasonality, promotions or trend; not a prediction.",
    horizonDays: h,
    expectedNetSales: money(Math.round((total / 28) * h), ids(os), `average daily net sales over the 28 days to ${p.asOf} x ${h} days`),
    low: money(Math.round((Math.min(...weeks) / 7) * h), ids(os), "lowest of the last four weekly net sales, per day, x horizon"),
    high: money(Math.round((Math.max(...weeks) / 7) * h), ids(os), "highest of the last four weekly net sales, per day, x horizon"),
  };
}
