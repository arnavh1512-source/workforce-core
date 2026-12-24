import { z } from "zod";
import { csv, day, fromSmallest } from "./csv.ts";
import { ToolError, type Reading, type Tool, type ToolData } from "./types.ts";

/** Reads payments, refunds and bank payouts from Razorpay. Only GET, never a change. */
const MAX = 20_000, PAGE = 100, DAYS = 180;

const whole = z.number().int();
// Only these fields are kept: email, phone, UPI id, card and notes are dropped here.
const Payment = z.object({
  id: z.string(), amount: whole, currency: z.string(), status: z.string(), method: z.string().nullish(), captured: z.boolean(),
  refund_status: z.string().nullish(), amount_refunded: whole.nullish(), fee: whole.nullish(), tax: whole.nullish(), created_at: whole, order_id: z.string().nullish(),
});
const Refund = z.object({ id: z.string(), payment_id: z.string(), amount: whole, currency: z.string(), status: z.string(), created_at: whole });
const Settlement = z.object({ id: z.string(), amount: whole, status: z.string(), fees: whole.nullish(), tax: whole.nullish(), utr: z.string().nullish(), created_at: whole });

const date = (seconds: number) => day(seconds * 1000);
const amount = (n: number | null | undefined, currency: string) => (n === null || n === undefined ? "" : fromSmallest(n, currency));

async function read({ settings, secret, http, now }: Reading): Promise<ToolData> {
  const id = settings.key_id ?? "", key = secret.key_secret ?? "";
  if (!id || !key) throw new ToolError("settings");
  const authorization = `Basic ${Buffer.from(`${id}:${key}`).toString("base64")}`;
  // The end is fixed once, so that new payments do not push the pages along while we read.
  const to = Math.floor(now.getTime() / 1000), from = to - DAYS * 86_400;

  async function all<T>(path: string, item: z.ZodType<T>): Promise<{ rows: T[]; cut: boolean }> {
    const shape = z.object({ items: z.array(item) });
    const get = async (skip: number, count: number) => {
      const a = await http(`https://api.razorpay.com${path}`, { headers: { authorization }, query: { from: String(from), to: String(to), count: String(count), skip: String(skip) } });
      const r = shape.safeParse(a.json());
      if (!r.success) throw new ToolError("changed");
      return r.data.items;
    };
    const rows: T[] = [];
    while (rows.length < MAX) {
      const items = await get(rows.length, PAGE);
      rows.push(...items);
      if (items.length < PAGE) return { rows: rows.slice(0, MAX), cut: rows.length > MAX };
    }
    return { rows: rows.slice(0, MAX), cut: rows.length > MAX || (await get(MAX, 1)).length > 0 };
  }

  const payments = await all("/v1/payments", Payment);
  const refunds = await all("/v1/refunds", Refund);
  const settlements = await all("/v1/settlements/", Settlement);
  const oldest = payments.rows.reduce((a, p) => Math.min(a, p.created_at), to);

  return {
    files: [
      {
        name: "Razorpay payments.csv",
        data: csv(["Payment", "Date", "Status", "Method", "Amount", "Currency", "Captured", "Refund", "Refunded amount", "Fee with tax", "Tax in the fee", "Order"],
          payments.rows.map((p) => [p.id, date(p.created_at), p.status, p.method, amount(p.amount, p.currency), p.currency, p.captured ? "yes" : "no", p.refund_status,
            amount(p.amount_refunded, p.currency), amount(p.fee, p.currency), amount(p.tax, p.currency), p.order_id])),
      },
      { name: "Razorpay refunds.csv", data: csv(["Refund", "Payment", "Date", "Status", "Amount", "Currency"], refunds.rows.map((r) => [r.id, r.payment_id, date(r.created_at), r.status, amount(r.amount, r.currency), r.currency])) },
      {
        name: "Razorpay settlements.csv",
        // Razorpay names no currency here; its payouts are counted in hundredths.
        data: csv(["Settlement", "Date", "Status", "Amount", "Fees", "Tax", "Bank reference (UTR)"],
          settlements.rows.map((s) => [s.id, date(s.created_at), s.status, amount(s.amount, "INR"), amount(s.fees, "INR"), amount(s.tax, "INR"), s.utr])),
      },
    ],
    about: [
      `Payments, refunds and settlements from ${date(from)} to ${date(to)} (the last ${DAYS} days).`,
      "Money was received only for payments with status captured, or refunded (those were captured first). A refunded amount went back to the buyer.",
      "A failed payment is no money. Payments with status created or authorized are not money received either.",
      "A settlement is money Razorpay paid out to your bank. It is not a new sale, so do not add it to the payments.",
      "Razorpay gives no currency for settlements, so there is no currency column in that file.",
      ...(id.startsWith("rzp_test_") ? ["This was read with a test key: these are practice data, not real money."] : []),
      ...(payments.cut ? [`There were more than 20,000 payments. Only the newest are here. Payments are whole only after ${date(oldest)}.`] : []),
      ...(refunds.cut ? ["There were more than 20,000 refunds. Only the newest 20,000 are here."] : []),
      ...(settlements.cut ? ["There were more than 20,000 settlements. Only the newest 20,000 are here."] : []),
    ],
    complete: !payments.cut && !refunds.cut && !settlements.cut,
  };
}

export const razorpay: Tool = {
  id: "razorpay",
  name: "Razorpay",
  homes: ["finance"],
  gives: "Your payments, refunds and the money paid out to your bank, for the last 180 days.",
  steps: [
    "Sign in to your Razorpay Dashboard as the owner.",
    "Find the API keys page in the account settings.",
    "Make a key. Use live mode for real money (test mode only for trying out).",
    "Copy the key ID and the key secret here. Razorpay shows the secret only once.",
  ],
  warn: "As far as we know, Razorpay has no read-only key, so this key could do more than read. We only read. Keep it safe, and remove it in Razorpay if you stop using this.",
  fields: [
    { name: "key_id", label: "Key ID", secret: false, shape: /^rzp_(live|test)_[A-Za-z0-9]{8,40}$/, help: "Starts with rzp_live_ or rzp_test_." },
    { name: "key_secret", label: "Key secret", secret: true, shape: /^[A-Za-z0-9_-]{10,100}$/ },
  ],
  hosts: () => ["api.razorpay.com"],
  read,
};
