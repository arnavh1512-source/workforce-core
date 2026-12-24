import { RECORD_SCHEMAS, ofType, type RecordType, type StoredRecord } from "../records.ts";
import { ids, type ComputeFn, type ComputeResult, type Figure } from "./result.ts";

export type DeadStockParams = { asOf: string; deadAfterDays?: number };

/** A longer stretch than this with no sale of anything is read as missing sales data. */
const MAX_SILENT_DAYS = 14;

type Skipped = ComputeResult["skipped"];

const isDay = (d: string): boolean => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/** Usable records of one type in id order, so input order never matters. Reasons name fields only, never their content. */
function usable<K extends Exclude<RecordType, "customer">>(records: readonly StoredRecord[], type: K, skipped: Skipped): Array<StoredRecord<K>> {
  const sorted = ofType(records, type)
    .map((r) => ({ r, tie: JSON.stringify(r) }))
    .sort((a, b) => a.r.id - b.r.id || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0));
  const out: Array<StoredRecord<K>> = [];
  const seen = new Set<number>();
  for (const { r } of sorted) {
    const parsed = RECORD_SCHEMAS[type].safeParse(r.data);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "fields")))].sort();
      skipped.push({ recordId: r.id, why: `Impossible or missing value in: ${fields.join(", ")}` });
    } else if (!isDay((r.data as { date: string }).date)) skipped.push({ recordId: r.id, why: "The date is not a real calendar day" });
    else if (seen.has(r.id)) skipped.push({ recordId: r.id, why: "Another record has the same id" });
    else {
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
}
const bySkip = (a: Skipped[number], b: Skipped[number]): number => a.recordId - b.recordId || (a.why < b.why ? -1 : a.why > b.why ? 1 : 0);

/** Names that differ only in case or spacing are the same name. */
const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
/** A name made safe inside a figure key, so two different names never share a key. */
const seg = (s: string): string => s.replace(/[%:|]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

const dayNo = (d: string): number => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const dayOf = (n: number): string => new Date(n * 86_400_000).toISOString().slice(0, 10);

const push = <V>(m: Map<string, V[]>, k: string, v: V): void => {
  const xs = m.get(k);
  if (xs) xs.push(v);
  else m.set(k, [v]);
};

/** Quantities can be fractional (kg); trim float noise. */
const tidy = (q: number): number => Math.round(q * 1e6) / 1e6;

/** Stock that has stopped selling, and what was wasted. */
export const computeDeadStockWastage: ComputeFn<DeadStockParams> = (records, params) => {
  const { asOf } = params;
  const days = params.deadAfterDays ?? 60;
  const skipped: Skipped = [];
  const notes: string[] = [];
  const figures: Figure[] = [];
  const badParams = !isDay(asOf) ? "The as-of day is not a real calendar day" : !Number.isInteger(days) || days < 1 || days > 3660 ? "deadAfterDays must be a whole number from 1 to 3660" : null;
  const put = (key: string, label: string, unit: Figure["unit"], value: number, recordIds: Iterable<number>, unknown: string | null): void => {
    figures.push(unknown ? { key, label, value: null, unit, recordIds: ids(recordIds), unknown } : { key, label, value, unit, recordIds: ids(recordIds) });
  };

  type Item = StoredRecord<"item">;
  const stock = new Map<string, Item>();
  const sales: Item[] = [];
  const wastage: Item[] = [];
  let later = 0;
  for (const r of usable(records, "item", skipped)) {
    const d = r.data;
    if (d.unitCost !== null && d.unitCost < 0) {
      skipped.push({ recordId: r.id, why: "Unit cost is below zero" });
      continue;
    }
    if (badParams) continue;
    if (d.date > asOf) {
      later += 1;
      continue;
    }
    if (d.kind === "stock") {
      const prev = stock.get(norm(d.name));
      // Records come in id order, so on the same day the higher id wins.
      if (!prev || d.date >= prev.data.date) stock.set(norm(d.name), r);
    } else if (d.kind === "sale" && d.quantity > 0) sales.push(r);
    else if (d.kind === "wastage") wastage.push(r);
  }

  const start = badParams ? "" : dayOf(dayNo(asOf) - days + 1);
  const recent = sales.filter((s) => s.data.date >= start);
  const older = sales.filter((s) => s.data.date <= start).sort((a, b) => (a.data.date < b.data.date ? 1 : a.data.date > b.data.date ? -1 : b.id - a.id))[0];
  const points = badParams ? [] : [start, ...recent.map((s) => s.data.date).sort(), asOf].map(dayNo);
  const silent = points.reduce((m, p, i) => (i ? Math.max(m, p - points[i - 1]!) : m), 0);
  const notCovered =
    sales.length === 0
      ? "No sales on file, so it cannot be said what has stopped selling"
      : !older
        ? `Sales history starts after ${start}, so it does not cover the last ${days} days`
        : recent.length === 0
          ? `No sale of anything on file in the last ${days} days, so sales data looks missing`
          : silent > MAX_SILENT_DAYS
            ? `Sales history has ${silent} days in a row with no sale of anything, so sales data looks missing`
            : null;
  const recentByItem = new Map<string, number[]>();
  for (const s of recent) push(recentByItem, norm(s.data.name), s.id);

  const perItem: Figure[] = [];
  let dead = 0;
  let knownValue = 0;
  let unknownDead = 0;
  let deadNoCost = 0;
  const deadIds: number[] = [];
  const costedIds: number[] = [];
  for (const name of [...stock.keys()].sort()) {
    const r = stock.get(name)!;
    const { quantity: qty, unitCost } = r.data;
    const sold = recentByItem.get(name) ?? [];
    // Nothing on the shelf, or a recent sale, is enough to say "not dead" whatever the history covers.
    const why = qty === 0 || sold.length ? null : notCovered;
    const isDead = qty > 0 && !sold.length && !why;
    const value = qty === 0 ? 0 : unitCost === null ? null : Math.round(qty * unitCost);
    if (why) unknownDead += 1;
    if (isDead) {
      dead += 1;
      deadIds.push(r.id);
      if (value === null) deadNoCost += 1;
      else {
        knownValue += value;
        costedIds.push(r.id);
      }
    }
    const key = `item:${seg(name)}`;
    const before = figures.length;
    put(`${key}:quantity`, `Stock of ${name} on ${r.data.date}`, "count", tidy(qty), [r.id], null);
    put(`${key}:value`, `Stock value of ${name} at cost`, "paise", value ?? 0, [r.id], value === null ? "Unit cost is not on file" : null);
    put(`${key}:dead`, `${name} has not sold in the last ${days} days (1 yes, 0 no)`, "count", isDead ? 1 : 0, [r.id, ...sold], why);
    perItem.push(...figures.splice(before));
  }
  const stockIds = [...stock.values()].map((r) => r.id);
  const salesIds = [...recent.map((s) => s.id), ...(older ? [older.id] : [])];
  const noStock = badParams ?? (stock.size === 0 ? "No stock records on file" : null);
  const cannotSay = noStock ?? (unknownDead ? notCovered : null);
  put("dead_item_count", `Items in stock with no sale in the last ${days} days`, "count", dead, [...stockIds, ...salesIds], cannotSay);
  put("dead_stock_value", "Money tied up in dead stock, at cost", "paise", knownValue, [...stockIds, ...salesIds], cannotSay ?? (deadNoCost ? `Unit cost is not on file for ${deadNoCost} of ${dead} dead items` : null));
  put("dead_stock_value_known", "Money tied up in the dead items whose cost is on file (at least this much)", "paise", knownValue, costedIds.length ? costedIds : [...stockIds, ...salesIds], cannotSay ?? (dead && deadNoCost === dead ? "Unit cost is not on file for any dead item" : null));
  put("dead_items_without_cost", "Dead items whose cost is not on file", "count", deadNoCost, deadIds.length ? deadIds : [...stockIds, ...salesIds], cannotSay);

  const wasteFigures = (prefix: string, what: string, rows: Item[], none: string | null): void => {
    const costOf = (r: Item): number | null => (r.data.quantity === 0 ? 0 : r.data.unitCost === null ? null : Math.round(r.data.quantity * r.data.unitCost));
    const costed = rows.filter((r) => costOf(r) !== null);
    const all = rows.map((r) => r.id);
    const cost = costed.reduce((s, r) => s + costOf(r)!, 0);
    const missing = rows.length - costed.length;
    put(`${prefix}:quantity`, `Quantity ${what}`, "count", tidy(rows.reduce((s, r) => s + r.data.quantity, 0)), all, none);
    put(`${prefix}:cost`, `Cost of what was ${what}`, "paise", cost, all, none ?? (missing ? `Unit cost is not on file for ${missing} of ${rows.length} wastage records` : null));
    put(`${prefix}:cost_known`, `Cost of what was ${what}, counting only records with a cost (at least this much)`, "paise", cost, costed.map((r) => r.id), none ?? (costed.length ? null : "Unit cost is not on file for any wastage record"));
  };
  const wDates = wastage.map((r) => r.data.date).sort();
  wasteFigures("wastage", wastage.length ? `wasted, ${wDates[0]} to ${wDates.at(-1)}` : "wasted", wastage, badParams ?? (wastage.length ? null : "No wastage records on file"));
  figures.push(...perItem);
  const wasteByItem = new Map<string, Item[]>();
  for (const r of wastage) push(wasteByItem, norm(r.data.name), r);
  for (const name of [...wasteByItem.keys()].sort()) wasteFigures(`wastage_item:${seg(name)}`, `wasted of ${name}`, wasteByItem.get(name)!, null);

  if (later) notes.push(`${later} item records are dated after ${asOf} and were not used.`);
  if (dead) notes.push("That an item had no sale rests on every sale in the window; those records are listed under dead_item_count.");
  const soldDays = new Set(recent.map((s) => s.data.date)).size;
  return {
    tool: "computeDeadStockWastage",
    params: { asOf, deadAfterDays: days },
    figures,
    confidence: cannotSay
      ? { level: "low", reason: cannotSay }
      : { level: soldDays < 10 ? "low" : soldDays < 30 || deadNoCost ? "medium" : "high", reason: `Sales on ${soldDays} different days in the last ${days} days${deadNoCost ? `; ${deadNoCost} dead items have no cost on file` : ""}` },
    assumptions: [
      "The latest stock record of an item is what is on the shelf; if there are several on one day, the last one entered is used.",
      `Sales data is taken as missing if more than ${MAX_SILENT_DAYS} days in a row pass between days with any sale.`,
      "An item first bought recently and not yet sold also counts as dead.",
      "Quantities are added as recorded, even if items are measured in different units.",
      "Wastage covers every wastage record up to the as-of day, not only the dead-stock window.",
    ],
    skipped: skipped.sort(bySkip),
    notes,
  };
};
