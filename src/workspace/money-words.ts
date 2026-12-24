/** How the AI money pages write money and name what did the work (ADR-0059). */
/** Whole millionths of a dollar. Small sums keep four places, so that a cent's tenth is not shown as nothing. */
export function usd(micro: number): string {
  if (micro !== 0 && Math.abs(micro) < 100) return "under $0.0001";
  const places = micro === 0 || Math.abs(micro) >= 1_000_000 ? 2 : 4;
  const text = (Math.abs(micro) / 1_000_000).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: places });
  return `${micro < 0 ? "-" : ""}$${text}`;
}
/** Paise for one dollar, as the admin entered it. */
export function inr(micro: number, paisePerUsd: number): string {
  const paise = Math.round((micro * paisePerUsd) / 1_000_000);
  if (micro > 0 && paise === 0) return "under ₹0.01";
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
/** A typed amount with at most two decimals, as whole hundredths; null when it is not one. */
export function hundredths(typed: string): number | null {
  const m = /^\s*(\d{1,7})(?:\.(\d{1,2}))?\s*$/.exec(typed);
  return m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : null;
}

export const JOB_WORDS: Record<string, { kind: string; agent: string; estimate: string }> = {
  finance: { kind: "Business check-up", agent: "Diagnosis team", estimate: "between $0.90 and $1.75" },
  sales: { kind: "Lead drafts", agent: "Sales team", estimate: "about $0.17 for each lead, at most 20 leads" },
  reports: { kind: "Weekly shop numbers", agent: "Report agent", estimate: "about $0.24" },
  front_desk: { kind: "Reply to a customer", agent: "Front desk responder", estimate: "under $0.01" },
};
/** When the estimates above were made (docs/costs.md). */
export const ESTIMATED_ON = "22 December 2026";

const MODELS: Array<[RegExp, string, string]> = [
  [/opus/, "Claude Opus, the large model", "senior"],
  [/sonnet/, "Claude Sonnet, the medium model", "mid"],
  [/haiku/, "Claude Haiku, the small model", "entry"],
];
export const modelWords = (model: string): string => MODELS.find(([r]) => r.test(model))?.[1] ?? model;
/** The result's own level where it has one; otherwise that of the largest model the job used. */
export const levelOf = (level: string | undefined, models: string[]): string => level ?? MODELS.find(([r]) => models.some((m) => r.test(m)))?.[2] ?? "entry";
