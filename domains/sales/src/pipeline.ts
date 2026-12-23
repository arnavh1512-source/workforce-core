import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { buildDefinition, type AgentDefinition } from "../../../src/agents/loader.ts";
import { selectModel } from "../../../src/agents/model-selector.ts";
import { runAgent } from "../../../src/agents/runtime.ts";
import { spendMeter, type SpendStore } from "../../../src/quality/spend.ts";
import { isStoppedError, readStopped } from "../../../src/core/stop.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../src/providers/pricing.ts";
import type { ModelProvider } from "../../../src/providers/types.ts";
import { ToolGateway, type ToolSession } from "../../../src/tools/gateway.ts";
import { HoneytokenTripped, trippedWhere, type HoneytokenGuard } from "../../../src/core/honeytokens.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import type { GatewayEventSink, TaskServices } from "../../../src/tools/types.ts";
import type { SiteAudit } from "./audit.ts";
import { recordPromptTrip } from "../../../src/tools/audit-sink.ts";
import { maskContacts, type ContactSecret } from "./contact.ts";
import { storeDraft } from "./drafts.ts";
import type { Offer } from "./offer.ts";
import { readLead, recordAudit, recordScore } from "./record.ts";
import type { LeadScore } from "./score.ts";
import { salesAuditTools, salesLeadTools, salesReadTools } from "./tools.ts";
import type { CheckResult } from "./verification/checks.ts";
import type { BusinessDirectory, PoliteFetcher } from "./web.ts";

/**
 * The Sales pipeline (batch 5; ADR-0034). Six roles, fewest tools each:
 *   researcher        read_lead, fetch_public_page     model
 *   auditor           site_audit                       no model (deterministic)
 *   scorer            lead_score                       no model (deterministic)
 *   drafter           read_lead                        model
 *   reviewer          read_lead                        model (advises only)
 *   follow-up planner read_lead                        model
 * No role holds a tool that sends, approves or marks anything sent; agents
 * read and submit, and this code records their results (untrusted) under the
 * lead's single owner. Up to 6 leads run at once per client; one lead's steps
 * run one after another, by one owner. Irreversible steps (approve, "I sent
 * it manually", outcomes) are a person's, in the console, through the
 * client's single-owner lane (ADR-0028).
 */
export const ROLES = ["researcher", "auditor", "scorer", "drafter", "reviewer", "followup-planner"] as const;
export type Role = (typeof ROLES)[number];
export const MODEL_ROLES: readonly Role[] = ["researcher", "drafter", "reviewer", "followup-planner"];
export const MAX_CONCURRENCY = 6;
export const LEAD_SCOPE = "sales_lead";
export const AGENTS_DIR = join(import.meta.dirname, "../agents");

export type Ownership = {
  ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null>;
  ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean>;
};

export function salesRegistry(deps: { fetcher: PoliteFetcher; directory: BusinessDirectory; contacts: ContactSecret; now?: () => Date }): ToolRegistry {
  const r = new ToolRegistry();
  for (const t of [...salesReadTools(deps), ...salesAuditTools({ fetcher: deps.fetcher, ...(deps.now ? { now: deps.now } : {}) }), ...salesLeadTools()]) r.register(t);
  return r;
}

export async function salesDefinitions(registry: ToolRegistry): Promise<Record<Role, AgentDefinition>> {
  const out = {} as Record<Role, AgentDefinition>;
  for (const f of readdirSync(AGENTS_DIR).filter((x) => x.endsWith(".json"))) {
    const def = await buildDefinition(JSON.parse(readFileSync(join(AGENTS_DIR, f), "utf8")), f, AGENTS_DIR, { registry });
    out[def.id.replace(/^sales-/, "") as Role] = def;
  }
  return out;
}

export type PipelineDeps = {
  project: string;
  services: TaskServices;
  registry: ToolRegistry;
  definitions: Record<Role, AgentDefinition>;
  fetcher: PoliteFetcher;
  providerFor: (role: Role) => ModelProvider;
  ownership: Ownership;
  owner: string;
  offer: Offer;
  now: () => Date;
  concurrency?: number;
  scoreThreshold?: number;
  maxDraftAttempts?: number;
  /** ADR-0031. No scanner, no run: load it from the database (guardLoader). A trip stops the whole run. */
  honeytokens: HoneytokenGuard;
  /**
   * ADR-0045: every model call is checked against the client's monthly cap and
   * recorded as it is settled. In a real run this is the Queue. No store, no run.
   */
  spend: SpendStore;
  /** Every tool call, refusal and trip. In a real run this is AuditSink over the queue (wf.audit_log). */
  audit: GatewayEventSink;
  /** So the caller can alert a person and cancel the objective. */
  onHoneytoken?: (area: string, hint: string, where: "prompt" | "tool_result") => Promise<void>;
};

export type LeadOutcome =
  | { leadId: string; outcome: "busy" | "blocked" }
  /** The monthly cap refused a call; the lead is left as it was for a person to run again. */
  | { leadId: string; outcome: "spend_cap"; detail: string }
  /** "Stop everything" (ADR-0051): the lead is left as it was, to be run again. */
  | { leadId: string; outcome: "stopped" }
  | { leadId: string; outcome: "scored_low"; score: number }
  | { leadId: string; outcome: "drafted" | "needs_owner"; score: number; drafts: Array<{ id: string; version: number; checks: CheckResult[] }>; review: string[] }
  | { leadId: string; outcome: "failed"; step: Role; detail: string };

export class SalesPipeline {
  private readonly d: PipelineDeps;
  private active = 0;
  maxActive = 0;
  /** Set by the first trip; nothing runs after it. */
  private tripped: HoneytokenTripped | null = null;
  /** Set when the monthly cap refuses a call: no further call is tried in this run. */
  private capped: string | null = null;
  readonly prices = new PriceTable(ANTHROPIC_PRICES);
  constructor(d: PipelineDeps) {
    if ((d.concurrency ?? MAX_CONCURRENCY) > MAX_CONCURRENCY || (d.concurrency ?? 1) < 1) throw new Error(`sales concurrency must be 1 to ${MAX_CONCURRENCY}`);
    for (const r of ROLES) if (!d.definitions[r]) throw new Error(`missing role ${r}`);
    if (!d.honeytokens) throw new Error("the sales pipeline does not run without a honeytoken scanner");
    if (!d.audit) throw new Error("the sales pipeline does not run without an audit sink");
    if (!d.spend) throw new Error("the sales pipeline does not run without the spending cap");
    this.d = d;
  }

  /** After a run or call: a planted token stops everything. A trip in a prompt leaves no gateway event, so it is written here. */
  private async stopIfTripped(session: ToolSession, detail: string): Promise<void> {
    const m = session.honeytoken;
    if (!m) return;
    const where = trippedWhere(detail);
    this.tripped ??= new HoneytokenTripped(m, where);
    if (where === "prompt") await recordPromptTrip(this.d.audit, session, m);
    await this.d.onHoneytoken?.(m.area, m.hint, where);
    throw this.tripped;
  }

  private session(role: Role, leadId: string): ToolSession {
    const def = this.d.definitions[role];
    if (this.tripped) throw this.tripped;
    return new ToolGateway(this.d.registry, this.d.audit).openSession(
      { agentId: def.id, projectId: this.d.project, objectiveId: `sales:${this.d.project}`, taskId: `sales:${role}:${leadId}`, grantedPermissions: new Set(def.permissions), quarantined: false },
      def.tools, def.outputSchema, { services: { ...this.d.services, stopped: () => this.stopped() }, honeytokens: this.d.honeytokens },
    );
  }

  /** ADR-0051: asked before every tool call and model call; an error counts as stopped. */
  private stopped(): Promise<boolean> {
    return readStopped(this.d.spend.stopped && (() => this.d.spend.stopped!(this.d.project)));
  }

  /** A model role: run the agent; its output is untrusted whenever it read untrusted content. */
  private async agent(role: Role, leadId: string, input: unknown): Promise<{ ok: true; output: unknown } | { ok: false; detail: string }> {
    const def = this.d.definitions[role];
    const session = this.session(role, leadId);
    const r = await runAgent({ definition: def, input, provider: this.d.providerFor(role), session, model: selectModel(def), prices: this.prices, honeytokens: this.d.honeytokens, stopped: () => this.stopped(), meter: spendMeter(this.d.spend, { projectId: this.d.project, agent: def.id, correlation: `sales:${role}:${leadId}:${randomUUID()}` }) });
    if (r.status === "spend_cap") this.capped = r.detail;
    await this.stopIfTripped(session, "detail" in r ? String(r.detail) : "");
    return r.status === "submitted" ? { ok: true, output: r.output } : { ok: false, detail: `${r.status}${"detail" in r ? `: ${r.detail}` : ""}` };
  }

  /** A deterministic role: its one tool, under its own identity and permissions, without a model. */
  private async tool<T>(role: Role, leadId: string): Promise<T | { refused: string }> {
    const def = this.d.definitions[role];
    const session = this.session(role, leadId);
    const r = await session.invoke(def.tools[0]!, { leadId });
    await this.stopIfTripped(session, "tool results");
    if (r.status !== "ok") throw new Error(`${def.tools[0]} ${r.status}: ${"refusal" in r ? r.refusal.message : "message" in r ? r.message : ""}`);
    return r.data as T | { refused: string };
  }

  async run(leadIds: readonly string[]): Promise<LeadOutcome[]> {
    const limit = this.d.concurrency ?? MAX_CONCURRENCY;
    const out: LeadOutcome[] = new Array(leadIds.length);
    let next = 0;
    const worker = async () => {
      while (next < leadIds.length && !this.tripped) {
        const i = next++;
        this.active++;
        this.maxActive = Math.max(this.maxActive, this.active);
        try {
          out[i] = await this.owned(leadIds[i]!);
        } finally {
          this.active--;
        }
      }
    };
    if (this.tripped) throw this.tripped;
    this.capped = null;
    // Every worker is let finish, so no lead is left owned when the caller hears of a failure.
    const ended = await Promise.allSettled(Array.from({ length: Math.min(limit, leadIds.length) }, worker));
    if (this.tripped) throw this.tripped;
    const failure = ended.find((e) => e.status === "rejected");
    if (failure) throw failure.reason;
    return out;
  }

  /** The lead is owned for as long as its runs may take (ADR-0045): a second worker must not take it over mid-run. */
  private leadTtl(...roles: Role[]): number {
    const attempts = this.d.maxDraftAttempts ?? 2;
    const seconds = roles.reduce((n, r) => n + (this.d.definitions[r].timeoutMs / 1000) * (r === "drafter" || r === "reviewer" ? attempts : 1), 0);
    return Math.min(3600, Math.ceil(seconds) + 60); // 3600 is the database's limit
  }

  /** One owner per lead: another worker holding it means "busy", never a second pass. */
  private async owned(leadId: string): Promise<LeadOutcome> {
    if (await this.stopped()) return { leadId, outcome: "stopped" };
    let fence: string | null;
    try {
      fence = await this.d.ownership.ownClaim(LEAD_SCOPE, this.d.project, leadId, this.d.owner, this.leadTtl("researcher", "drafter", "reviewer"));
    } catch (err) {
      if (isStoppedError(err)) return { leadId, outcome: "stopped" };
      throw err;
    }
    if (fence === null) return { leadId, outcome: "busy" };
    try {
      if (this.capped) return { leadId, outcome: "spend_cap", detail: this.capped };
      const out = await this.process(leadId);
      // Whatever a stop interrupted is reported as stopped, not as a failure.
      if (out.outcome === "failed" && (await this.stopped())) return { leadId, outcome: "stopped" };
      return out.outcome === "failed" && this.capped ? { leadId, outcome: "spend_cap", detail: this.capped } : out;
    } catch (err) {
      if (isStoppedError(err) || (await this.stopped())) return { leadId, outcome: "stopped" };
      throw err;
    } finally {
      await this.d.ownership.ownRelease(LEAD_SCOPE, this.d.project, leadId, this.d.owner, fence);
    }
  }

  private async process(leadId: string): Promise<LeadOutcome> {
    const dom = this.d.services.domain!;
    let v = await readLead(dom, leadId);
    if (v.blocked) return { leadId, outcome: "blocked" };
    // Research: facts only from pages this pipeline actually fetched, with their fetch time.
    if (v.lead.status === "new") {
      const r = await this.agent("researcher", leadId, { leadId });
      if (!r.ok) return { leadId, outcome: "failed", step: "researcher", detail: r.detail };
      const facts = (r.output as { facts: Array<{ kind: string; value: string; sourceUrl: string }> }).facts;
      let kept = 0;
      for (const f of facts) {
        const at = this.d.fetcher.fetched.get(f.sourceUrl);
        if (!at) continue; // a page nobody fetched: not a fact
        // Never store a full phone number or email, whatever the agent wrote.
        const kind = maskContacts(f.kind) === f.kind ? f.kind : "fact";
        await dom.call("d_sales_fact_add", [leadId, kind, maskContacts(f.value), f.sourceUrl, at], { untrusted: true });
        kept++;
      }
      await dom.call("d_sales_event", [leadId, "researched", { facts: kept, dropped: facts.length - kept }], { untrusted: true });
    }
    const audit = await this.tool<SiteAudit>("auditor", leadId);
    if ("refused" in audit) return { leadId, outcome: "blocked" };
    await recordAudit(dom, leadId, audit);
    const score = await this.tool<LeadScore>("scorer", leadId);
    if ("refused" in score) return { leadId, outcome: "blocked" };
    await recordScore(dom, leadId, score);
    if (score.score < (this.d.scoreThreshold ?? 50)) return { leadId, outcome: "scored_low", score: score.score };
    // Draft, check, review; at most maxDraftAttempts drafts, then the owner decides.
    const drafts: Array<{ id: string; version: number; checks: CheckResult[] }> = [];
    let feedback: string[] = [];
    let review: string[] = [];
    for (let attempt = 0; attempt < (this.d.maxDraftAttempts ?? 2); attempt++) {
      const r = await this.agent("drafter", leadId, { leadId, channel: "email", offer: this.d.offer, feedback });
      if (!r.ok) return { leadId, outcome: "failed", step: "drafter", detail: r.detail };
      const stored = await storeDraft(dom, leadId, r.output, this.d.offer);
      if ("refused" in stored) return { leadId, outcome: "blocked" };
      drafts.push(stored);
      const rv = await this.agent("reviewer", leadId, { leadId, draft: r.output as object, checks: stored.checks });
      if (!rv.ok) return { leadId, outcome: "failed", step: "reviewer", detail: rv.detail };
      const decision = rv.output as { decision: "ready_for_owner" | "revise"; notes: string[] };
      review = decision.notes;
      const failed = stored.checks.filter((c) => !c.ok).flatMap((c) => c.problems);
      // The reviewer advises; a failed check always means another attempt, whatever it says.
      if (decision.decision === "ready_for_owner" && failed.length === 0) return { leadId, outcome: "drafted", score: score.score, drafts, review };
      feedback = [...failed, ...decision.notes].slice(0, 10);
    }
    v = await readLead(dom, leadId);
    return { leadId, outcome: "needs_owner", score: score.score, drafts, review };
  }

  /**
   * Follow-ups for leads the owner contacted: at most 2, at least 4 days
   * after the last message, never after a reply, an outcome or a stop. The
   * planner proposes; this code enforces; nothing is sent.
   */
  async planFollowUps(leadIds: readonly string[], today: string): Promise<Array<{ leadId: string; planned: string | null; why: string }>> {
    const dom = this.d.services.domain!;
    const out: Array<{ leadId: string; planned: string | null; why: string }> = [];
    this.capped = null;
    for (const leadId of leadIds) {
      if (this.capped) {
        out.push({ leadId, planned: null, why: this.capped });
        continue;
      }
      if (await this.stopped()) {
        out.push({ leadId, planned: null, why: "agents are stopped" });
        continue;
      }
      const fence = await this.d.ownership.ownClaim(LEAD_SCOPE, this.d.project, leadId, this.d.owner, this.leadTtl("followup-planner"));
      if (fence === null) {
        out.push({ leadId, planned: null, why: "busy" });
        continue;
      }
      try {
        const v = await readLead(dom, leadId);
        if (v.blocked || v.lead.status !== "sent_manually") {
          out.push({ leadId, planned: null, why: `status ${v.blocked ? "do_not_contact" : v.lead.status}` });
          continue;
        }
        const planned = v.events.filter((e) => e.kind === "followup_planned").length;
        if (planned >= 2) {
          out.push({ leadId, planned: null, why: "already followed up twice" });
          continue;
        }
        const r = await this.agent("followup-planner", leadId, { leadId, today });
        if (!r.ok) {
          out.push({ leadId, planned: null, why: `planner failed: ${r.detail}` });
          continue;
        }
        const p = r.output as { followUpOn: string | null; note: string };
        const lastSent = v.events.filter((e) => e.kind === "sent_manually" || e.kind === "followup_planned").map((e) => String((e.detail as { on?: string }).on ?? e.at).slice(0, 10)).sort().at(-1)!;
        const earliest = new Date(`${lastSent}T00:00:00Z`);
        earliest.setUTCDate(earliest.getUTCDate() + 4);
        if (!p.followUpOn) out.push({ leadId, planned: null, why: "planner proposed none" });
        else if (p.followUpOn < earliest.toISOString().slice(0, 10) || p.followUpOn < today) out.push({ leadId, planned: null, why: `too soon: not before ${earliest.toISOString().slice(0, 10)}` });
        else {
          await dom.call("d_sales_event", [leadId, "followup_planned", { on: p.followUpOn, note: maskContacts(p.note).slice(0, 300) }], { untrusted: true });
          out.push({ leadId, planned: p.followUpOn, why: "planned" });
        }
      } finally {
        await this.d.ownership.ownRelease(LEAD_SCOPE, this.d.project, leadId, this.d.owner, fence);
      }
    }
    return out;
  }
}
