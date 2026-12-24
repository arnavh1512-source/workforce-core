import type { TaskServices } from "../../../src/tools/types.ts";
import type { SiteAudit } from "./audit.ts";
import type { LeadScore } from "./score.ts";

/**
 * Recording results in the store (Sales batch 3). This is code run by the
 * pipeline after an agent or tool returns, not a model tool: an agent that has
 * read web pages may not write (ADR-0007), so code writes, and marks the data
 * untrusted because it came from outside.
 */
type Domain = NonNullable<TaskServices["domain"]>;

export async function recordAudit(d: Domain, leadId: string, audit: SiteAudit): Promise<void> {
  for (const c of audit.checks) {
    for (const e of c.evidence.slice(0, 2)) {
      await d.call("d_sales_fact_add", [leadId, `audit_${c.id}`, `${c.result}: ${e.quote}`.slice(0, 2000), e.url, e.fetchedAt], { untrusted: true });
    }
  }
  await d.call("d_sales_event", [leadId, "audited", { audit }], { untrusted: true });
}

export async function recordScore(d: Domain, leadId: string, score: LeadScore): Promise<void> {
  await d.call("d_sales_event", [leadId, "scored", { score }], { untrusted: true });
}

export type LeadView = {
  lead: { id: string; business_name: string; category: string; city: string; domain: string | null; status: string; phone_last4: string | null; email_domain: string | null };
  blocked: boolean;
  facts: Array<{ id: number; kind: string; value: string; sourceUrl: string; fetchedAt: string; trust: string }>;
  events: Array<{ kind: string; detail: Record<string, unknown>; at: string }>;
};
export const readLead = (d: Domain, leadId: string) => d.call<LeadView>("d_sales_lead_get", [leadId]);
export const latestAudit = (v: LeadView): SiteAudit | null => (v.events.filter((e) => e.kind === "audited").at(-1)?.detail.audit as SiteAudit | undefined) ?? null;
export const latestScore = (v: LeadView): LeadScore | null => (v.events.filter((e) => e.kind === "scored").at(-1)?.detail.score as LeadScore | undefined) ?? null;
