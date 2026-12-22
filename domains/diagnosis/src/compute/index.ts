import type { Computes } from "../team/run-state.ts";
import { computeCashRunway } from "./cash-runway.ts";
import { computeDeadStockWastage } from "./dead-stock.ts";
import { computeDuplicateRecords, computePossibleDuplicates } from "./duplicates.ts";
import { computeExpenseAnomalies } from "./expense-anomalies.ts";
import { computeMarginByItem } from "./margin-by-item.ts";
import { computeNoshowRate } from "./noshow-rate.ts";
import { computeRepeatRate } from "./repeat-rate.ts";
import { computeReviewThemes } from "./review-themes.ts";
import { computeSeasonalityForecast } from "./seasonality.ts";

/** The ten computations by tool name (batch 3, and the two duplicate checks): pure, deterministic, no model. */
export const COMPUTES: Computes = {
  compute_cash_runway: computeCashRunway, compute_margin_by_item: computeMarginByItem, compute_repeat_rate: computeRepeatRate, compute_noshow_rate: computeNoshowRate,
  compute_expense_anomalies: computeExpenseAnomalies, compute_dead_stock_wastage: computeDeadStockWastage, compute_review_themes: computeReviewThemes, compute_seasonality_forecast: computeSeasonalityForecast,
  compute_duplicate_records: computeDuplicateRecords, compute_possible_duplicates: computePossibleDuplicates,
};
