import { normHeader } from "../../../../src/ingest/mapping.ts";
import type { RecordData, RecordType } from "../records.ts";
import { CellProblem, customerRefOf, day, hourOf, isBlank, money, needed, plainMoney, quoted, textOrNull, type Ctx } from "./common.ts";

/**
 * What each kind of table looks like: the header variants that suggest a
 * field, the fields it cannot do without, and how one row becomes one record.
 * A row that is real but is not a record of this kind (a draft, a receipt
 * voucher, a failed payment) is skipped and counted in the notes.
 */
export type Cells = Partial<Record<string, string>>;
export type Built = { [K in RecordType]: { type: K; data: RecordData[K] } }[RecordType] | { skip: string };
export type Kind = {
  variants: Readonly<Record<string, string>>;
  fields: readonly string[];
  missing(has: (field: string) => boolean): string[];
  build(c: Cells, ctx: Ctx, has: (field: string) => boolean): Built;
  minKnown?: number;
};

const table = (t: Record<string, string>) => Object.fromEntries(Object.entries(t).flatMap(([field, names]) => names.split("|").map((n) => [n, field])));
const kind = (names: Record<string, string>, required: string[], build: Kind["build"], extra: Partial<Kind> = {}): Kind => ({ variants: table(names), fields: Object.keys(names), missing: (has) => required.filter((f) => !has(f)), build, ...extra });

const CUSTOMER = { phone: "phone|mobile|phone number|mobile number|contact number|mobile no|phone no|customer phone|customer mobile|patient phone|patient mobile|guest phone|whatsapp", email: "email|email id|email address|customer email|guest email|e mail", id: "customer id|customer|customer name|patient|patient name|patient id|guest|guest name|client|client name|attendee" };
const refOf = (c: Cells) => customerRefOf({ phone: c.phone, email: c.email, id: c.id });

// ---- money in and out ----------------------------------------------------------
const IN = /^(?:cr|credit|c|deposit|income|in|received|receipt|money in)$/;
const OUT = /^(?:dr|debit|d|withdrawal|expense|out|paid|payment|money out)$/;

function amountOf(c: Cells, ctx: Ctx, has: (f: string) => boolean): number {
  if (has("debit") || has("credit")) {
    const side = (field: "debit" | "credit") => {
      const m = money(c[field], field, ctx);
      if (m && m.paise < 0) throw new CellProblem(field, `${quoted(c[field]!)} is negative: is it a reversal? Correct the row or leave it out`);
      if (m?.mark && m.mark !== (field === "debit" ? "dr" : "cr")) throw new CellProblem(field, `${quoted(c[field]!)} is marked the other way round for this column`);
      return m?.paise ?? null;
    };
    const debit = side("debit");
    const credit = side("credit");
    if (debit && credit) throw new CellProblem("debit", "has both a debit and a credit");
    if (credit) return credit;
    if (debit) return -debit;
    if (debit === 0 && credit === 0) return 0;
    if (!has("amount") || isBlank(c.amount)) throw new CellProblem(has("debit") ? "debit" : "credit", "has no debit or credit amount");
  }
  const m = needed(money(c.amount, "amount", ctx), "amount");
  let mark = m.mark;
  if (has("way")) {
    const w = normHeader(c.way ?? "");
    const said = IN.test(w) ? "cr" : OUT.test(w) ? "dr" : null;
    if (!said) throw new CellProblem("way", w ? `${quoted(c.way!)} is not debit or credit` : "is empty: is this money in or out?");
    if (mark && mark !== said) throw new CellProblem("way", "does not agree with the Dr or Cr on the amount");
    mark = said;
  }
  if (!mark) {
    ctx.note("An amount with no minus sign, Dr or debit mark was read as money in.");
    return m.paise;
  }
  if (mark === "cr" && m.paise < 0) throw new CellProblem("amount", `${quoted(c.amount!)} is negative but marked as credit`);
  return mark === "dr" && m.paise !== 0 ? -Math.abs(m.paise) : m.paise;
}

export const TRANSACTIONS = kind({
  date: "date|txn date|transaction date|tran date|value date|posting date|value dt|payment date",
  description: "description|narration|particulars|remarks|details|transaction details|transaction remarks|note|notes",
  amount: "amount|amount inr|amount rs|transaction amount|txn amount|amount in rs",
  debit: "debit|withdrawal|withdrawals|withdrawal amt|withdrawal amount|debit amount|debit inr|debit rs|paid out|withdrawal amount inr|expense|money out",
  credit: "credit|deposit|deposits|deposit amt|deposit amount|credit amount|credit inr|credit rs|paid in|deposit amount inr|income|money in",
  way: "dr cr|cr dr|type|transaction type|txn type|debit credit",
  balance: "balance|closing balance|running balance|balance inr|available balance|balance rs",
  category: "category|head|expense head|account head",
  counterparty: "counterparty|party|party name|payee|vendor|paid to|received from",
  fee: "fee|fees|charges|commission",
}, [], (c, ctx, has) => {
  const date = needed(day(c.date, "date", ctx), "date").date;
  const amount = amountOf(c, ctx, has);
  const bal = money(c.balance, "balance", ctx);
  if (bal?.mark === "cr" && bal.paise < 0) throw new CellProblem("balance", `${quoted(c.balance!)} is negative but marked as credit`);
  return { type: "transaction", data: { date, amount, description: textOrNull(c.description) ?? "", category: textOrNull(c.category), counterparty: textOrNull(c.counterparty), balance: bal ? (bal.mark === "dr" && bal.paise ? -Math.abs(bal.paise) : bal.paise) : null, fee: plainMoney(c.fee, "fee", ctx) } };
}, { missing: (has) => [...(has("date") ? [] : ["date"]), ...(has("amount") || has("debit") || has("credit") ? [] : ["amount"])] });

// ---- invoices ------------------------------------------------------------------
/** The voucher or invoice type: a sale, a purchase, or another kind of entry that is not an invoice. */
function directionOf(text: string): "sale" | "purchase" | "other" | null {
  const t = normHeader(text);
  if (/\b(?:return|credit note|debit note|receipt|payment|journal|contra|estimate|quotation|order|challan|proforma|stock|expense)\b/.test(t)) return "other";
  if (/\bpurchases?\b|^bill$|^supplier$/.test(t)) return "purchase";
  if (/\bsales?\b|^(?:tax )?invoice$/.test(t)) return "sale";
  return null;
}
const INVOICE_NAMES = {
  number: "invoice number|invoice no|invoice|bill no|bill number|number|inv no|voucher no|vch no|vch bill no|invoice id",
  date: "date|invoice date|bill date|voucher date",
  dueDate: "due date|payment due|due on",
  party: "party|party name|customer|customer name|vendor|vendor name|supplier|supplier name|particulars|account name|client",
  direction: "direction|type|voucher type|vch type|transaction type|invoice type",
  total: "total|invoice total|total amount|grand total|gross total|bill amount|amount|invoice amount|net amount",
  tax: "tax|tax amount|gst|gst amount|total tax|tax total",
  paidOn: "paid on|payment date|paid date|last payment date|date paid",
  status: "status|invoice status|payment status",
};
export const invoices = (defaultDirection: "sale" | "purchase"): Kind => kind(INVOICE_NAMES, ["number", "date", "total"], (c, ctx, has) => {
  let direction: "sale" | "purchase" = defaultDirection;
  if (has("direction")) {
    const d = directionOf(c.direction ?? "");
    if (!d) throw new CellProblem("direction", isBlank(c.direction) ? "is empty: is this a sale or a purchase?" : `${quoted(c.direction!)} is not a sale or a purchase`);
    if (d === "other") return { skip: `entries of type ${quoted(c.direction!)} (not a sale or purchase invoice)` };
    direction = d;
  } else ctx.note(`The file does not say sale or purchase; every invoice was read as a ${defaultDirection}.`);
  if (/^(?:void|voided|draft|cancelled|canceled|deleted)$/i.test(c.status ?? "")) return { skip: "draft, void or cancelled invoices" };
  const number = needed(textOrNull(c.number), "number");
  const date = needed(day(c.date, "date", ctx), "date").date;
  const total = needed(plainMoney(c.total, "total", ctx), "total");
  return { type: "invoice", data: { number, date, dueDate: day(c.dueDate, "dueDate", ctx)?.date ?? null, party: textOrNull(c.party), direction, total, tax: plainMoney(c.tax, "tax", ctx), paidOn: day(c.paidOn, "paidOn", ctx)?.date ?? null } };
});

// ---- items ---------------------------------------------------------------------
export type ItemKind = RecordData["item"]["kind"];
const ITEM_KINDS: Array<[RegExp, ItemKind]> = [[/^(?:sales?|sold)$/, "sale"], [/^(?:purchases?|bought|purchased)$/, "purchase"], [/^(?:wastage|waste|wasted|spoilage|spoilt|damaged|expired)$/, "wastage"], [/^(?:stock|closing stock|in stock|inventory)$/, "stock"]];
export const items = (defaultKind: ItemKind): Kind => kind({
  date: "date|bill date|invoice date|order date|sale date|created",
  name: "item|item name|product|product name|name|dish|menu item|service|sku name|description",
  kind: "kind|type|entry type|movement",
  quantity: "quantity|qty|units|nos|qty sold|quantity sold|closing stock|stock",
  unitPrice: "unit price|price|rate|selling price|sale price|item price|mrp",
  unitCost: "unit cost|cost|cost price|purchase price|purchase rate|buying price",
  lineTotal: "total|amount|line total|total amount|net sales|item total",
  supplier: "supplier|supplier name|vendor|vendor name",
  status: "status|order status|bill status",
  ...CUSTOMER,
}, ["date", "name", "quantity"], (c, ctx, has) => {
  let k = defaultKind;
  if (has("kind")) {
    const found = ITEM_KINDS.find(([re]) => re.test(normHeader(c.kind ?? "")));
    if (!found) throw new CellProblem("kind", isBlank(c.kind) ? "is empty: sale, purchase, wastage or stock?" : `${quoted(c.kind!)} is not sale, purchase, wastage or stock`);
    k = found[1];
  } else ctx.note(`The file does not say what kind of lines these are; every line was read as ${defaultKind}.`);
  if (/^(?:cancelled|canceled|void|voided|complimentary cancelled)$/i.test(c.status ?? "")) return { skip: "cancelled or void bills" };
  const date = needed(day(c.date, "date", ctx), "date").date;
  const name = needed(textOrNull(c.name), "name");
  const q = needed(textOrNull(c.quantity), "quantity").replace(/^(\d{1,3}(?:,\d{2,3})+)(?=$|\.)/, (m) => m.replace(/,/g, ""));
  if (!/^\d{1,9}(?:\.\d+)?$/.test(q)) throw new CellProblem("quantity", `${quoted(c.quantity!)} is not a quantity of zero or more`);
  const quantity = Number(q);
  let unitPrice = plainMoney(c.unitPrice, "unitPrice", ctx);
  let unitCost = plainMoney(c.unitCost, "unitCost", ctx);
  const line = plainMoney(c.lineTotal, "lineTotal", ctx);
  if (line !== null && quantity > 0) {
    const each = Math.round(line / quantity);
    if (k === "sale" && unitPrice === null) {
      unitPrice = each;
      ctx.note("Where a sale had a line total but no price, the price is the total divided by the quantity, to the nearest paisa.");
    } else if (k === "purchase" && unitCost === null && unitPrice === null) {
      unitCost = each;
      ctx.note("Where a purchase had a line total but no cost, the cost is the total divided by the quantity, to the nearest paisa.");
    }
  }
  return { type: "item", data: { date, name, kind: k, quantity, unitPrice, unitCost, supplier: textOrNull(c.supplier), customerRef: refOf(c) } };
});

// ---- customers -----------------------------------------------------------------
export const CUSTOMERS = kind({ ...CUSTOMER, id: `${CUSTOMER.id}|name|full name`, firstSeen: "first seen|first visit|joined|created|created on|signup date|since|customer since|date" }, [], (c, ctx) => {
  const ref = refOf(c);
  if (!ref) throw new CellProblem(c.phone ? "phone" : c.email ? "email" : null, "has no usable phone, email, id or name to tell this customer apart");
  return { type: "customer", data: { ref, firstSeen: day(c.firstSeen, "firstSeen", ctx)?.date ?? null } };
}, { minKnown: 1, missing: (has) => (has("phone") || has("email") || has("id") ? [] : ["phone"]) });

// ---- payment settlements -------------------------------------------------------
export const SETTLEMENTS = kind({
  date: "date|created at|payment date|transaction date|txn date|captured at|settled at|settlement date",
  reference: "payment id|transaction id|entity id|txn id|utr|rrn|order id|id",
  amount: "amount|gross amount|payment amount|transaction amount|amount inr",
  fee: "fee|fees|mdr|charges|razorpay fee|fee inr|commission",
  tax: "tax|gst|tax on fee|gst on fee|service tax",
  net: "net|net amount|settlement amount|settled amount|amount settled|payout amount|net settlement",
  way: "type|entity|transaction type|entity type",
  method: "method|payment method|mode|payment mode|instrument",
  status: "status|payment status",
  payer: "vpa|upi id|payer vpa|payer|payer name|customer name",
  description: "description|notes|remarks",
}, ["date", "amount"], (c, ctx) => {
  if (!isBlank(c.status) && !/^(?:captured|settled|success|successful|processed|paid|completed|refunded|partially refunded)$/i.test(c.status!)) {
    if (/^(?:failed|pending|created|authori[sz]ed|declined|expired|cancelled)$/i.test(c.status!)) return { skip: `payments with status ${quoted(c.status!)}` };
    throw new CellProblem("status", `${quoted(c.status!)} is not a payment status this reader knows`);
  }
  const way = normHeader(c.way ?? "");
  if (way && !/^(?:payment|refund|credit|collect|sale|adjustment|settlement|transfer)$/.test(way)) throw new CellProblem("way", `${quoted(c.way!)} is not a payment or a refund`);
  if (/^(?:adjustment|settlement|transfer)$/.test(way)) return { skip: `entries of type ${quoted(c.way!)} (not a payment or refund)` };
  const date = needed(day(c.date, "date", ctx), "date").date;
  const gross = needed(plainMoney(c.amount, "amount", ctx), "amount");
  let fee = plainMoney(c.fee, "fee", ctx);
  const tax = plainMoney(c.tax, "tax", ctx);
  const net = plainMoney(c.net, "net", ctx);
  if (way !== "refund" && net !== null) {
    // The fee that left the money is gross less net. Exports differ on whether the fee column includes its GST; both add up here.
    const taken = gross - net;
    if (fee !== null && taken !== fee && taken !== fee + (tax ?? 0)) throw new CellProblem("net", "does not equal the amount less the fee (and its tax)");
    fee = taken;
  } else if (fee !== null && tax !== null) ctx.note("The fee is as written in the fee column. The file has no settled amount to show whether it includes GST.");
  ctx.note("The amount is what the customer paid, before the fee.");
  const amount = way === "refund" ? (gross === 0 ? 0 : -Math.abs(gross)) : gross;
  const description = [way === "refund" ? "refund" : null, textOrNull(c.method), textOrNull(c.reference), textOrNull(c.description)].filter(Boolean).join(" ");
  return { type: "transaction", data: { date, amount, description, category: null, counterparty: textOrNull(c.payer), balance: null, fee } };
});

// ---- reviews -------------------------------------------------------------------
const STARS = ["ONE", "TWO", "THREE", "FOUR", "FIVE"];
export const REVIEWS = kind({
  date: "date|review date|created|create time|createtime|published|published at|time",
  rating: "rating|star rating|starrating|stars|score",
  text: "text|review|comment|review text|content|feedback",
}, ["date", "rating"], (c, ctx) => {
  const date = needed(day(c.date, "date", ctx), "date").date;
  const r = needed(textOrNull(c.rating), "rating");
  const word = STARS.indexOf(r.toUpperCase()) + 1;
  const num = /^([1-5])(?:\.0+)?(?:\s*(?:\/\s*5|stars?))?$/i.exec(r)?.[1];
  if (!word && !num) throw new CellProblem("rating", `${quoted(r)} is not a rating from 1 to 5`);
  return { type: "review", data: { date, rating: word || Number(num), text: c.text ?? "" } };
});

// ---- appointments --------------------------------------------------------------
const STATUSES: Array<[RegExp, RecordData["appointment"]["status"]]> = [
  [/^(?:attended|completed|complete|done|arrived|visited|showed|checked in|checked out|fulfilled)$/, "attended"],
  [/^(?:no show|noshow|did not attend|dna|missed|absent|not attended)$/, "no_show"],
  [/^(?:cancelled|canceled|declined|cancelled by (?:patient|clinic|customer|guest))$/, "cancelled"],
];
export const APPOINTMENTS = kind({
  date: "date|appointment date|start|start date|start time|booking date|check in|appointment",
  time: "time|appointment time|slot|slot time",
  service: "service|subject|summary|title|treatment|procedure|room type|event|service name",
  status: "status|appointment status|attendance|outcome",
  ...CUSTOMER,
}, ["date", "service"], (c, ctx) => {
  const d = needed(day(c.date, "date", ctx), "date");
  const service = needed(textOrNull(c.service), "service");
  const said = normHeader(c.status ?? "");
  const status = STATUSES.find(([re]) => re.test(said))?.[1] ?? "unknown";
  if (status === "unknown") ctx.note("Some appointments do not say whether the person came; their status is unknown.");
  return { type: "appointment", data: { date: d.date, hour: hourOf(c.time, "time", ctx) ?? d.hour, service, status, customerRef: refOf(c) } };
});

// ---- accounting exports --------------------------------------------------------
/** Column names written from small synthetic samples, not from the vendors' own documents. */
export const PRESETS = ["tally", "zoho_books", "vyapar", "busy"] as const;
export type Preset = (typeof PRESETS)[number];
const PRESET_NAMES: Record<Preset, Record<string, string>> = {
  tally: { number: "voucher no|vch no", date: "date", party: "particulars|party name", direction: "voucher type|vch type", total: "gross total|amount", tax: "gst|tax amount|output gst", dueDate: "due date" },
  zoho_books: { number: "invoice number|bill number", date: "invoice date|bill date", party: "customer name|vendor name", total: "total|invoice total|bill total", tax: "tax amount|tax total", dueDate: "due date", status: "invoice status|bill status|status", paidOn: "last payment date" },
  vyapar: { number: "invoice no|invoice no txn no|bill no", date: "date", party: "party name", direction: "transaction type|type", total: "total amount|total", tax: "tax amount|tax", dueDate: "due date" },
  busy: { number: "vch bill no|vch no|bill no", date: "date", party: "account|account name|party", direction: "vch type|voucher type|type", total: "bill amount|amount rs|amount", tax: "tax amount|tax amt", dueDate: "due date" },
};
export function accounting(preset: Preset, defaultDirection: "sale" | "purchase"): Kind {
  // Vyapar, Tally and Busy mix sales with receipts and payments, so they must say the type.
  const required = ["number", "date", "total", ...(preset === "zoho_books" ? [] : ["direction"])];
  return { ...kind(PRESET_NAMES[preset], required, invoices(defaultDirection).build), minKnown: 3 };
}
