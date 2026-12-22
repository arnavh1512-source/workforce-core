import { z } from "zod";

/**
 * The normalised records every Diagnosis ingest tool produces (ADR-0036).
 * - Money is integer paise. Dates are the client's local day (YYYY-MM-DD).
 * - Every record says which file and row it came from (provenance).
 * - A value the file does not give is null: unknown, never zero.
 * - Text is outside content: masked on ingest, untrusted for good (ADR-0007).
 */
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const Paise = z.number().int().min(-1e13).max(1e13);
const Text = z.string().max(500);
const Name = z.string().min(1).max(200);

export const RECORD_SCHEMAS = {
  /** Money in (positive) or out (negative). */
  transaction: z.strictObject({ date: Day, amount: Paise, description: Text, category: Name.nullable(), counterparty: Name.nullable(), balance: Paise.nullable(), fee: Paise.nullable() }),
  invoice: z.strictObject({ number: Name, date: Day, dueDate: Day.nullable(), party: Name.nullable(), direction: z.enum(["sale", "purchase"]), total: Paise, tax: Paise.nullable(), paidOn: Day.nullable() }),
  /** One line of what was sold, bought, wasted or held in stock. */
  item: z.strictObject({ date: Day, name: Name, kind: z.enum(["sale", "purchase", "wastage", "stock"]), quantity: z.number().min(0).max(1e9), unitPrice: Paise.nullable(), unitCost: Paise.nullable(), supplier: Name.nullable(), customerRef: Name.nullable() }),
  customer: z.strictObject({ ref: Name, firstSeen: Day.nullable() }),
  appointment: z.strictObject({ date: Day, hour: z.number().int().min(0).max(23).nullable(), service: Name, status: z.enum(["attended", "no_show", "cancelled", "unknown"]), customerRef: Name.nullable() }),
  review: z.strictObject({ date: Day, rating: z.number().int().min(1).max(5), text: z.string().max(2000) }),
} as const;

export type RecordType = keyof typeof RECORD_SCHEMAS;
export const RECORD_TYPES = Object.keys(RECORD_SCHEMAS) as RecordType[];
export type RecordData = { [K in RecordType]: z.infer<(typeof RECORD_SCHEMAS)[K]> };
export type Provenance = { file: string; row: number };
export type NewRecord<K extends RecordType = RecordType> = { [T in K]: { type: T; data: RecordData[T]; source: Provenance } }[K];
/** A stored record: id is what figures and claims cite. */
export type StoredRecord<K extends RecordType = RecordType> = { [T in K]: { id: number; type: T; data: RecordData[T]; source: Provenance } }[K];

/** The records of one type, typed. */
export function ofType<K extends RecordType>(records: readonly StoredRecord[], type: K): Array<StoredRecord<K>> {
  return records.filter((r) => r.type === type) as unknown as Array<StoredRecord<K>>;
}
