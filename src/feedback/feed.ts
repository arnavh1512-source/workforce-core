import { helpFeed, type HelpBox } from "../help/owner.ts";
import type { Overview } from "../maker/owner.ts";
import type { Dashboard } from "./owner.ts";
import type { WorthFeed } from "./worth.ts";

/** The owner dashboard's data (docs/owner-dashboard.md). Change the version when a field changes its meaning. */
export function feed(d: Dashboard, csrf: string, maker: Overview | null = null, help: HelpBox | null = null, worth: WorthFeed | null = null) {
  const sum = (k: "receivedPaise" | "refundedPaise" | "netPaise") => d.received.reduce((n, x) => n + x[k], 0);
  const lessons = d.lessons;
  const quotes = new Set((maker?.requests ?? []).flatMap((r) => r.quotes.map((q) => q.reference)));
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    csrf,
    companies: d.companies,
    feedback: d.feedback,
    trainer: (d.review?.improvements ?? []).map((m) => ({ improvement: m.id, topic: m.topic, kind: m.kind, proposal: m.proposal })),
    review: d.review,
    reviewDue: d.reviewDue,
    decisions: d.decisions,
    payments: {
      currency: "INR",
      // One row for every company, so a new one is there with nothing paid.
      companies: d.companies.map((c) => {
        const plan = d.plans.find((p) => p.company === c.id) ?? null;
        const got = d.received.find((r) => r.company === c.id);
        return { company: c.id, plan, receivedPaise: got?.receivedPaise ?? 0, refundedPaise: got?.refundedPaise ?? 0, netPaise: got?.netPaise ?? 0, failed: got?.failed ?? 0, lastPaid: got?.lastPaid ?? null };
      }),
      // A payment carrying a quote's reference belongs to that agent request, not to nobody.
      unmatched: d.unmatched.filter((u) => !quotes.has(u.reference ?? "")),
      totals: { receivedPaise: sum("receivedPaise"), refundedPaise: sum("refundedPaise"), netPaise: sum("netPaise") },
    },
    training: {
      queued: lessons.filter((l) => l.status === "queued").length,
      cancelled: lessons.filter((l) => l.status === "cancelled").length,
      lessons,
    },
    // The Agent Maker (ADR-0052). Added to version 1; nothing above changed its meaning.
    agentRequests: (maker?.requests ?? []).map((r) => ({ id: r.id, company: r.company, name: r.name, stage: r.stage, date: r.date })),
    agentFees: maker?.fees ?? [],
    events: (maker?.events ?? []).map((e) => ({ id: e.id, type: e.type, company: e.company, request: e.request, at: e.at })),
    // The Help Agent (ADR-0053). Added to version 1; nothing above changed its meaning.
    help: help ? helpFeed(help) : null,
    // What companies share of what it was worth (ADR-0071). Added to version 1; nothing above changed its meaning.
    worth,
  };
}
