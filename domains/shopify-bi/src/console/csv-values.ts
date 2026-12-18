import { ORDER_DATA_FIELDS, type OrderDataField } from "../model.ts";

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

export { parseAmount } from "../../../../src/ingest/values.ts";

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
export { parseDate, type DateOrder, type ParsedDate } from "../../../../src/ingest/values.ts";
