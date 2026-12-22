import { RECORD_TYPES, type RecordType, type StoredRecord } from "../records.ts";
import { ids, type ComputeResult, type Unit } from "./result.ts";

/**
 * query_records: count, or add up one field, over this client's records with
 * simple filters and one grouping (batch 4). It replaces free SQL: there is
 * no query language to abuse and nothing outside the client's own records to
 * reach. Pure, so a cited answer can be recomputed.
 */
export type Query = {
  type: RecordType;
  measure: "count" | "sum";
  /** For sum: a money or number field. "line" is quantity x unitPrice for items. */
  field: string | null;
  where: Array<{ field: string; op: "eq" | "from" | "to" | "missing"; value: string | null }>;
  groupBy: string | null;
};
const FIELDS: Record<RecordType, { text: string[]; money: string[]; number: string[] }> = {
  transaction: { text: ["date", "month", "category", "counterparty", "direction"], money: ["amount", "fee"], number: [] },
  invoice: { text: ["date", "month", "number", "party", "direction", "dueDate", "paidOn"], money: ["total", "tax"], number: [] },
  item: { text: ["date", "month", "name", "kind", "supplier", "customerRef"], money: ["line"], number: ["quantity"] },
  customer: { text: ["ref", "firstSeen"], money: [], number: [] },
  appointment: { text: ["date", "month", "service", "status", "customerRef"], money: [], number: [] },
  review: { text: ["date", "month", "rating"], money: [], number: [] },
};
const MAX_GROUPS = 40;

function value(r: StoredRecord, field: string): string | number | null {
  const d = r.data as Record<string, unknown>;
  if (field === "month") return typeof d.date === "string" ? d.date.slice(0, 7) : null;
  if (field === "line") return typeof d.quantity === "number" && typeof d.unitPrice === "number" ? Math.round(d.quantity * d.unitPrice) : null;
  if (field === "direction" && r.type === "transaction") return Number(d.amount) >= 0 ? "in" : "out";
  const v = d[field];
  return typeof v === "string" || typeof v === "number" ? v : null;
}

export function queryRecords(records: readonly StoredRecord[], q: Query): ComputeResult {
  if (!RECORD_TYPES.includes(q.type)) throw new Error(`unknown record type ${q.type}`);
  const f = FIELDS[q.type];
  const bad = [...q.where.map((w) => w.field), ...(q.groupBy ? [q.groupBy] : [])].find((x) => !f.text.includes(x));
  if (bad) throw new Error(`${q.type} has no field "${bad}" to filter or group by (use ${f.text.join(", ")})`);
  if (q.measure === "sum" && !(q.field && [...f.money, ...f.number].includes(q.field))) throw new Error(`${q.type} can add up only: ${[...f.money, ...f.number].join(", ") || "nothing"}`);
  const rows = records.filter((r) => r.type === q.type && q.where.every((w) => {
    const v = value(r, w.field);
    if (w.op === "missing") return v === null;
    if (v === null || w.value === null) return false;
    return w.op === "eq" ? String(v).toLowerCase() === w.value.toLowerCase() : w.op === "from" ? String(v) >= w.value : String(v) <= w.value;
  }));
  const groups = new Map<string, StoredRecord[]>();
  for (const r of rows) {
    const g = q.groupBy ? String(value(r, q.groupBy) ?? "(not recorded)") : "all";
    groups.set(g, [...(groups.get(g) ?? []), r]);
  }
  if (!groups.size) groups.set("all", []);
  const unit: Unit = q.measure === "sum" && f.money.includes(q.field!) ? "paise" : "count";
  let unvalued = 0;
  const figures = [...groups].map(([g, rs]) => {
    if (q.measure === "count") return { key: g, label: `${q.type} records${g === "all" ? "" : `: ${g}`}`, value: rs.length, unit, recordIds: ids(rs.map((r) => r.id)) };
    const known = rs.filter((r) => value(r, q.field!) !== null);
    unvalued += rs.length - known.length;
    return { key: g, label: `${q.field} of ${q.type} records${g === "all" ? "" : `: ${g}`}`, value: known.length ? known.reduce((s, r) => s + (value(r, q.field!) as number), 0) : null, unit, recordIds: ids(known.map((r) => r.id)), ...(known.length ? {} : { unknown: rs.length ? `${q.field} is not recorded` : "no matching records" }) };
  }).sort((a, b) => Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0) || (a.key < b.key ? -1 : 1));
  return {
    tool: "query_records", params: { query: JSON.stringify(q) }, figures: figures.slice(0, MAX_GROUPS),
    confidence: rows.length < 10 ? { level: "low", reason: `only ${rows.length} matching record(s)` } : { level: "high", reason: `${rows.length} matching records` },
    assumptions: [], skipped: [],
    notes: [...(unvalued ? [`${unvalued} record(s) have no ${q.field} and are left out, not counted as zero`] : []), ...(figures.length > MAX_GROUPS ? [`${figures.length - MAX_GROUPS} smaller groups not shown`] : [])],
  };
}
