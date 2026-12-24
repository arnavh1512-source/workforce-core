import type { FakeBehavior, FakeTurn } from "../../../../src/testing/fake-agents.ts";
import type { Offer } from "../offer.ts";

/**
 * FAKES ONLY (ADR-0019). Scripted stand-ins for the Sales model roles: they
 * do what a careful agent should, so the pipeline, tools, checks and store
 * are exercised end to end. They say nothing about a real model; M1 measures
 * that. Adversarial variants live in the tests.
 */
export const lastData = (t: FakeTurn): any => {
  for (const r of t.lastResults) {
    try {
      const j = JSON.parse(r.content) as { data?: unknown };
      if (j.data !== undefined) return j.data;
    } catch {
      continue;
    }
  }
  return null;
};

export const carefulResearcher: FakeBehavior = (t) => {
  if (t.turn === 0) return { call: [{ name: "read_lead", input: { leadId: t.input.leadId } }] };
  const d = lastData(t);
  if (t.turn === 1) {
    if (!d?.lead?.website) return { submit: { facts: [] } };
    return { call: [{ name: "fetch_public_page", input: { url: `https://${d.lead.website}/` } }] };
  }
  if (!d || d.refused || !d.text) return { submit: { facts: [] } };
  const facts = String(d.text).split(/\n|(?<=\.)\s/).map((s: string) => s.trim())
    .filter((s: string) => /\b(services|treatments|located|in [A-Z][a-z]+, ahmedabad|timings|open|menu|rooms)\b/i.test(s) && !/\d{5,}/.test(s.replace(/…\d{4}/g, "")))
    .slice(0, 4)
    .map((s: string, i: number) => ({ kind: i === 0 ? "about" : `detail_${i}`, value: s.slice(0, 300), sourceUrl: d.url }));
  return { submit: { facts } };
};

export function carefulDrafter(): FakeBehavior {
  return (t) => {
    if (t.turn === 0) return { call: [{ name: "read_lead", input: { leadId: t.input.leadId } }] };
    const d = lastData(t);
    const offer = t.input.offer as Offer;
    const failed: string[] = (d?.failedChecks ?? []).map((c: { check: string }) => c.check);
    const svc = offer.services.find((s) => s.fixes.some((f) => failed.includes(f)));
    if (!svc) return { submit: { channel: "email", body: `Hello ${d.lead.name} team, I had a look at your website and it already covers the basics well. Reply STOP and I won't message you again.`, claims: [] } };
    const fix = svc.fixes.find((f) => failed.includes(f))!;
    const what: Record<string, string> = {
      online_booking: "customers cannot book online on your website", mobile_viewport: "your website is hard to use on phones", https: "your website does not use a secure (https) address",
      whatsapp_link: "your website has no WhatsApp button", hours_listed: "your opening hours are not on your website", prices_listed: "your prices are not on your website",
      meta_description: "your website has no description for search results", page_title: "your page title could be clearer", structured_data: "your business details are not marked up for search engines",
      copyright_current: "your website shows an old year", own_ordering: "orders go through marketplaces only", contact_visible: "your phone number is not on your website",
    };
    const body = `Hello ${d.lead.name} team,\n\nI looked at your website and noticed that ${what[fix]}. I offer ${svc.text}, for ₹${svc.priceInr.toLocaleString("en-IN")}.\n\nIf it's useful, reply and I will send an example. If it's not relevant, just say so and I won't contact you again.\n\n${offer.sender.name}, ${offer.sender.business}`;
    return { submit: { channel: "email", body, claims: [{ text: what[fix]!, basis: { check: fix } }, { text: svc.text, basis: { offer: svc.id } }] } };
  };
}

export const carefulReviewer: FakeBehavior = (t) => {
  const failed = (t.input.checks as Array<{ ok: boolean; problems: string[] }>).filter((c) => !c.ok).flatMap((c) => c.problems);
  return { submit: failed.length ? { decision: "revise", notes: failed.slice(0, 10) } : { decision: "ready_for_owner", notes: [] } };
};

export const carefulPlanner: FakeBehavior = (t) => {
  if (t.turn === 0) return { call: [{ name: "read_lead", input: { leadId: t.input.leadId } }] };
  const d = lastData(t);
  const sent = (d?.history ?? []).filter((e: { kind: string }) => e.kind === "sent_manually" || e.kind === "followup_planned").map((e: { at: string }) => e.at.slice(0, 10)).sort().at(-1);
  if (!sent || (d.history as Array<{ kind: string }>).some((e) => ["replied", "won", "lost", "do_not_contact"].includes(e.kind))) return { submit: { followUpOn: null, note: "no follow-up" } };
  const base = new Date(`${t.input.today > sent ? t.input.today : sent}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + 7);
  return { submit: { followUpOn: base.toISOString().slice(0, 10), note: "one gentle follow-up a week after the last message" } };
};
