import { z } from "zod";
import type { Figure } from "../compute/result.ts";

/**
 * What the Diagnosis team writes (batch 4; ADR-0036). Every number names the
 * stored result and the figure key it came from, so code can recompute it.
 */
export const DOMAINS = ["finance", "invoices", "sales", "marketing", "hr", "inventory", "cash_flow", "retention", "pricing", "compliance", "operations", "reviews"] as const;
export const Ref = z.strictObject({ resultId: z.string().uuid(), key: z.string().min(1).max(120) });
export const FigureRef = z.strictObject({ label: z.string().min(1).max(200), value: z.number(), unit: z.enum(["paise", "count", "bp", "months", "days"]), resultId: z.string().uuid(), key: z.string().min(1).max(120) });
const Amount = z.strictObject({ value: z.number().int(), resultId: z.string().uuid(), key: z.string().min(1).max(120) });
export const Comparison = z.strictObject({
  text: z.string().min(1).max(300),
  /** Only the client's own data, or a source the owner can open. Never "industry average" from memory. */
  basis: z.union([Ref, z.strictObject({ title: z.string().min(3).max(200), url: z.string().regex(/^https:\/\/\S+$/).max(500) })]),
});
export const FindingContent = z.strictObject({
  domains: z.array(z.enum(DOMAINS)).min(1).max(4),
  claim: z.string().min(5).max(600),
  figures: z.array(FigureRef).max(20),
  impact: Amount.extend({ period: z.enum(["month", "year", "one_off"]) }).optional(),
  twelveMonthValue: Amount.optional(),
  whatIfs: z.array(Amount.extend({ case: z.enum(["expected", "weaker", "do_nothing"]) })).max(3).optional(),
  breakEven: FigureRef.optional(),
  comparisons: z.array(Comparison).max(5).optional(),
  recommendedAction: z.string().max(400).optional(),
  confidence: z.enum(["high", "medium", "low"]),
  confidenceReason: z.string().min(3).max(300),
  /** What the data cannot say. A missing value goes here, never as 0. */
  unknowns: z.array(z.string().min(3).max(300)).max(10),
});
export type FindingContent = z.infer<typeof FindingContent>;

/** One sentence of the report. Every number in text is the display form of a cited figure. */
export const Statement = z.strictObject({
  text: z.string().min(3).max(600),
  cites: z.array(Ref).max(12),
  findingId: z.string().uuid().nullable(),
  comparisons: z.array(Comparison).max(3).optional(),
});
export const Report = z.strictObject({
  kind: z.enum(["one_off", "weekly"]),
  title: z.string().min(3).max(150),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  saw: z.array(Statement).max(12),
  uncertain: z.array(Statement).max(12),
  checkNext: z.array(Statement).max(8),
  /** Suggestions only: the owner decides. */
  tryNext: z.array(Statement).max(8),
});
export type Report = z.infer<typeof Report>;
export type Statement = z.infer<typeof Statement>;
export const SECTIONS = ["saw", "uncertain", "checkNext", "tryNext"] as const;

/** The one way a figure is written: "₹1,25,000.00", "12.50%", "1,240", "3.5 months", "14 days", "unknown". */
export function display(f: Pick<Figure, "value" | "unit">): string {
  if (f.value === null) return "unknown";
  const sign = f.value < 0 ? "-" : "";
  const v = Math.abs(f.value);
  if (f.unit === "paise") return `${sign}₹${Math.floor(v / 100).toLocaleString("en-IN")}.${String(Math.round(v) % 100).padStart(2, "0")}`;
  if (f.unit === "bp") return `${sign}${(v / 100).toFixed(2)}%`;
  if (f.unit === "count") return `${sign}${v.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const n = Number(v.toFixed(1));
  return `${sign}${n} ${n === 1 ? f.unit.slice(0, -1) : f.unit}`;
}
