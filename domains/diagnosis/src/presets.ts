import type { DOMAINS } from "./team/types.ts";

/**
 * Sector presets (batch 4): data, not code. Which computations run, how much
 * history they look at, and what to ask the owner when data is missing. No
 * preset holds an outside benchmark, and none gives medical or legal advice.
 */
export type Sector = "clinic" | "cafe" | "hotel" | "retail";
export type ToolName = "compute_cash_runway" | "compute_margin_by_item" | "compute_repeat_rate" | "compute_noshow_rate" | "compute_expense_anomalies" | "compute_dead_stock_wastage" | "compute_review_themes" | "compute_seasonality_forecast" | "compute_duplicate_records" | "compute_possible_duplicates";
export type AreaId = "money" | "sales" | "customers" | "operations";
export type Preset = {
  sector: Sector;
  areas: Array<{ id: AreaId; domains: Array<(typeof DOMAINS)[number]>; tools: ToolName[] }>;
  windowDays: number;
  deadStockDays: number;
  /** Paise a year above which a finding is challenged and checked by a second route. */
  challengeAbove: number;
  askOwner: string[];
};
const MONEY = { id: "money" as const, domains: ["finance", "cash_flow"] as Preset["areas"][number]["domains"], tools: ["compute_cash_runway", "compute_expense_anomalies", "compute_duplicate_records", "compute_possible_duplicates"] as ToolName[] };
const area = (id: AreaId, domains: Preset["areas"][number]["domains"], tools: ToolName[]) => ({ id, domains, tools });

export const PRESETS: Record<Sector, Preset> = {
  clinic: {
    sector: "clinic", windowDays: 180, deadStockDays: 90, challengeAbove: 5_000_000,
    areas: [MONEY, area("sales", ["sales", "pricing"], ["compute_margin_by_item", "compute_seasonality_forecast"]), area("customers", ["retention", "reviews"], ["compute_repeat_rate", "compute_review_themes"]), area("operations", ["operations"], ["compute_noshow_rate"])],
    askOwner: ["Which services have a known cost per visit (materials, lab)?", "Do you remind patients before an appointment?", "What was the bank balance at the start of the period?"],
  },
  cafe: {
    sector: "cafe", windowDays: 120, deadStockDays: 14, challengeAbove: 3_000_000,
    areas: [MONEY, area("sales", ["sales", "pricing"], ["compute_margin_by_item", "compute_seasonality_forecast"]), area("customers", ["reviews"], ["compute_review_themes"]), area("operations", ["inventory"], ["compute_dead_stock_wastage"])],
    askOwner: ["What does each menu item cost you to make?", "Is wastage written down every day?", "What was the bank balance at the start of the period?"],
  },
  hotel: {
    sector: "hotel", windowDays: 365, deadStockDays: 60, challengeAbove: 10_000_000,
    areas: [MONEY, area("sales", ["sales", "pricing"], ["compute_margin_by_item", "compute_seasonality_forecast"]), area("customers", ["retention", "reviews"], ["compute_repeat_rate", "compute_review_themes"]), area("operations", ["operations"], ["compute_noshow_rate"])],
    askOwner: ["Which bookings came through an agent, and at what commission?", "What does it cost to turn a room around?", "What was the bank balance at the start of the period?"],
  },
  retail: {
    sector: "retail", windowDays: 180, deadStockDays: 60, challengeAbove: 5_000_000,
    areas: [MONEY, area("sales", ["sales", "pricing"], ["compute_margin_by_item", "compute_seasonality_forecast"]), area("customers", ["retention", "reviews"], ["compute_repeat_rate", "compute_review_themes"]), area("operations", ["inventory"], ["compute_dead_stock_wastage"])],
    askOwner: ["Do you have purchase bills for the items with no cost?", "When was stock last counted?", "What was the bank balance at the start of the period?"],
  },
};
