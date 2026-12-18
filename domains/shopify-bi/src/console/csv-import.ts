import { createHash } from "node:crypto";
import { z } from "zod";
import { formatInr } from "../compute/metric.ts";
import { Order } from "../model.ts";
import { localDayOf } from "../timezone.ts";

/**
 * Uploaded CSV exports (orders, returns). Parsed as data only: never
 * evaluated, never used to build a path. Columns are checked by name with
 * zod; money is converted to integer paise from its text (no floating
 * point); a missing required value is an error, never a guess. All text
 * cells stay untrusted (ADR-0025).
 */
export const IMPORT_LIMIT_BYTES = 2 * 1024 * 1024;
export const SOURCE_LABEL = "uploaded export, not live";

export class ImportError extends Error {
  readonly problems: string[];
  readonly missingColumns: string[];
  constructor(problems: string[], missingColumns: string[] = []) {
    super(problems.slice(0, 3).join("; "));
    this.name = "ImportError";
    this.problems = problems;
    this.missingColumns = missingColumns;
  }
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (quoted) throw new ImportError(["a quoted cell is never closed"]);
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** Is this upload a CSV text file at all? (extension, declared type, and content) */
export function checkCsvFile(f: { fileName: string; contentType: string; data: Buffer }): string | null {
  if (f.data.length === 0) return "the file is empty";
  if (f.data.length > IMPORT_LIMIT_BYTES) return `the file is over ${IMPORT_LIMIT_BYTES} bytes`;
  if (!/\.csv$/i.test(f.fileName)) return "the file name must end in .csv";
  if (!["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"].includes(f.contentType.split(";")[0]!.trim())) return `files of type ${f.contentType} are not accepted`;
  const head = f.data.subarray(0, 8).toString("latin1");
  if (head.startsWith("PK\u0003\u0004") || head.startsWith("%PDF") || head.startsWith("\u00d0\u00cf\u0011\u00e0")) return "the file is not CSV text (it looks like a spreadsheet, archive or PDF)";
  if (f.data.includes(0)) return "the file contains binary data";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(f.data);
  } catch {
    return "the file is not UTF-8 text";
  }
  return null;
}

/** "1234.5" -> 123450 paise; refuses anything that is not a plain amount. */
export function toPaise(text: string): number | null {
  const t = text.trim();
  const m = /^(-?)(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const v = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0") || "0");
  return m[1] === "-" ? -v : v;
}

function toIso(text: string): string | null {
  const t = text.trim();
  const shop = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{2})(\d{2})$/.exec(t); // Shopify export: 2026-11-16 10:15:00 +0530
  const d = shop ? new Date(`${shop[1]}T${shop[2]}${shop[3]}:${shop[4]}`) : /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(t) ? new Date(t) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
}

const idPart = (s: string) => s.trim().replace(/^#/, "").replace(/[^A-Za-z0-9-]/g, "-").slice(0, 60);

export const ORDER_COLUMNS = ["Name", "Created at", "Financial Status", "Payment Method", "Subtotal", "Discount Amount", "Shipping", "Total", "Refunded Amount", "Shipping Zip", "Lineitem sku", "Lineitem quantity", "Lineitem price"] as const;
export const ORDER_OPTIONAL = ["Customer ID", "Notes", "Tags", "Cancelled at"] as const;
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
};

/** Parse an orders export. One row per line item; an order's own fields must agree on every row. */
export function importOrders(clientId: string, text: string, timeZone = "UTC"): ImportedOrders {
  const rows = parseCsv(text);
  const col = header(rows, ORDER_COLUMNS, ORDER_OPTIONAL);
  const get = (r: string[], c: string) => (col.has(c) ? (r[col.get(c)!] ?? "").trim() : "");
  const problems: string[] = [];
  const orders = new Map<string, Order>();
  rows.slice(1).forEach((r, i) => {
    const line = i + 2;
    const need = (c: string) => {
      const v = get(r, c);
      if (v === "") problems.push(`row ${line}: "${c}" is empty`);
      return v;
    };
    const money = (c: string) => {
      const v = need(c);
      if (v === "") return 0;
      const p = toPaise(v);
      if (p === null) problems.push(`row ${line}: "${c}" is not an amount (${v.slice(0, 20)})`);
      return p ?? 0;
    };
    const name = need("Name");
    const createdAt = toIso(need("Created at"));
    if (createdAt === null && get(r, "Created at") !== "") problems.push(`row ${line}: "Created at" is not a date and time`);
    const status = need("Financial Status").toLowerCase().replace(/ /g, "_");
    if (status && !["paid", "pending", "refunded", "partially_refunded", "voided"].includes(status)) problems.push(`row ${line}: unknown financial status`);
    const method = need("Payment Method").toLowerCase();
    const pin = need("Shipping Zip");
    if (pin && !/^\d{6}$/.test(pin)) problems.push(`row ${line}: "Shipping Zip" is not a 6-digit pincode`);
    const qty = need("Lineitem quantity");
    if (qty && !/^[1-9]\d{0,4}$/.test(qty)) problems.push(`row ${line}: "Lineitem quantity" is not a whole number`);
    const sku = need("Lineitem sku");
    const fields = {
      subtotal: money("Subtotal"), discount: money("Discount Amount"), shipping: money("Shipping"), total: money("Total"), refunded: money("Refunded Amount"),
      price: money("Lineitem price"),
    };
    if (!name || !createdAt || problems.some((p) => p.startsWith(`row ${line}:`))) return;
    const id = `ord_${clientId}-${idPart(name)}`;
    const customer = get(r, "Customer ID");
    const order: Order = {
      id,
      createdAt,
      customerId: customer ? `cust_${clientId}-${idPart(customer)}` : null,
      lineItems: [],
      subtotal: fields.subtotal,
      discount: fields.discount,
      shipping: fields.shipping,
      total: fields.total,
      currency: "INR",
      paymentMethod: /cod|cash on delivery/.test(method) ? "cod" : "prepaid",
      financialStatus: status as Order["financialStatus"],
      refundedAmount: fields.refunded,
      cancelled: get(r, "Cancelled at") !== "",
      pincode: pin,
      note: get(r, "Notes").slice(0, 4000),
      tags: get(r, "Tags") ? get(r, "Tags").split(",").map((t) => t.trim().slice(0, 100)).filter(Boolean) : [],
    };
    const prev = orders.get(id);
    if (prev) {
      const same = ["createdAt", "subtotal", "discount", "shipping", "total", "refundedAmount", "paymentMethod", "financialStatus", "pincode"] as const;
      const diff = same.filter((k) => prev[k] !== order[k]);
      if (diff.length) problems.push(`row ${line}: order ${name} repeats with different ${diff.join(", ")}`);
    } else orders.set(id, order);
    orders.get(id)!.lineItems.push({ productId: `prod_${clientId}-${idPart(sku)}`, quantity: Number(qty), unitPrice: fields.price });
  });
  for (const o of orders.values()) {
    const items = o.lineItems.reduce((s, l) => s + l.quantity * l.unitPrice, 0);
    if (items !== o.subtotal) problems.push(`order ${o.id.split("-").slice(1).join("-")}: line items add up to ${items} paise but Subtotal is ${o.subtotal}`);
    if (o.subtotal - o.discount + o.shipping !== o.total) problems.push(`order ${o.id.split("-").slice(1).join("-")}: Subtotal - Discount + Shipping is not Total`);
    if (o.refundedAmount > o.total) problems.push(`order ${o.id.split("-").slice(1).join("-")}: refunded more than its total`);
    const parsed = Order.safeParse(o);
    if (!parsed.success) problems.push(`order ${o.id}: ${parsed.error.issues[0]?.path.join(".")} ${parsed.error.issues[0]?.message}`);
  }
  if (problems.length) throw new ImportError(problems);
  const list = [...orders.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  // Review C7: the range is in the client's local days.
  const days = list.map((o) => localDayOf(o.createdAt, timeZone));
  return { source: SOURCE_LABEL, kind: "orders", range: { from: days[0]!, to: days.at(-1)! }, orders: list, rowCount: rows.length - 1, sha256: createHash("sha256").update(text).digest("hex") };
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
    if (order && /^\d{4}-\d{2}-\d{2}$/.test(date) && paise !== null && paise >= 0) out.push({ orderId: `ord_${clientId}-${idPart(order)}`, date, refund: paise, reason: get(r, "Reason").slice(0, 1000) });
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
