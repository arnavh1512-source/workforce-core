import type { Pool } from "pg";
import type { WorkspaceStore } from "../workspace/store.ts";
import { shareText } from "./mask.ts";
import { decide, dashboard, makeReview, setPlan } from "./owner.ts";
import { FakePaymentReader, syncPayments } from "./payments.ts";

/** Made-up feedback and payments for the demo company. Every name, number and amount is invented. */
export async function seedDemoFeedback(store: WorkspaceStore, session: string, owner: Pool, company: string): Promise<{ feedback: number; payments: number }> {
  const items: Array<[number, string, string]> = [
    [2, "file_sorter", "The File Sorter put an invoice in the wrong department (made up)."],
    [2, "file_sorter", "The File Sorter put an invoice in the wrong department (made up)."],
    [3, "courier", "Please add a search to the Courier inbox (made up)."],
    [1, "files", "Uploading a large file fails with an error. Call me on 98765 43210 (made up)."],
    [1, "other", "bad"],
    [5, "guide", "The Guide answered quickly, great help (made up)."],
  ];
  for (const [rating, topic, text] of items) await store.sendFeedback(session, rating, topic, shareText(text));
  await makeReview(owner, "demo");
  const first = (await dashboard(owner)).review!.improvements.find((m) => m.topic === "file_sorter")!;
  await decide(owner, "demo", first.id, "approve", "A made-up reason: worth training.");

  await setPlan(owner, "demo", company, 500_000, 100_000, 3, "demo-co-ref");
  const at = (daysAgo: number) => Math.floor(Date.now() / 1000) - daysAgo * 86_400;
  const paid = (id: string, amount: number, status: string, days: number, extra: object = {}, reference = "demo-co-ref") =>
    ({ id, amount, currency: "INR", status, created_at: at(days), notes: { reference }, ...extra });
  const records = [
    paid("pay_DEMO0001", 800_000, "captured", 40),
    paid("pay_DEMO0002", 800_000, "captured", 10, { amount_refunded: 100_000 }),
    paid("pay_DEMO0003", 800_000, "failed", 3),
    paid("pay_DEMO0004", 250_000, "captured", 2, {}, "unknown-ref"),
  ];
  await syncPayments(owner, new FakePaymentReader(records), "demo");
  return { feedback: items.length, payments: records.length };
}
