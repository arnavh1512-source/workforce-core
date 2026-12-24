import { ofType, RECORD_SCHEMAS, type StoredRecord } from "../records.ts";
import { bp, ids, type ComputeFn, type Confidence, type Figure } from "./result.ts";

export type MarginByItemParams = { from: string; to: string };

/** A real calendar day (the schema only checks the shape, so 31 February passes it). */
function realDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** Why a record cannot be used, or null. Names the field, never its content. */
function problem(r: StoredRecord): string | null {
  const parsed = RECORD_SCHEMAS[r.type].safeParse(r.data);
  if (!parsed.success) return `invalid ${parsed.error.issues[0]?.path.join(".") || "record"}`;
  return "date" in r.data && !realDay(r.data.date) ? "date is not a real calendar day" : null;
}

const nameKey = (name: string): string => name.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();

/** quantity * paise to whole paise; toPrecision undoes float noise (0.145 * 100 is 14.5, not 14.499999999999998). */
function lineTotal(quantity: number, paise: number): number {
  const v = quantity * paise;
  return Number.isInteger(v) ? v : Math.round(Number(v.toPrecision(15)));
}

type Item = StoredRecord<"item">;
type Group = { revenue: number; cost: number; saleIds: number[]; purchaseIds: number[]; unknownIds: number[] };

/** Revenue and margin per item sold, with unknown costs kept unknown. */
export const computeMarginByItem: ComputeFn<MarginByItemParams> = (records, { from, to }) => {
  const skipped: Array<{ recordId: number; why: string }> = [];
  const notes: string[] = [];
  const periodOk = realDay(from) && realDay(to) && from <= to;
  if (!periodOk) notes.push("The period is not valid, so nothing could be computed.");

  const sales: Item[] = [];
  const purchases = new Map<string, Array<{ id: number; date: string; cost: number }>>();
  let unpriced = 0;
  for (const r of periodOk ? ofType(records, "item") : []) {
    const kind = r.data?.kind;
    if (kind === "wastage" || kind === "stock") continue;
    // Purchases before the period still set the cost of what is sold in it.
    if (realDay(r.data?.date) && (r.data.date > to || (kind !== "purchase" && r.data.date < from))) continue;
    const { unitPrice, unitCost, quantity } = r.data ?? {};
    const why =
      problem(r) ??
      (nameKey(r.data.name) === "" ? "item name is blank" : null) ??
      ((unitPrice ?? 0) < 0 ? "unit price is negative" : null) ??
      ((unitCost ?? 0) < 0 ? "unit cost is negative" : null) ??
      (kind === "sale" && unitPrice === null ? "sale has no unit price, so its revenue is unknown" : null) ??
      (kind === "sale" && !Number.isSafeInteger(lineTotal(quantity, Math.max(unitPrice ?? 0, unitCost ?? 0))) ? "line total is too large to be real" : null);
    if (why) {
      skipped.push({ recordId: r.id, why });
      if (kind === "sale" && unitPrice === null) unpriced++;
    } else if (kind === "sale") sales.push(r);
    else {
      const cost = unitCost ?? unitPrice;
      if (cost === null) continue;
      const key = nameKey(r.data.name);
      const list = purchases.get(key) ?? [];
      list.push({ id: r.id, date: r.data.date, cost });
      purchases.set(key, list);
    }
  }
  // Newest first; two purchases on one day: the later record.
  for (const list of purchases.values()) list.sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1));

  const groups = new Map<string, Group>();
  let fromPurchase = 0;
  for (const s of sales) {
    const { quantity, unitPrice, unitCost, date } = s.data;
    const key = nameKey(s.data.name);
    const g = groups.get(key) ?? { revenue: 0, cost: 0, saleIds: [], purchaseIds: [], unknownIds: [] };
    groups.set(key, g);
    g.saleIds.push(s.id);
    g.revenue += lineTotal(quantity, unitPrice!);
    const purchase = unitCost === null ? purchases.get(key)?.find((p) => p.date <= date) : undefined;
    const cost = unitCost ?? purchase?.cost ?? null;
    const total = cost === null ? null : lineTotal(quantity, cost);
    if (total === null || !Number.isSafeInteger(total)) g.unknownIds.push(s.id);
    else {
      g.cost += total;
      if (purchase) {
        g.purchaseIds.push(purchase.id);
        fromPurchase++;
      }
    }
  }

  const ordered = [...groups].sort(([a], [b]) => (a < b ? -1 : 1));
  const all = ordered.flatMap(([, g]) => g.saleIds);
  const known = ordered.map(([, g]) => g).filter((g) => g.unknownIds.length === 0);
  const unknownItems = ordered.map(([, g]) => g).filter((g) => g.unknownIds.length > 0);
  const knownSales = known.flatMap((g) => g.saleIds);
  const knownIds = ids(known.flatMap((g) => [...g.saleIds, ...g.purchaseIds]));
  const revenue = ordered.reduce((sum, [, g]) => sum + g.revenue, 0);
  const knownRevenue = known.reduce((sum, g) => sum + g.revenue, 0);
  const knownMargin = known.reduce((sum, g) => sum + g.revenue - g.cost, 0);
  /** Share of revenue, never -0. */
  const share = (part: number, whole: number): number | null => bp(part, whole) || (whole === 0 ? null : 0);

  const none = sales.length === 0 ? "no usable sales in the period" : undefined;
  const noCost = none ?? (known.length === 0 ? "no item has a known cost for all its sales" : undefined);
  const figure = (key: string, label: string, unit: Figure["unit"], value: number | null, recordIds: number[], unknown?: string): Figure => ({ key, label, value: unknown ? null : value, unit, recordIds: ids(recordIds), ...(unknown ? { unknown } : {}) });
  const noRevenue = "revenue is zero, so there is no percentage";
  const figures: Figure[] = [
    figure("revenue", "Revenue", "paise", revenue, all, none),
    figure("revenue_known_cost", "Revenue from items with a known cost", "paise", knownRevenue, knownSales.length ? knownSales : all, none),
    figure("margin_known", "Margin on items with a known cost", "paise", knownMargin, knownIds, noCost),
    figure("margin_known_bp", "Margin on items with a known cost, share of their revenue", "bp", share(knownMargin, knownRevenue), knownIds, noCost ?? (knownRevenue === 0 ? noRevenue : undefined)),
    figure("items_unknown_cost", "Items with an unknown cost", "count", unknownItems.length, unknownItems.length ? unknownItems.flatMap((g) => g.unknownIds) : all, none),
  ];
  for (const [name, g] of ordered) {
    const used = [...g.saleIds, ...g.purchaseIds];
    const unknown = g.unknownIds.length ? `cost is unknown for ${g.unknownIds.length} of ${g.saleIds.length} sale lines` : undefined;
    figures.push(
      figure(`item_revenue:${name}`, `Revenue, ${name}`, "paise", g.revenue, g.saleIds),
      figure(`item_margin:${name}`, `Margin, ${name}`, "paise", g.revenue - g.cost, used, unknown),
      figure(`item_margin_bp:${name}`, `Margin share of revenue, ${name}`, "bp", share(g.revenue - g.cost, g.revenue), used, unknown ?? (g.revenue === 0 ? noRevenue : undefined)),
    );
  }

  if (unpriced) notes.push(`${unpriced} sale line${unpriced === 1 ? " has" : "s have"} no price and could not be counted, so revenue is understated.`);
  if (unknownItems.length) notes.push(`${unknownItems.length} of ${ordered.length} items have an unknown cost; their margin is left unknown and out of the margin total.`);
  const assumptions = ["Prices and costs are used as the files give them; tax is not added or removed."];
  if (fromPurchase) assumptions.push(`For ${fromPurchase} sale line${fromPurchase === 1 ? "" : "s"} without a cost, the latest purchase cost on or before the sale date is used.`);

  const n = sales.length;
  const halfUnknown = knownRevenue * 2 < revenue;
  const confidence: Confidence =
    n < 10 ? { level: "low", reason: `Only ${n} usable sale line${n === 1 ? "" : "s"}; fewer than 10 is a thin sample.` }
    : halfUnknown || known.length === 0 ? { level: "low", reason: "Items with a known cost make up less than half of revenue." }
    : unknownItems.length || unpriced ? { level: "medium", reason: `${n} sale lines, but some costs or prices are unknown.` }
    : { level: "high", reason: `${n} sale lines, all with a known price and cost.` };
  skipped.sort((a, b) => a.recordId - b.recordId);
  return { tool: "margin-by-item", params: { from, to }, figures, confidence, assumptions, skipped, notes };
};
