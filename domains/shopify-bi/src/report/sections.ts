import { WEEKLY_NEEDS } from "../compute/functions.ts";
import { needsText, type OrderDataField } from "../model.ts";

/**
 * The weekly report's sections and the data each needs (forgiving import).
 * Built from the same declarations the computations use (WEEKLY_NEEDS), so the
 * console's "available sections" list and the report always agree. A section
 * whose data is missing says "data unavailable: needs <column>"; it is never
 * filled in.
 */
export type SectionStatus = { section: string; available: boolean; note: string };

const SECTIONS: Array<{ section: string; needs: readonly OrderDataField[]; otherSource?: "courier"; fallback?: { when: OrderDataField; note: string } }> = [
  { section: "Orders", needs: [] },
  { section: "Gross sales", needs: [], fallback: { when: "subtotal", note: "from order totals (the data has no Subtotal column)" } },
  { section: "Discounts", needs: WEEKLY_NEEDS.discounts },
  { section: "Refunds", needs: WEEKLY_NEEDS.refunds },
  { section: "Net sales", needs: WEEKLY_NEEDS.netSales },
  { section: "Average order value", needs: [], fallback: { when: "refundedAmount", note: "from order totals (the data has no refunds)" } },
  { section: "COD share of orders", needs: [] },
  { section: "Change in net sales from the previous week", needs: WEEKLY_NEEDS.netSalesChange },
  { section: "COD RTO rate", needs: [], otherSource: "courier" },
];

export function sectionAvailability(absent: readonly OrderDataField[], has: { courier: boolean }): SectionStatus[] {
  const a = new Set(absent);
  return SECTIONS.map((s) => {
    const missing = s.needs.filter((f) => a.has(f));
    if (missing.length) return { section: s.section, available: false, note: needsText(missing) };
    if (s.otherSource === "courier" && !has.courier) return { section: s.section, available: false, note: "data unavailable: needs courier shipments (not in an orders export)" };
    if (s.fallback && a.has(s.fallback.when)) return { section: s.section, available: true, note: s.fallback.note };
    return { section: s.section, available: true, note: "" };
  });
}
