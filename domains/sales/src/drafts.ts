import type { TaskServices } from "../../../src/tools/types.ts";
import type { Offer } from "./offer.ts";
import { latestAudit, readLead, type LeadView } from "./record.ts";
import { checkDraft, Draft, type CheckResult, type DraftContext } from "./verification/checks.ts";

/**
 * Draft-only outreach (Sales batch 4). A drafter agent submits a draft; this
 * code (not the agent) validates it, runs the checks, and stores it with
 * their results as a new version. Nothing is sent: a person approves a draft,
 * sends it themselves, and then presses "I sent it manually".
 */
type Domain = NonNullable<TaskServices["domain"]>;

export function draftContext(v: LeadView, offer: Offer): DraftContext {
  return { businessName: v.lead.business_name, audit: latestAudit(v), facts: v.facts.map((f) => ({ id: f.id, kind: f.kind, value: f.value })), offer };
}

export async function storeDraft(d: Domain, leadId: string, raw: unknown, offer: Offer): Promise<{ id: string; version: number; checks: CheckResult[] } | { refused: string }> {
  const parsed = Draft.safeParse(raw);
  if (!parsed.success) return { refused: `not a draft: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
  const v = await readLead(d, leadId);
  if (v.blocked) return { refused: "this lead is on the do-not-contact list" };
  const checks = checkDraft(parsed.data, draftContext(v, offer));
  const r = await d.call<{ id: string; version: number }>("d_sales_draft_add", [leadId, parsed.data.channel, parsed.data.body, parsed.data.claims, checks], { untrusted: true });
  return { ...r, checks };
}
