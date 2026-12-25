import type { Pool } from "pg";
import { humanAct } from "../console/db.ts";

/**
 * Payments received, read from the payment provider (ADR-0049). READ ONLY: the
 * reader has one method, which lists. Nothing here can charge, refund or send.
 * No real adapter is built and no key exists; see docs/owner-dashboard.md.
 */
export interface PaymentReader {
  /** The provider's payment records made at or after `since` (seconds since 1970), as it sends them. */
  listPayments(since: number): Promise<unknown[]>;
}

/** A stand-in that lists recorded, made-up records. */
export class FakePaymentReader implements PaymentReader {
  private readonly records: unknown[];
  constructor(records: unknown[]) {
    this.records = records;
  }
  async listPayments(since: number): Promise<unknown[]> {
    return structuredClone(this.records.filter((r) => !(Number((r as { created_at?: unknown } | null)?.created_at) < since)));
  }
}

export type Payment = { id: string; amountPaise: number; currency: "INR"; status: string; refundedPaise: number; reference: string | null; paidAt: Date };

const ID = /^[A-Za-z0-9_-]{3,64}$/;
const STATUSES = ["created", "failed", "authorized", "captured", "refunded"];
const MAX_PAISE = 100_000_000_000;
const paise = (v: unknown, min: number): v is number => Number.isSafeInteger(v) && (v as number) >= min && (v as number) <= MAX_PAISE;

/**
 * One record in Razorpay's shape, or why it is not used. Nothing is guessed,
 * rounded or converted. Only these fields are kept: no email, phone or card.
 * The reference is the one the owner gave the company, in notes.reference.
 */
export function parsePayment(raw: unknown): Payment | string {
  const r = (raw ?? {}) as Record<string, unknown>;
  if (typeof r.id !== "string" || !ID.test(r.id)) return "no usable payment id";
  if (r.currency !== "INR") return "the currency is not INR";
  if (!paise(r.amount, 1)) return "the amount is not a whole number of paise";
  if (typeof r.status !== "string" || !STATUSES.includes(r.status)) return "unknown status";
  const refunded = r.amount_refunded ?? (r.status === "refunded" ? r.amount : 0);
  if (!paise(refunded, 0) || refunded > r.amount) return "the refunded amount does not fit the payment";
  if (refunded > 0 && r.status !== "captured" && r.status !== "refunded") return "refunded without having been captured";
  if (!Number.isSafeInteger(r.created_at) || (r.created_at as number) <= 0 || (r.created_at as number) > 4_102_444_800) return "no usable time";
  const note = (r.notes as { reference?: unknown } | null | undefined)?.reference;
  const reference = typeof note === "string" && ID.test(note.trim()) ? note.trim() : null; // unreadable: left unmatched
  return { id: r.id, amountPaise: r.amount, currency: "INR", status: r.status, refundedPaise: refunded, reference, paidAt: new Date((r.created_at as number) * 1000) };
}

export type SyncResult = { new: number; updated: number; unchanged: number; conflicts: string[]; rejected: Array<{ id: string; why: string }> };

/** Safe to run again and again: each payment is one row under its provider id. */
export async function syncPayments(pool: Pool, reader: PaymentReader, operator: string, since = 0): Promise<SyncResult> {
  const out: SyncResult = { new: 0, updated: 0, unchanged: 0, conflicts: [], rejected: [] };
  for (const raw of await reader.listPayments(since)) {
    const p = parsePayment(raw);
    if (typeof p === "string") {
      const id = (raw as { id?: unknown } | null)?.id;
      out.rejected.push({ id: typeof id === "string" && ID.test(id) ? id : "?", why: p });
      continue;
    }
    const done = await humanAct(pool, async (c) =>
      (await c.query(`SELECT wf.ws_owner_payment_record($1, $2, $3, $4, $5, $6, $7, $8) AS v`, [operator, p.id, p.amountPaise, p.currency, p.status, p.refundedPaise, p.reference, p.paidAt])).rows[0].v as "new" | "updated" | "unchanged" | "conflict");
    if (done === "conflict") out.conflicts.push(p.id);
    else out[done]++;
  }
  return out;
}
