import { createHash } from "node:crypto";
import { z } from "zod";
import { keyedSecret, type ContactSecret } from "../../../../src/core/keyed-hash.ts";
import { maskPhones } from "../../../../src/console/html.ts";
import { maskSensitive } from "../../../../src/ingest/sensitive.ts";
import { dropLongRuns } from "../../../../src/ingest/values.ts";
import { formatInr } from "../compute/metric.ts";
import { Order } from "../model.ts";
import { localDayOf } from "../timezone.ts";
import { FIELD_LABEL, parseAmount, parseDate, parsePayment, presentDataFields, REQUIRED_FIELDS, shopifyMapping, type DateOrder, type OrderField } from "./csv-values.ts";

/**
 * Uploaded CSV exports (orders, returns). Parsed as data only: never
 * evaluated, never used to build a path. Columns are checked by name with
 * zod; money is converted to integer paise from its text (no floating
 * point); a missing required value is an error, never a guess. All text
 * cells stay untrusted (ADR-0025).
 */
export { checkCsvFile, IMPORT_LIMIT_BYTES, ImportError, parseCsv } from "../../../../src/ingest/csv.ts";
import { ImportError, parseCsv } from "../../../../src/ingest/csv.ts";
export const SOURCE_LABEL = "uploaded export, not live";

/** "1234.5" -> 123450 paise; refuses anything that is not a plain amount. */
export function toPaise(text: string): number | null {
  const t = text.trim();
  const m = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const v = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] === "-" ? -v : v;
}

const idPart = (s: string) => s.trim().replace(/^#/, "").replace(/[^A-Za-z0-9-]/g, "-").slice(0, 60);

/**
 * Free text from an export, as it is stored: account, card, ID and phone
 * numbers masked, then cut to max. Text over the limit loses its last word and
 * any number before it first, so no half number is left unmasked.
 */
export function maskText(raw: string, max: number): string {
  let t = dropLongRuns(raw.trim());
  if (t.length > max) {
    let end = max;
    while (end > 0 && /\S/.test(t[end - 1]!)) end--;
    while (end > 0 && /[\d\s().+/-]/.test(t[end - 1]!)) end--;
    t = t.slice(0, end);
  }
  return maskPhones(maskSensitive(t)).slice(0, max);
}
export const CUSTOMER_KEY_ENV = "WF_BI_CUSTOMER_KEY";
/**
 * From configuration, no default. Unset means null: an export with customer ids
 * is then refused. A value that is set but too weak stops the program. Keep the
 * key out of the database and its backups, and do not change it: the same
 * customer would get a new reference.
 */
export const customerKeyFromEnv = (env: Record<string, string | undefined> = process.env): ContactSecret | null =>
  env[CUSTOMER_KEY_ENV]?.trim() ? keyedSecret(env[CUSTOMER_KEY_ENV], CUSTOMER_KEY_ENV, "customer ids are not stored without it") : null;

/**
 * A customer as stored: the same customer id always gives the same reference,
 * for one client. The raw id is not kept: stores use phones, emails and names.
 * A keyed hash (ADR-0045), so the database alone does not give a phone number
 * back. The "k" tells these from the unkeyed references stored before.
 */
const customerRef = (key: ContactSecret, clientId: string, id: string) => `cust_${clientId}-k${key.hash(`bi-customer:${clientId}\n${id.trim().replace(/^#/, "")}`).slice(0, 16)}`;

export const RETURN_COLUMNS = ["Order", "Return date", "Refund amount"] as const;
export const RETURN_OPTIONAL = ["Reason"] as const;

function header(rows: string[][], required: readonly string[], optional: readonly string[]): Map<string, number> {
  if (rows.length < 2) throw new ImportError(["the file has no data rows"]);
  const h = rows[0]!.map((c) => c.trim());
  const missing = required.filter((c) => !h.includes(c));
  const unknown = h.filter((c) => c !== "" && !required.includes(c) && !optional.includes(c));
  if (missing.length) throw new ImportError([`missing columns: ${missing.join(", ")}`, ...(unknown.length ? [`unexpected columns: ${unknown.join(", ")}`] : [])], missing);
  const dup = h.filter((c, i) => c !== "" && h.indexOf(c) !== i);
  if (dup.length) throw new ImportError([`duplicate columns: ${[...new Set(dup)].join(", ")}`]);
  return new Map(h.map((c, i) => [c, i]));
}

export type ImportedOrders = {
  source: typeof SOURCE_LABEL;
  kind: "orders";
  range: { from: string; to: string };
  orders: Order[];
  rowCount: number;
  sha256: string;
  /** Fields the file had (imports stored before the forgiving importer have none: everything was present). */
  columns?: OrderField[];
  /** Columns the operator chose not to use, shown on the import page. */
  ignoredColumns?: string[];
  mapping?: OrderMapping & { headers: string[] };
};

/** The operator's mapping of an orders export (remembered per client). */
export type OrderMapping = {
  /** One entry per column of the file, in order. */
  fields: Array<OrderField | "ignore">;
  /** How numeric day/month dates are read, when the operator chose. */
  dateOrder?: DateOrder;
  /** What each payment value the importer does not know means, as the operator decided. Keys are lower-cased values. */
  payment?: Record<string, "cod" | "prepaid">;
};

/** Values the operator must decide before anything is stored. Never decided by the importer. */
export class NeedsConfirmation extends Error {
  readonly ambiguousDates: string[];
  readonly unknownPayments: string[];
  constructor(ambiguousDates: string[], unknownPayments: string[]) {
    super(`needs the operator: ${ambiguousDates.length} dates that read two ways, ${unknownPayments.length} unknown payment values`);
    this.name = "NeedsConfirmation";
    this.ambiguousDates = ambiguousDates;
    this.unknownPayments = unknownPayments;
  }
}

const label = (f: OrderField) => FIELD_LABEL[f];
/** A column as the file names it, with the field it was mapped to when the names differ. */
const named = (header: string, f: OrderField) => (header === label(f) ? `"${header}"` : `"${header}" (${label(f)})`);

/**
 * Parse an orders export with the operator's column mapping (without one, the
 * exact Shopify headers are used: the old format). One row per line item; an
 * order's own fields must agree on every row. Only order id, date, total and
 * payment method are required. A field whose column is not mapped is recorded
 * as not in the data, never filled in: computations that need it say "data
 * unavailable: needs <column>".
 */
export function importOrders(clientId: string, text: string, timeZone = "UTC", mapping?: OrderMapping, customerKey: ContactSecret | null = null): ImportedOrders {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new ImportError(["the file has no data rows"]);
  const headers = rows[0]!.map((h) => h.trim());
  const fields = mapping?.fields ?? shopifyMapping(headers);
  if (fields.length !== headers.length) throw new ImportError([`the mapping has ${fields.length} columns but the file has ${headers.length}`]);
  const at = new Map<OrderField, number>();
  const dup: OrderField[] = [];
  fields.forEach((f, i) => {
    if (f === "ignore") return;
    if (at.has(f)) dup.push(f);
    else at.set(f, i);
  });
  if (dup.length) throw new ImportError([`more than one column is mapped to ${[...new Set(dup)].map(label).join(", ")}`]);
  const missing = REQUIRED_FIELDS.filter((f) => !at.has(f));
  if (missing.length) throw new ImportError([`missing columns: ${missing.map(label).join(", ")}`], missing.map(label));
  const has = (f: OrderField) => at.has(f);
  const present = presentDataFields([...at.keys()]);
  const hasItems = present.includes("lineItems");

  const problems: string[] = [];
  const ambiguousDates = new Set<string>();
  const unknownPayments = new Set<string>();
  const forced = new Set<DateOrder>();
  const orders = new Map<string, Order>();
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const before = problems.length;
    const get = (f: OrderField) => (at.has(f) ? (r[at.get(f)!] ?? "").trim() : "");
    const need = (f: OrderField) => {
      const v = get(f);
      if (v === "") problems.push(`row ${line}: ${named(headers[at.get(f)!]!, f)} is empty`);
      return v;
    };
    const money = (f: OrderField, required: boolean) => {
      if (!has(f)) return 0;
      const v = required ? need(f) : get(f);
      if (v === "") {
        if (!required) problems.push(`row ${line}: ${named(headers[at.get(f)!]!, f)} is empty`);
        return 0;
      }
      const p = parseAmount(v);
      if (p === null) problems.push(`row ${line}: "${headers[at.get(f)!]}" is not an amount (${v.slice(0, 20)})`);
      return p ?? 0;
    };
    const name = need("orderId");
    const rawDate = need("createdAt");
    let createdAt: string | null = null;
    if (rawDate) {
      const d = parseDate(rawDate, timeZone, mapping?.dateOrder);
      if ("iso" in d) {
        createdAt = d.iso;
        if (d.order) forced.add(d.order);
      } else if ("ambiguous" in d) ambiguousDates.add(rawDate.slice(0, 40));
      else problems.push(`row ${line}: ${named(headers[at.get("createdAt")!]!, "createdAt")} ${d.error} (${rawDate.slice(0, 30)})`);
    }
    const rawPay = need("paymentMethod");
    let method = rawPay ? parsePayment(rawPay) : null;
    if (rawPay && method === null) {
      // The operator's answer is stored under this text, so it is masked like any other.
      const shown = maskText(rawPay, 60);
      const chosen = mapping?.payment?.[shown.toLowerCase()];
      if (chosen) method = chosen;
      else unknownPayments.add(shown);
    }
    const total = money("total", true);
    const subtotal = money("subtotal", false);
    const discount = money("discount", false);
    const shipping = money("shipping", false);
    const refunded = money("refundedAmount", false);
    let status: Order["financialStatus"] = "paid"; // placeholder when the column is absent; never read (not in the data)
    if (has("financialStatus")) {
      const v = need("financialStatus").toLowerCase().replace(/ /g, "_");
      if (v && !["paid", "pending", "refunded", "partially_refunded", "voided"].includes(v)) problems.push(`row ${line}: unknown financial status`);
      status = v as Order["financialStatus"];
    }
    let pincode: string | null = null;
    if (has("pincode")) {
      const v = get("pincode").replace(/\s+/g, "");
      if (v && !/^\d{6}$/.test(v)) problems.push(`row ${line}: "${headers[at.get("pincode")!]}" is not a 6-digit pincode`);
      pincode = v || null;
    }
    let item: Order["lineItems"][number] | null = null;
    if (hasItems) {
      const qty = need("quantity");
      if (qty && !/^[1-9]\d{0,4}$/.test(qty)) problems.push(`row ${line}: "${headers[at.get("quantity")!]}" is not a whole number`);
      const sku = need("sku");
      item = { productId: `prod_${clientId}-${idPart(sku)}`, quantity: Number(qty), unitPrice: money("unitPrice", true) };
    }
    if (!name || !createdAt || method === null || problems.length > before) return;
    const id = `ord_${clientId}-${idPart(name)}`;
    const customer = get("customerId");
    // Never stored unkeyed, and never silently dropped.
    if (customer && !customerKey) throw new ImportError([`customer ids are not stored without a key: set ${CUSTOMER_KEY_ENV} (openssl rand -hex 32) and restart the console, or map the "${headers[at.get("customerId")!]}" column to ignore`]);
    const order: Order = {
      id,
      createdAt,
      customerId: customer && customerKey ? customerRef(customerKey, clientId, customer) : null,
      lineItems: [],
      subtotal,
      discount,
      shipping,
      total,
      currency: "INR",
      paymentMethod: method,
      financialStatus: status,
      refundedAmount: refunded,
      cancelled: get("cancelledAt") !== "",
      pincode,
      note: maskText(get("note"), 4000),
      tags: get("tags") ? get("tags").split(",").map((t) => maskText(t, 100)).filter(Boolean) : [],
    };
    const prev = orders.get(id);
    if (prev) {
      const same = ["createdAt", "subtotal", "discount", "shipping", "total", "refundedAmount", "paymentMethod", "financialStatus", "pincode"] as const;
      const diff = same.filter((k) => prev[k] !== order[k]);
      if (diff.length) problems.push(`row ${line}: order ${name} repeats with different ${diff.join(", ")}`);
    } else orders.set(id, order);
    if (item) orders.get(id)!.lineItems.push(item);
  });
  if (!mapping?.dateOrder && forced.size > 1) problems.push("the file mixes day/month/year and month/day/year dates; choose how its dates are written");
  const short = (o: Order) => o.id.split("-").slice(1).join("-");
  for (const o of orders.values()) {
    if (hasItems && has("subtotal")) {
      const items = o.lineItems.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
      if (items !== o.subtotal) problems.push(`order ${short(o)}: line items add up to ${items} paise but Subtotal is ${o.subtotal}`);
    }
    if (has("subtotal") && has("discount") && has("shipping") && o.subtotal - o.discount + o.shipping !== o.total) problems.push(`order ${short(o)}: Subtotal - Discount + Shipping is not Total`);
    if (has("refundedAmount") && o.refundedAmount > o.total) problems.push(`order ${short(o)}: refunded more than its total`);
    const parsed = Order.safeParse(o);
    if (!parsed.success) problems.push(`order ${o.id}: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  }
  if (problems.length) throw new ImportError(problems);
  if (ambiguousDates.size || unknownPayments.size) throw new NeedsConfirmation([...ambiguousDates].slice(0, 20), [...unknownPayments].slice(0, 50));
  const list = [...orders.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  // Review C7: the range is in the client's local days.
  const days = list.map((o) => localDayOf(o.createdAt, timeZone));
  const columns = [...at.keys()];
  const ignoredColumns = headers.filter((h, i) => fields[i] === "ignore" && h !== "").map((h) => maskText(h, 200));
  return {
    source: SOURCE_LABEL, kind: "orders", range: { from: days[0]!, to: days.at(-1)! }, orders: list, rowCount: rows.length - 1, sha256: createHash("sha256").update(text).digest("hex"),
    columns, ignoredColumns, mapping: { headers: headers.map((h) => maskText(h, 200)), fields, ...(mapping?.dateOrder ? { dateOrder: mapping.dateOrder } : {}), ...(mapping?.payment ? { payment: mapping.payment } : {}) },
  };
}

export const ReturnRow = z.strictObject({ orderId: z.string(), date: z.string(), refund: z.number().int().nonnegative(), reason: z.string().max(1000) });
export type ImportedReturns = { source: typeof SOURCE_LABEL; kind: "returns"; range: { from: string; to: string }; returns: Array<z.infer<typeof ReturnRow>>; rowCount: number; sha256: string };

export function importReturns(clientId: string, text: string): ImportedReturns {
  const rows = parseCsv(text);
  const col = header(rows, RETURN_COLUMNS, RETURN_OPTIONAL);
  const get = (r: string[], c: string) => (col.has(c) ? (r[col.get(c)!] ?? "").trim() : "");
  const problems: string[] = [];
  const out: ImportedReturns["returns"] = [];
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const order = get(r, "Order");
    const date = get(r, "Return date");
    const amount = get(r, "Refund amount");
    if (!order) problems.push(`row ${line}: "Order" is empty`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) problems.push(`row ${line}: "Return date" is not YYYY-MM-DD`);
    const paise = toPaise(amount);
    if (amount === "" || paise === null || paise < 0) problems.push(`row ${line}: "Refund amount" is not an amount`);
    if (order && /^\d{4}-\d{2}-\d{2}$/.test(date) && paise !== null && paise >= 0) out.push({ orderId: `ord_${clientId}-${idPart(order)}`, date, refund: paise, reason: maskText(get(r, "Reason"), 1000) });
  });
  if (problems.length) throw new ImportError(problems);
  const days = out.map((x) => x.date).sort();
  return { source: SOURCE_LABEL, kind: "returns", range: { from: days[0]!, to: days.at(-1)! }, returns: out, rowCount: rows.length - 1, sha256: createHash("sha256").update(text).digest("hex") };
}

/** Orders with the returns export applied (refunds added; unknown orders are an error, not dropped). */
export function applyReturns(orders: Order[], returns: ImportedReturns["returns"]): Order[] {
  const byId = new Map(orders.map((o) => [o.id, structuredClone(o)]));
  const name = (id: string) => id.split("-").slice(1).join("-");
  const problems: string[] = [];
  const sums = new Map<string, number>();
  for (const r of returns) {
    if (!byId.has(r.orderId)) problems.push(`return for unknown order ${name(r.orderId)}`);
    else sums.set(r.orderId, (sums.get(r.orderId) ?? 0) + r.refund);
  }
  for (const [id, sum] of sums) {
    const o = byId.get(id)!;
    // Review C6: an export that already shows a refund has counted it. The
    // returns must then explain exactly that amount and are not added again;
    // any difference is an error, never a guess.
    if (o.refundedAmount > 0) {
      if (sum !== o.refundedAmount) problems.push(`order ${name(id)}: the orders export already shows ${formatInr(o.refundedAmount)} refunded, but the returns add up to ${formatInr(sum)}`);
      continue;
    }
    o.refundedAmount = sum;
    if (o.refundedAmount > o.total) problems.push(`returns for ${name(id)} exceed its total`);
    o.financialStatus = o.refundedAmount === o.total ? "refunded" : "partially_refunded";
  }
  if (problems.length) throw new ImportError(problems);
  return [...byId.values()];
}

/** Review C2: the combined state of stored exports, as a value. Never throws for inconsistent data. */
export function combineImports(orders: Order[], returns: ImportedReturns["returns"]): { ok: true; orders: Order[] } | { ok: false; problems: string[] } {
  try {
    return { ok: true, orders: applyReturns(orders, returns) };
  } catch (err) {
    if (err instanceof ImportError) return { ok: false, problems: err.problems };
    throw err;
  }
}
