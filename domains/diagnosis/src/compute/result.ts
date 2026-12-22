import type { StoredRecord } from "../records.ts";

/**
 * What every compute tool returns (ADR-0036). Pure, deterministic, no model.
 * - figures: each has a stable key, a unit, and the ids of the records it was
 *   computed from. A value that cannot be known is null with a reason in
 *   `unknown`: never zero, never a guess.
 * - confidence: "low" with a reason when the sample is thin.
 * - assumptions: anything the result rests on that is not in the data.
 */
export type Unit = "paise" | "count" | "bp" /* 1/100 of a percent, integer */ | "months" | "days";
export type Figure = { key: string; label: string; value: number | null; unit: Unit; recordIds: number[]; unknown?: string };
export type Confidence = { level: "high" | "medium" | "low"; reason: string };
export type ComputeResult = {
  tool: string;
  params: Record<string, string | number | boolean | null>;
  figures: Figure[];
  confidence: Confidence;
  assumptions: string[];
  /** Records left out, and why (a bad row never poisons the rest). */
  skipped: Array<{ recordId: number; why: string }>;
  notes: string[];
};
export type ComputeFn<P> = (records: readonly StoredRecord[], params: P) => ComputeResult;

/** Ids sorted and unique, so the same input always gives the same result. */
export const ids = (xs: Iterable<number>): number[] => [...new Set(xs)].sort((a, b) => a - b);
/** part of whole in basis points, half away from zero; null when the whole is zero. */
export function bp(part: number, whole: number): number | null {
  if (whole === 0) return null;
  const v = (part * 10_000) / whole;
  return Math.sign(v) * Math.round(Math.abs(v));
}
