import { salesInfo, type SalesInfo } from "../../../src/workspace/agent-info.ts";
import type { Adapter, Reason } from "../../../src/workspace/runner.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import type { FakeBehavior } from "../../../src/testing/fake-agents.ts";
import { contactSecretFromEnv, dedupeKey, leadContact, maskContacts, type ContactSecret } from "./contact.ts";
import { carefulPlanner, carefulResearcher, carefulReviewer, lastData } from "./fakes/agents.ts";
import { salesAllocator } from "./fakes.ts";
import { previewLeads, readLeads, type LeadRow } from "./import.ts";
import { Offer } from "./offer.ts";
import { salesDefinitions, SalesPipeline, type Role } from "./pipeline.ts";
import { readLead } from "./record.ts";
import { DEFAULT_SCORE_CONFIG } from "./score.ts";
import { addLead, salesAuditTools, salesLeadTools, salesReadTools } from "./tools.ts";
import { PoliteFetcher } from "./web.ts";

/**
 * Sales (ADR-0057): a lead list file to checked drafts by the Sales pipeline as it
 * is. Nothing is sent. No real web reader is built, so no lead's website is read:
 * the audit says it could not be read, and drafts rest on the company's own offer.
 */
export const LEADS_PER_JOB = 20;
const noWeb = { get: async () => ({ status: 404, contentType: "text/plain", body: "" }) };

/** The stand-in says only what the company wrote about itself. */
export const standInDrafter = (): FakeBehavior => (t) => {
  if (t.turn === 0) return { call: [{ name: "read_lead", input: { leadId: t.input.leadId } }] };
  const offer = t.input.offer as Offer;
  const s = offer.services[0]!;
  return {
    submit: {
      channel: "email",
      body: `Hello ${lastData(t).lead.name} team,\n\nI offer ${s.text}, for ₹${s.priceInr.toLocaleString("en-IN")}.\n\nIf it's not relevant, just say so and I won't contact you again.\n\n${offer.sender.name}, ${offer.sender.business}`,
      claims: [{ text: s.text, basis: { offer: s.id } }],
    },
  };
};
const STAND_INS: Record<Role, () => FakeBehavior> = {
  researcher: () => carefulResearcher, drafter: standInDrafter, reviewer: () => carefulReviewer, "followup-planner": () => carefulPlanner,
  auditor: () => carefulReviewer, scorer: () => carefulReviewer, // no model is asked for these two
};
const HAS_DRAFT = new Set(["drafted", "approved", "sent_manually", "replied", "won", "lost", "do_not_contact"]);

export const salesAdapter: Adapter = async (c) => {
  let info: SalesInfo;
  let offer: Offer;
  try {
    info = salesInfo(c.job.info);
    offer = Offer.parse({ note: "written by the company", ...info });
  } catch {
    return { status: "failed", reason: "bad_info" };
  }
  let contacts: ContactSecret;
  try {
    contacts = contactSecretFromEnv();
  } catch {
    return { status: "failed", reason: "no_contact_key" };
  }
  const file = (await c.files()).filter((f) => f.kind === "csv").at(-1);
  if (!file) return { status: "failed", reason: "bad_file" };
  let rows: LeadRow[];
  try {
    const text = file.data.toString("utf8");
    const preview = previewLeads(text);
    if ("error" in preview) return { status: "failed", reason: "bad_file" };
    rows = readLeads(text, file.name, preview.suggested, { defaultCity: info.sender.city }).records;
  } catch {
    return { status: "failed", reason: "bad_file" };
  }
  if (!rows.length) return { status: "failed", reason: "no_data" };

  const fetcher = new PoliteFetcher(noWeb, salesAllocator());
  const registry = new ToolRegistry();
  const scoreConfig = { ...DEFAULT_SCORE_CONFIG, cities: [info.sender.city.toLowerCase()] };
  for (const t of [...salesReadTools({ fetcher, directory: { search: async () => [] }, contacts }), ...salesAuditTools({ fetcher, scoreConfig }), ...salesLeadTools()]) registry.register(t);
  const task = await c.task();
  const ids: string[] = [];
  for (const r of rows) {
    if (ids.length >= LEADS_PER_JOB) break;
    const key = dedupeKey(maskContacts(r.name).slice(0, 200), maskContacts(r.city).slice(0, 100), leadContact(r, contacts).domain);
    if (await c.erasedLead(key)) continue;
    const { leadId } = await addLead({ services: task.services } as Parameters<typeof addLead>[0], contacts, r, "import", true);
    const v = await readLead(task.services.domain!, leadId);
    if (!v.blocked && !HAS_DRAFT.has(v.lead.status) && !ids.includes(leadId)) ids.push(leadId);
  }
  if (!ids.length) return { status: "done" };

  const pipeline = new SalesPipeline({
    project: c.company, services: task.services, registry, definitions: await salesDefinitions(registry), fetcher,
    providerFor: (role) => c.provider(STAND_INS[role]),
    ownership: c.ownership, owner: c.owner, offer, now: () => new Date(), concurrency: 1,
    // The company chose the list, so every lead gets a draft; the score is shown beside it.
    scoreThreshold: 0,
    honeytokens: c.honeytokens, spend: c.spend, audit: c.audit,
  });
  const out = await pipeline.run(ids);
  if (out.some((o) => o.outcome === "stopped" || o.outcome === "busy")) return { status: "stopped" };
  const bad = out.find((o) => o.outcome === "spend_cap" || o.outcome === "failed");
  if (bad) {
    const reason: Reason = bad.outcome === "spend_cap" ? "spend_cap" : /provider/.test((bad as { detail: string }).detail) ? "provider" : "failed";
    return { status: "failed", reason };
  }
  return { status: "done" };
};
