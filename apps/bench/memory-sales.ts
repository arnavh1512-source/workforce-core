import { randomUUID } from "node:crypto";
import type { TaskServices } from "../../src/tools/types.ts";

/**
 * The Sales store in memory, for the bench only: the five calls the pipeline
 * makes. The real rules (masking, do-not-contact, gates) live in the database
 * and are proven there, in domains/sales/test/db.
 */
type Lead = { id: string; business_name: string; category: string; city: string; domain: string | null; status: string; phone_last4: string | null; email_domain: string | null };
type Row = { lead: Lead; key: string; facts: Array<{ id: number; kind: string; value: string; sourceUrl: string; fetchedAt: string; trust: string }>; events: Array<{ kind: string; detail: Record<string, unknown>; at: string }> };
export type BenchDraft = { leadId: string; channel: string; body: string; claims: unknown; checks: Array<{ check: string; ok: boolean; problems: string[] }> };

export function salesMemory(now: () => Date) {
  const rows = new Map<string, Row>();
  const drafts: BenchDraft[] = [];
  let facts = 0;
  const call = async (fn: string, a: readonly any[]): Promise<unknown> => {
    if (fn === "d_sales_lead_add") {
      const l = a[0];
      const had = [...rows.values()].find((r) => r.key === l.dedupe_key);
      if (had) return had.lead.id;
      const id = randomUUID();
      rows.set(id, { key: l.dedupe_key, facts: [], events: [], lead: { id, business_name: l.business_name, category: l.category, city: l.city, domain: l.domain, status: "new", phone_last4: l.phone_last4, email_domain: l.email_domain } });
      return id;
    }
    const row = rows.get(a[0])!;
    if (fn === "d_sales_lead_get") return structuredClone({ lead: row.lead, blocked: row.lead.status === "do_not_contact", facts: row.facts, events: row.events });
    if (fn === "d_sales_fact_add") return row.facts.push({ id: ++facts, kind: a[1], value: a[2], sourceUrl: a[3], fetchedAt: a[4], trust: "untrusted" });
    if (fn === "d_sales_event") {
      row.events.push({ kind: a[1], detail: a[2], at: now().toISOString() });
      if (a[1] === "researched") row.lead.status = "researched";
      return row.events.length;
    }
    if (fn === "d_sales_draft_add") {
      drafts.push({ leadId: a[0], channel: a[1], body: a[2], claims: a[3], checks: a[4] });
      row.lead.status = "drafted";
      return { id: randomUUID(), version: drafts.filter((d) => d.leadId === a[0]).length };
    }
    throw new Error(`the bench's sales store has no ${fn}`);
  };
  return { domain: { call } as NonNullable<TaskServices["domain"]>, rows, drafts };
}
