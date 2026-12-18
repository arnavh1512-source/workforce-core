import { ORDER_DATA_FIELDS, type OrderDataField } from "../model.ts";
import { fromLocal } from "../timezone.ts";

/**
 * The forgiving orders importer (ADR-0025, "Forgiving CSV import"): fields an
 * export column can be mapped to, header suggestions, and value parsers. A
 * suggestion is only ever pre-selected in the mapping form; nothing is applied
 * until the operator submits the mapping. Values that could be read two ways
 * are returned as questions, never decided here.
 */
export const ORDER_FIELDS = [
  "orderId", "createdAt", "total", "paymentMethod",
  "subtotal", "discount", "shipping", "refundedAmount", "financialStatus", "pincode", "sku", "quantity", "unitPrice", "customerId", "note", "tags", "cancelledAt",
] as const;
export type OrderField = (typeof ORDER_FIELDS)[number];
export const REQUIRED_FIELDS: readonly OrderField[] = ["orderId", "createdAt", "total", "paymentMethod"];

/** The column name shown for a field (in mapping forms and in "data unavailable: needs <column>"). */
export const FIELD_LABEL: Record<OrderField, string> = {
  orderId: "Order ID", createdAt: "Date", total: "Total", paymentMethod: "Payment Method",
  subtotal: "Subtotal", discount: "Discount Amount", shipping: "Shipping", refundedAmount: "Refunded Amount", financialStatus: "Financial Status",
  pincode: "Pincode", sku: "Line item SKU", quantity: "Line item quantity", unitPrice: "Line item price", customerId: "Customer ID", note: "Notes", tags: "Tags", cancelledAt: "Cancelled at",
};

/**
 * Data the computations read that an export may lack. "lineItems" exists
 * only when SKU, quantity and price are all mapped.
 */
export const DATA_FIELDS = ORDER_DATA_FIELDS;
export type DataField = OrderDataField;

export function presentDataFields(fields: readonly OrderField[]): DataField[] {
  const f = new Set(fields);
  return DATA_FIELDS.filter((d) => (d === "lineItems" ? f.has("sku") && f.has("quantity") && f.has("unitPrice") : f.has(d)));
}

const norm = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Exact Shopify export headers. */
const SHOPIFY: Record<string, OrderField> = {
  name: "orderId", "created at": "createdAt", total: "total", "payment method": "paymentMethod", subtotal: "subtotal", "discount amount": "discount", shipping: "shipping",
  "refunded amount": "refundedAmount", "financial status": "financialStatus", "shipping zip": "pincode", "lineitem sku": "sku", "lineitem quantity": "quantity",
  "lineitem price": "unitPrice", "customer id": "customerId", notes: "note", tags: "tags", "cancelled at": "cancelledAt",
};
/** Common name variants: suggestions only. */
const VARIANTS: Record<string, OrderField> = {
  "order no": "orderId", "order number": "orderId", "order id": "orderId", order: "orderId", "order name": "orderId",
  date: "createdAt", "order date": "createdAt", "created": "createdAt", "date time": "createdAt",
  amount: "total", "order total": "total", "total amount": "total", "grand total": "total",
  payment: "paymentMethod", "payment mode": "paymentMethod", "payment type": "paymentMethod", "payment gateway": "paymentMethod",
  pincode: "pincode", "pin code": "pincode", zip: "pincode", "zip code": "pincode", postcode: "pincode", "postal code": "pincode",
  discount: "discount", discounts: "discount", refund: "refundedAmount", refunded: "refundedAmount", "refund amount": "refundedAmount",
  status: "financialStatus", "payment status": "financialStatus", sku: "sku", quantity: "quantity", qty: "quantity", price: "unitPrice", "unit price": "unitPrice",
  customer: "customerId", "customer no": "customerId", note: "note", "order notes": "note",
};

/** A suggested field for a header, with why. Never applied by itself. */
export function suggestField(header: string): { field: OrderField; why: "shopify" | "variant" } | null {
  const n = norm(header);
  if (SHOPIFY[n]) return { field: SHOPIFY[n], why: "shopify" };
  if (VARIANTS[n]) return { field: VARIANTS[n], why: "variant" };
  return null;
}

/** The mapping exact Shopify headers give (for code paths with no operator, such as tests and the old format). */
export function shopifyMapping(headers: string[]): Array<OrderField | "ignore"> {
  const used = new Set<OrderField>();
  return headers.map((h) => {
    const f = SHOPIFY[norm(h)];
    if (!f || used.has(f)) return "ignore";
    used.add(f);
    return f;
  });
}

// ---- amounts -------------------------------------------------------------------
/** "₹1,50,000.50", "Rs. 1,500", "1500.5" -> paise. Anything else (European decimals, bad grouping, negatives) -> null. */
export function parseAmount(text: string): number | null {
  let t = text.trim().replace(/^(?:₹|rs\.?|inr)\s*/i, "").trim();
  if (t.includes(",")) {
    const western = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(t);
    const indian = /^\d{1,2}(?:,\d{2})*,\d{3}(?:\.\d{1,2})?$/.test(t);
    if (!western && !indian) return null;
    t = t.replace(/,/g, "");
  }
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

// ---- payment -------------------------------------------------------------------
const COD = new Set(["cod", "cash on delivery", "cash on delivery cod", "cash on delivery (cod)", "cashondelivery", "cash on delivary"]);
const PREPAID = new Set([
  "prepaid", "upi", "paid", "razorpay", "credit card", "debit card", "card", "net banking", "netbanking", "wallet", "paytm", "phonepe", "gpay", "google pay",
  "payu", "cashfree", "ccavenue", "stripe", "paypal", "shopify payments", "emi", "online",
]);
/** "cod", "prepaid", or null when the value is not one of the known names (the operator decides). */
export function parsePayment(text: string): "cod" | "prepaid" | null {
  const t = text.trim().toLowerCase().replace(/[_]+/g, " ").replace(/\s+/g, " ");
  if (COD.has(t) || COD.has(t.replace(/[()]/g, "").trim())) return "cod";
  if (PREPAID.has(t)) return "prepaid";
  return null;
}

// ---- dates ---------------------------------------------------------------------
const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
export type DateOrder = "dmy" | "mdy";
export type ParsedDate = { iso: string; order?: DateOrder } | { ambiguous: true } | { error: string };

function time(rest: string | undefined): { h: number; mi: number; s: number } | null {
  if (!rest) return { h: 0, mi: 0, s: 0 };
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(rest.trim());
  if (!m) return null;
  let h = Number(m[1]);
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[4].toLowerCase() === "pm" ? 12 : 0);
  }
  const mi = Number(m[2]);
  const s = Number(m[3] ?? "0");
  return h <= 23 && mi <= 59 && s <= 59 ? { h, mi, s } : null;
}
const validDay = (y: number, mo: number, d: number) => mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();

/**
 * Shopify ("2026-11-16 10:15:00 +0530"), ISO with a zone, YYYY-MM-DD, and Indian
 * formats: 16/11/2026, 16-11-2026, 16.11.2026, 16 Nov 2026, 16-Nov-2026, with an
 * optional time (10:15, 10:15:00, 3:30 PM). A time without a zone is the client's
 * local time. A numeric day/month that fits both orders is ambiguous unless the
 * operator chose the order.
 */
export function parseDate(text: string, timeZone: string, order?: DateOrder): ParsedDate {
  const t = text.trim();
  const shop = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}) ?([+-]\d{2}):?(\d{2})$/.exec(t);
  if (shop) {
    const d = new Date(`${shop[1]}T${shop[2]}${shop[3]}:${shop[4]}`);
    return Number.isNaN(d.getTime()) ? { error: "is not a date and time" } : { iso: d.toISOString() };
  }
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(t)) {
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? { error: "is not a date and time" } : { iso: d.toISOString() };
  }
  const local = (y: number, mo: number, d: number, rest?: string): ParsedDate => {
    const tm = time(rest);
    if (!tm || !validDay(y, mo, d)) return { error: "is not a date and time" };
    return { iso: fromLocal(y, mo, d, tm.h, tm.mi, tm.s, timeZone) };
  };
  const ymd = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](.+))?$/.exec(t);
  if (ymd) return local(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), ymd[4]);
  const named = /^(\d{1,2})[ -]([A-Za-z]{3,9})[ ,-]+(\d{4})(?:[ ,]+(.+))?$/.exec(t);
  if (named) {
    const mo = MONTHS[named[2]!.toLowerCase().slice(0, named[2]!.toLowerCase().startsWith("sept") ? 4 : 3)];
    return mo ? local(Number(named[3]), mo, Number(named[1]), named[4]) : { error: "is not a date and time" };
  }
  const num = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[ ,]+(.+))?$/.exec(t);
  if (num) {
    const a = Number(num[1]);
    const b = Number(num[3]);
    const y = Number(num[4]);
    const fitsDmy = validDay(y, b, a);
    const fitsMdy = validDay(y, a, b);
    if (!fitsDmy && !fitsMdy) return { error: "is not a date and time" };
    if (order === "dmy") return fitsDmy ? local(y, b, a, num[5]) : { error: "is not a day/month/year date" };
    if (order === "mdy") return fitsMdy ? local(y, a, b, num[5]) : { error: "is not a month/day/year date" };
    if (fitsDmy && fitsMdy && a !== b) return { ambiguous: true };
    if (fitsDmy && fitsMdy) return local(y, b, a, num[5]); // day equals month: the same date either way
    const r = fitsDmy ? local(y, b, a, num[5]) : local(y, a, b, num[5]);
    return "iso" in r ? { ...r, order: fitsDmy ? "dmy" : "mdy" } : r;
  }
  return { error: "is not a date and time" };
}
