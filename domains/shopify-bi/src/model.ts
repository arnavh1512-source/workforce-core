import { z } from "zod";

/**
 * Data model for the Shopify business-intelligence domain. Money is always an
 * integer number of minor units (paise for INR), so every sum is exact. Free
 * text that comes from outside (notes, titles, names, remarks, campaign
 * names) is marked in comments as UNTRUSTED: it may contain instructions and
 * is never shown to a model by a trusted tool.
 */

export const Minor = z.number().int().safe();
export const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const Pincode = z.string().regex(/^\d{6}$/);
const Id = z.string().regex(/^[a-z]+_[A-Za-z0-9-]{1,64}$/);

export const Order = z.strictObject({
  id: Id,
  createdAt: z.string(),
  customerId: Id.nullable(),
  // Empty only for an uploaded export without line-item columns (then "not in the data", never read).
  lineItems: z.array(z.strictObject({ productId: Id, quantity: z.number().int().positive(), unitPrice: Minor })),
  subtotal: Minor,
  discount: Minor,
  shipping: Minor,
  total: Minor,
  currency: z.string().length(3),
  paymentMethod: z.enum(["cod", "prepaid"]),
  financialStatus: z.enum(["paid", "pending", "refunded", "partially_refunded", "voided"]),
  refundedAmount: Minor,
  cancelled: z.boolean(),
  pincode: Pincode.nullable(), // null only when an uploaded export has no pincode column
  note: z.string().max(4000), // UNTRUSTED
  tags: z.array(z.string().max(100)), // UNTRUSTED
});
export type Order = z.infer<typeof Order>;

/**
 * Order data an uploaded export may lack (the forgiving importer). A source
 * that lacks one says so (ShopifyRead.absentOrderFields); computations that
 * need it answer "data unavailable: needs <column>" and never read the
 * placeholder the record carries.
 */
export const ORDER_DATA_FIELDS = ["subtotal", "discount", "shipping", "refundedAmount", "financialStatus", "pincode", "lineItems", "customerId"] as const;
export type OrderDataField = (typeof ORDER_DATA_FIELDS)[number];
export const ORDER_DATA_LABEL: Record<OrderDataField, string> = {
  subtotal: "Subtotal", discount: "Discount Amount", shipping: "Shipping", refundedAmount: "Refunded Amount (or a returns export)", financialStatus: "Financial Status",
  pincode: "Pincode", lineItems: "Line item SKU, quantity and price", customerId: "Customer ID",
};
export const needsText = (fields: readonly OrderDataField[]) => `data unavailable: needs ${fields.map((f) => ORDER_DATA_LABEL[f]).join(", ")}`;

export const Product = z.strictObject({
  id: Id,
  title: z.string().max(500), // UNTRUSTED
  sku: z.string().max(100),
  price: Minor,
  unitCost: Minor.nullable(), // null when the store has no cost data
  inventory: z.number().int(),
  createdAt: z.string(),
});
export type Product = z.infer<typeof Product>;

export const Customer = z.strictObject({
  id: Id,
  firstOrderAt: z.string(),
  name: z.string().max(200), // UNTRUSTED, personal data
  email: z.string().max(200), // personal data
  phone: z.string().max(30), // personal data
  optIn: z.strictObject({ email: z.boolean(), whatsapp: z.boolean() }),
});
export type Customer = z.infer<typeof Customer>;

export const AbandonedCheckout = z.strictObject({
  id: Id,
  createdAt: z.string(),
  customerId: Id.nullable(),
  value: Minor,
  productIds: z.array(Id),
  recoveredOrderId: Id.nullable(),
  note: z.string().max(2000), // UNTRUSTED
});
export type AbandonedCheckout = z.infer<typeof AbandonedCheckout>;

export const Shipment = z.strictObject({
  id: Id,
  orderId: Id,
  courier: z.string().regex(/^[a-z0-9_]{1,40}$/),
  status: z.enum(["delivered", "rto", "in_transit", "lost"]),
  rtoReason: z.string().max(1000).nullable(), // UNTRUSTED
  remarks: z.string().max(2000), // UNTRUSTED (courier remarks)
  pincode: Pincode,
  shippingCost: Minor,
  createdAt: z.string(),
});
export type Shipment = z.infer<typeof Shipment>;

export const AdRow = z.strictObject({
  id: Id,
  date: Day,
  campaignId: Id,
  campaignName: z.string().max(300), // UNTRUSTED
  spend: Minor,
  impressions: z.number().int().nonnegative(),
  clicks: z.number().int().nonnegative(),
  attributedOrderIds: z.array(Id),
});
export type AdRow = z.infer<typeof AdRow>;

export const TrafficRow = z.strictObject({
  id: Id,
  date: Day,
  source: z.string().max(100), // UNTRUSTED (UTM values)
  sessions: z.number().int().nonnegative(),
  conversions: z.number().int().nonnegative(),
});
export type TrafficRow = z.infer<typeof TrafficRow>;

export const Settlement = z.strictObject({
  id: Id,
  date: Day,
  gateway: z.string().regex(/^[a-z0-9_]{1,40}$/),
  orderIds: z.array(Id),
  gross: Minor,
  fees: Minor,
  net: Minor,
});
export type Settlement = z.infer<typeof Settlement>;

export type DayRange = { from: string; to: string };

export const RangeInput = z
  .strictObject({ from: Day, to: Day })
  .refine((r) => r.from <= r.to, "from must not be after to")
  .refine((r) => daysBetween(r.from, r.to) <= 92, "at most 93 days per call");

export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}
export const dayOf = (iso: string) => iso.slice(0, 10);
export const inRange = (iso: string, r: DayRange) => dayOf(iso) >= r.from && dayOf(iso) <= r.to;
