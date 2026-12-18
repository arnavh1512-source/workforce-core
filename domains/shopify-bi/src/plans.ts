import type { ValidatedPlan } from "../../../src/orchestrator/plan.ts";
import type { Criterion } from "../../../src/verification/checks.ts";
import type { PlanFor, ScheduledKind } from "./scheduler.ts";

/**
 * Fixed plans for scheduled objectives (no planner run: the work is known).
 * Each is draft -> publish, plus a quality-log step (batch 5.4: a separate agent). The draft is verified by the deterministic report
 * checks on the artifact "report"; the publish task archives exactly that
 * verified version and asks for approval before sending anything.
 */
const REPORT_TYPE: Record<ScheduledKind, "weekly" | "alert" | "monthly"> = { weekly_report: "weekly", daily_alert: "alert", monthly_review: "monthly" };
const DRAFT_AGENT: Record<ScheduledKind, string> = { weekly_report: "bi-report-agent", daily_alert: "bi-alert-agent", monthly_review: "bi-review-pack-agent" };

export const REPORT_CRITERIA: Criterion[] = [
  { id: "c1", text: "Every number in the report equals its recomputed claim and cites its records.", check: { type: "registered", name: "bi.report_numbers_match" }, artifact: "report" },
  { id: "c2", text: "The report states no cause without data; it says data unavailable instead.", check: { type: "registered", name: "bi.no_unsupported_causes" }, artifact: "report" },
  { id: "c3", text: "A report built from an uploaded export says so and gives the export's date range.", check: { type: "registered", name: "bi.export_disclosed" }, artifact: "report" },
  // Batch 6 (anti-gaming): shorter or vaguer reports cannot dodge the checks.
  { id: "c4", text: "Every section has content, and every figure is cited or listed as unavailable.", check: { type: "registered", name: "bi.report_complete" }, artifact: "report" },
];

export const planFor: PlanFor = (kind, client, period) => {
  const type = REPORT_TYPE[kind];
  const what =
    kind === "weekly_report"
      ? `Draft the weekly report for ${client.name}, period ${period.key} (week from ${period.from} to ${period.to}; use weekStart ${period.from}).`
      : kind === "daily_alert"
        ? `Draft an alert for ${client.name} for ${period.key}: ${period.tripped?.join(", ")} tripped. Use compute_anomalies with asOf ${period.key}.`
        : `Draft the monthly review pack for ${client.name}, period ${period.key} (${period.from} to ${period.to}).`;
  const plan: ValidatedPlan = {
    mode: "sequential",
    delegationReason: "context_bloat",
    estimatedTokenMultiple: 2,
    notes: { uncheckedCriteria: [], sharedResources: {} },
    tasks: [
      {
        key: "draft",
        description: `${what} Write it as the artifact "report" (type ${type}, period ${period.key}).`,
        instructions: "",
        agent: DRAFT_AGENT[kind],
        dependsOn: [],
        criteria: REPORT_CRITERIA,
        verificationMethod: "acceptance_checks",
        priority: 0,
        sharedResources: [],
        artifacts: [{ name: "report", access: "write" }],
      },
      {
        key: "publish",
        description: `Publish the verified ${type} report for ${period.key}: archive the artifact version from your input, render it, record cost, and ask for approval to send it to the owner.`,
        instructions: "",
        agent: "bi-publish-agent",
        dependsOn: ["draft"],
        criteria: [{ id: "c1", text: "The result names the stored report version.", check: { type: "non_empty" } }],
        verificationMethod: "acceptance_checks",
        priority: 0,
        sharedResources: [],
      },
      {
        // Batch 5.4: the quality log reads untrusted text (reasons can quote a model), so a separate agent records it; the agent that sends never reads it.
        key: "quality",
        description: `Record the quality log for the ${type} report ${period.key} (type ${type}, period ${period.key}).`,
        instructions: "",
        agent: "bi-quality-agent",
        dependsOn: ["draft"],
        criteria: [{ id: "c1", text: "The result names the stored quality log version.", check: { type: "non_empty" } }],
        verificationMethod: "acceptance_checks",
        priority: 0,
        sharedResources: [],
      },
    ],
  };
  return plan;
};
