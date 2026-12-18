import type { ValidatedPlan } from "../../../src/orchestrator/plan.ts";
import type { Queue } from "../../../src/queue/queue.ts";
import type { ClientConfig, ClientRegistry } from "./clients.ts";
import { runComputation } from "./compute/registry.ts";
import type { BiHost } from "./host.ts";
import { addDays } from "./model.ts";

/**
 * Scheduling and alerts (batch 5). These are orchestrator-side triggers, not
 * model tools: a model never decides when objectives start. Every trigger
 * creates its objective through Queue.createScheduledObjective, which makes it
 * once-only per client, schedule and period across restarts (ADR-0024).
 *  - weekly_trigger: on the client's report weekday (in the client's time
 *    zone), one report objective for the previous ISO week.
 *  - daily_alert_check: computes anomalies in code for yesterday with the
 *    client's thresholds; only if one trips is an alert objective created.
 *    Quiet days create nothing: no objective, no message.
 *  - monthly_review_pack: on the configured day, one review objective for the
 *    previous month.
 */

export type ScheduledKind = "weekly_report" | "daily_alert" | "monthly_review";
export type PlanFor = (kind: ScheduledKind, client: ClientConfig, period: { key: string; from: string; to: string; tripped?: string[] }) => ValidatedPlan;

export const HARD_CONSTRAINTS = [
  "Quote numbers only as returned by the compute tools, exactly as their display text, each followed by its claim citation.",
  "Where data is missing, say 'data unavailable'; never guess a number or a cause.",
  "Never change the store (no refunds, cancellations, price or product changes). Nothing is sent without a person's approval.",
];

const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"] as const;

/** The calendar day at `now` in a time zone, as YYYY-MM-DD. */
export function localDay(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export function weekdayOf(day: string): (typeof WEEKDAYS)[number] {
  return WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()]!;
}
/** ISO week of a day, e.g. "2026-W47", and its Monday. */
export function isoWeek(day: string): { key: string; monday: string } {
  const d = new Date(`${day}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  const monday = addDays(day, -dow);
  const thursday = new Date(`${addDays(monday, 3)}T12:00:00Z`);
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4, 12));
  const week1Monday = addDays(jan4.toISOString().slice(0, 10), -((jan4.getUTCDay() + 6) % 7));
  const week = Math.round((Date.parse(`${monday}T12:00:00Z`) - Date.parse(`${week1Monday}T12:00:00Z`)) / (7 * 86_400_000)) + 1;
  return { key: `${year}-W${String(week).padStart(2, "0")}`, monday };
}

export type TriggerResult = { client: string; kind: ScheduledKind; period: string; outcome: "created" | "already_created" | "quiet" | "not_due" | "disabled"; objectiveId?: string; tripped?: string[] };

export class BiScheduler {
  private readonly o: { queue: Queue; clients: ClientRegistry; host: BiHost; planFor: PlanFor };
  constructor(o: { queue: Queue; clients: ClientRegistry; host: BiHost; planFor: PlanFor }) {
    this.o = o;
  }

  /** Run every trigger for every client once, as of `now`. Safe to call any number of times. */
  async tick(now: Date): Promise<TriggerResult[]> {
    const out: TriggerResult[] = [];
    for (const c of this.o.clients.all()) {
      out.push(await this.weeklyTrigger(c, now), await this.dailyAlertCheck(c, now), await this.monthlyReviewPack(c, now));
    }
    return out;
  }

  async weeklyTrigger(c: ClientConfig, now: Date): Promise<TriggerResult> {
    const today = localDay(now, c.timezone);
    const prev = isoWeek(addDays(today, -7));
    const base = { client: c.id, kind: "weekly_report" as const, period: prev.key };
    if (!c.schedule.weeklyReport.enabled) return { ...base, outcome: "disabled" };
    if (weekdayOf(today) !== c.schedule.weeklyReport.weekday) return { ...base, outcome: "not_due" };
    return this.create(c, base, { key: prev.key, from: prev.monday, to: addDays(prev.monday, 6) }, `Weekly business report for ${c.name}, ${prev.key} (${prev.monday} to ${addDays(prev.monday, 6)}).`);
  }

  async dailyAlertCheck(c: ClientConfig, now: Date): Promise<TriggerResult> {
    const yesterday = addDays(localDay(now, c.timezone), -1);
    const base = { client: c.id, kind: "daily_alert" as const, period: yesterday };
    if (!c.schedule.dailyAlerts.enabled) return { ...base, outcome: "disabled" };
    const client = this.o.host.forIdentity({ projectId: c.id });
    const r = (await runComputation("compute_anomalies", { asOf: yesterday, thresholds: c.alerts }, client.sources)) as Record<string, { tripped?: boolean }>;
    const tripped = ["salesDrop", "rtoSpike", "refundSpike"].filter((k) => r[k]?.tripped === true);
    if (tripped.length === 0) return { ...base, outcome: "quiet" };
    const res = await this.create(c, base, { key: yesterday, from: addDays(yesterday, -6), to: yesterday, tripped }, `Alert for ${c.name} on ${yesterday}: ${tripped.join(", ")} tripped its threshold.`);
    return { ...res, tripped };
  }

  async monthlyReviewPack(c: ClientConfig, now: Date): Promise<TriggerResult> {
    const today = localDay(now, c.timezone);
    const firstOfThis = `${today.slice(0, 8)}01`;
    const lastOfPrev = addDays(firstOfThis, -1);
    const key = lastOfPrev.slice(0, 7);
    const base = { client: c.id, kind: "monthly_review" as const, period: key };
    if (!c.schedule.monthlyReview.enabled) return { ...base, outcome: "disabled" };
    if (Number(today.slice(8, 10)) !== c.schedule.monthlyReview.dayOfMonth) return { ...base, outcome: "not_due" };
    return this.create(c, base, { key, from: `${key}-01`, to: lastOfPrev }, `Monthly review pack for ${c.name}, ${key}.`);
  }

  private async create(c: ClientConfig, base: Omit<TriggerResult, "outcome">, period: { key: string; from: string; to: string; tripped?: string[] }, statement: string): Promise<TriggerResult> {
    // Add-on D: the client's concurrency (default 2, hard cap 10) holds across all its objectives.
    if ((await this.o.queue.projectConcurrency(c.id)) !== c.concurrency) await this.o.queue.setProjectConcurrency(c.id, c.concurrency, "client registry");
    const plan = this.o.planFor(base.kind, c, period);
    const r = await this.o.queue.createScheduledObjective(
      { projectId: c.id, scheduleId: base.kind, periodKey: period.key },
      { statement, hardConstraints: HARD_CONSTRAINTS, maxCostUsd: c.limits.maxCostUsdPerObjective, maxTasks: 10, maxConcurrentAgents: 3, maxAgentSpawns: 40, maxApprovalRequests: 5 },
      plan,
    );
    return r ? { ...base, outcome: "created", objectiveId: r.objectiveId } : { ...base, outcome: "already_created" };
  }
}
