/** Made-up payment records in Razorpay's shape, recorded for the tests (ADR-0049). No account, person or payment is real. */
export const T0 = 1_780_000_000;
const rec = (id: string, amount: unknown, status: string, hours: number, extra: Record<string, unknown> = {}, reference: unknown = "ref-acme") =>
  ({ id, entity: "payment", amount, currency: "INR", status, amount_refunded: 0, created_at: T0 + hours * 3600, notes: { reference }, email: "payer@example.test", contact: "+919999999999", ...extra });

export const FIRST = [
  rec("pay_t_captured", 500_000, "captured", 1),
  rec("pay_t_partial", 300_000, "captured", 2, { amount_refunded: 50_000 }),
  rec("pay_t_full", 200_000, "refunded", 3, { amount_refunded: 200_000 }),
  rec("pay_t_failed", 900_000, "failed", 4),
  rec("pay_t_open", 100_000, "created", 5),
  rec("pay_t_nobody", 70_000, "captured", 6, {}, "ref-unknown"),
  rec("pay_t_noref", 60_000, "captured", 7, { notes: [] }),
  rec("pay_t_beta", 40_000, "captured", 8, {}, "ref-beta"),
];
export const BAD = [
  rec("pay_b_float", 100.5, "captured", 9),
  rec("pay_b_text", "1000", "captured", 9),
  rec("pay_b_zero", 0, "captured", 9),
  rec("pay_b_usd", 1000, "captured", 9, { currency: "USD" }),
  rec("pay_b_over", 1000, "captured", 9, { amount_refunded: 2000 }),
  rec("pay_b_status", 1000, "paid", 9),
  rec("pay_b_failed_refund", 1000, "failed", 9, { amount_refunded: 10 }),
  null,
];
