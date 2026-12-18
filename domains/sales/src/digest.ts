/**
 * The weekly Sales digest (batch 7): what moved in the pipeline this week,
 * from the append-only events. Counts only; nothing is estimated. Weeks run
 * Monday to Sunday in the client's time zone (default India).
 */
export type DigestEvent = { leadId: string; businessName: string; kind: string; at: string; detail: Record<string, unknown> };
export type Digest = {
  weekStart: string;
  weekEnd: string;
  counts: Record<"added" | "researched" | "audited" | "scored" | "drafted" | "approved" | "rejected" | "sentManually" | "replied" | "won" | "lost" | "doNotContact" | "checksObserved" | "sendLimitsObserved", number>;
  followUpsDue: Array<{ leadId: string; businessName: string; on: string }>;
  observed: Array<{ leadId: string; businessName: string; kind: string; problems: string[] }>;
};

const KIND: Record<string, keyof Digest["counts"]> = {
  lead_added: "added", researched: "researched", audited: "audited", scored: "scored", drafted: "drafted", draft_approved: "approved", draft_rejected: "rejected",
  sent_manually: "sentManually", replied: "replied", won: "won", lost: "lost", do_not_contact: "doNotContact", checks_observed: "checksObserved", send_limits_observed: "sendLimitsObserved",
};

/** The local date of an instant in a time zone. */
export function localDate(iso: string, timeZone: string): string {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return p;
}
export function mondayOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

export function weeklyDigest(events: readonly DigestEvent[], anyDayInWeek: string, timeZone = "Asia/Kolkata"): Digest {
  const weekStart = mondayOf(anyDayInWeek);
  const weekEnd = addDays(weekStart, 6);
  const counts = Object.fromEntries(Object.values(KIND).map((k) => [k, 0])) as Digest["counts"];
  const observed: Digest["observed"] = [];
  const inWeek = (day: string) => day >= weekStart && day <= weekEnd;
  for (const e of events) {
    if (!inWeek(localDate(e.at, timeZone))) continue;
    const k = KIND[e.kind];
    if (k) counts[k]++;
    if (e.kind === "checks_observed" || e.kind === "send_limits_observed") {
      const problems = (e.kind === "checks_observed" ? (e.detail.failed as string[] | undefined) : (e.detail.problems as string[] | undefined)) ?? [];
      observed.push({ leadId: e.leadId, businessName: e.businessName, kind: e.kind, problems });
    }
  }
  // Follow-ups planned for this week, unless the lead has since replied, closed or asked to stop.
  const closed = new Set(events.filter((e) => ["replied", "won", "lost", "do_not_contact"].includes(e.kind)).map((e) => e.leadId));
  const followUpsDue = events
    .filter((e) => e.kind === "followup_planned" && typeof e.detail.on === "string" && inWeek(e.detail.on as string) && !closed.has(e.leadId))
    .map((e) => ({ leadId: e.leadId, businessName: e.businessName, on: e.detail.on as string }))
    .sort((a, b) => a.on.localeCompare(b.on));
  return { weekStart, weekEnd, counts, followUpsDue, observed };
}
