import { randomUUID } from "node:crypto";
import type { AgentDefinition } from "../../../src/agents/loader.ts";
import { selectModel } from "../../../src/agents/model-selector.ts";
import { runAgent } from "../../../src/agents/runtime.ts";
import { spendMeter, type SpendStore } from "../../../src/quality/spend.ts";
import { isStoppedError, readStopped, StoppedError } from "../../../src/core/stop.ts";
import { trippedWhere, type HoneytokenGuard } from "../../../src/core/honeytokens.ts";
import type { PriceTable } from "../../../src/providers/pricing.ts";
import type { ModelProvider } from "../../../src/providers/types.ts";
import { recordPromptTrip } from "../../../src/tools/audit-sink.ts";
import { ToolGateway } from "../../../src/tools/gateway.ts";
import type { GatewayEventSink } from "../../../src/tools/types.ts";
import type { ToolRegistry } from "../../../src/tools/registry.ts";
import type { TaskServices } from "../../../src/tools/types.ts";
import type { ReplyChannel } from "./channels.ts";
import { checkReply, type CheckResult, type ReplyDraft } from "./checks.ts";
import type { HandoffReason, InboundHost } from "./host.ts";
import { isOptIn, isOptOut, isUrgent } from "./safety.ts";

/**
 * The inbound responder (add-on G; ADR-0032). Every customer message goes
 * through this one flow, in this order:
 *  1. opt-out and opt-in words, handled in code and recorded at once, even
 *     while another worker is answering this customer;
 *  2. an opted-out customer gets nothing (checked again just before delivery);
 *  3. one owner per conversation (a lead): a second worker waits its turn;
 *  4. urgent symptoms go straight to a person, with a fixed reply, and no
 *     model sees the message;
 *  5. the agent drafts a reply with its four tools;
 *  6. the reply's checks; any failure means the conversation goes to a
 *     person and a fixed holding reply is sent instead;
 *  7. a drafted hold is placed only now, by code;
 *  8. the reply is sent through the client's single-owner lane and the
 *     channel's own rules (the WhatsApp window).
 */
/** One owner per lead: the database's wf.ownerships (Queue has these methods), or MemoryOwnership in tests. */
export type Ownership = {
  ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null>;
  ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean>;
};
type Lane = NonNullable<TaskServices["lane"]>;

export type ResponderDeps = {
  host: InboundHost;
  definition: AgentDefinition;
  registry: ToolRegistry;
  providerFor: (def: AgentDefinition) => ModelProvider;
  prices: PriceTable;
  /** The client's active prompt version (prompts.ts). */
  prompt: (clientId: string) => { version: string; text: string };
  channels: Record<"web_chat" | "whatsapp", ReplyChannel>;
  ownership: Ownership;
  lane: (clientId: string) => Lane;
  /** ADR-0031. No scanner, no run: load it from the database (guardLoader). */
  honeytokens: HoneytokenGuard;
  /**
   * ADR-0045: every model call is checked against the client's monthly cap and
   * recorded as it is settled. In a real run this is the Queue. No store, no run.
   */
  spend: SpendStore;
  /** Every tool call, refusal and trip. In a real run this is AuditSink over the queue (wf.audit_log). */
  audit: GatewayEventSink;
  owner: string;
  now?: () => Date;
};

export type Outcome =
  | { kind: "busy" }
  /** "Stop everything" (ADR-0051): nothing was sent; the conversation waits for a person. */
  | { kind: "stopped"; handoffId: string }
  | { kind: "opted_out" | "opted_in"; reply: string }
  | { kind: "ignored_opted_out" }
  | { kind: "urgent_handoff"; reply: string; handoffId: string }
  | { kind: "sent"; action: ReplyDraft["action"]; reply: string; checks: CheckResult[]; holdKey?: string; promptVersion: string }
  | { kind: "handoff"; reply: string; handoffId: string; reason: HandoffReason; checks: CheckResult[]; promptVersion: string | null };

export const HOLDING_REPLY = (business: string) => `Thank you. A person from ${business} will reply to you shortly.`;
export const OPT_OUT_REPLY = "You will not get any more messages from us. Reply START if you change your mind.";
export const OPT_IN_REPLY = "Welcome back. How can we help?";

export class Responder {
  private readonly d: ResponderDeps;
  private readonly now: () => Date;
  constructor(d: ResponderDeps) {
    if (!d.honeytokens) throw new Error("the responder does not run without a honeytoken scanner");
    if (!d.audit) throw new Error("the responder does not run without an audit sink");
    if (!d.spend) throw new Error("the responder does not run without the spending cap");
    this.d = d;
    this.now = d.now ?? (() => new Date());
  }

  /** ADR-0051: asked before the model, every tool and every send; an error counts as stopped. */
  private stopped(clientId: string): Promise<boolean> {
    return readStopped(this.d.spend.stopped && (() => this.d.spend.stopped!(clientId)));
  }

  /** Nothing is sent while stopped. The message is kept and a person is asked to answer it. */
  private halted(clientId: string, conversationId: string): Outcome {
    const view = this.d.host.forIdentity({ projectId: clientId });
    const h = view.handoff(conversationId, "other", "agents are stopped: nothing was sent; answer this customer yourself");
    return { kind: "stopped", handoffId: h.id };
  }

  async handle(m: { clientId: string; channel: "web_chat" | "whatsapp"; customer: string; text: string }): Promise<Outcome> {
    const view = this.d.host.forIdentity({ projectId: m.clientId });
    const conv = view.openConversation(m.channel, m.customer);
    view.addMessage(conv.id, { from: "customer", text: m.text });
    // 1. Consent, in code, before anything that can be busy: a STOP is never lost.
    if (isOptOut(m.text)) {
      if (conv.optedOut) return { kind: "ignored_opted_out" };
      view.setOptOut(conv.id, true);
      // The choice is recorded either way; while stopped, not even the confirmation is sent.
      if (await this.stopped(m.clientId)) return this.halted(m.clientId, conv.id);
      await this.send(m.clientId, m.channel, conv.id, OPT_OUT_REPLY, true); // the one confirmation, then silence
      return { kind: "opted_out", reply: OPT_OUT_REPLY };
    }
    if (isOptIn(m.text) && conv.optedOut) {
      view.setOptOut(conv.id, false);
      if (await this.stopped(m.clientId)) return this.halted(m.clientId, conv.id);
      await this.send(m.clientId, m.channel, conv.id, OPT_IN_REPLY);
      return { kind: "opted_in", reply: OPT_IN_REPLY };
    }
    // 2. Silence for a customer who opted out.
    if (conv.optedOut) return { kind: "ignored_opted_out" };
    if (await this.stopped(m.clientId)) {
      // Urgent symptoms go to a person as urgent, stopped or not.
      if (isUrgent(m.text)) return { kind: "stopped", handoffId: view.handoff(conv.id, "urgent_symptoms", "urgent symptoms, and agents are stopped: nothing was sent; contact this customer now").id };
      return this.halted(m.clientId, conv.id);
    }
    // 3. One owner per lead.
    let fence: string | null;
    try {
      fence = await this.d.ownership.ownClaim("lead", m.clientId, conv.id, this.d.owner, Math.ceil(this.d.definition.timeoutMs / 1000) + 30);
    } catch (err) {
      if (isStoppedError(err)) return this.halted(m.clientId, conv.id);
      throw err;
    }
    if (fence === null) return { kind: "busy" };
    try {
      return await this.handleOwned(m, conv.id);
    } catch (err) {
      if (isStoppedError(err)) return this.halted(m.clientId, conv.id);
      throw err;
    } finally {
      await this.d.ownership.ownRelease("lead", m.clientId, conv.id, this.d.owner, fence);
    }
  }

  private async handleOwned(m: { clientId: string; channel: "web_chat" | "whatsapp"; text: string }, conversationId: string): Promise<Outcome> {
    const view = this.d.host.forIdentity({ projectId: m.clientId });
    const kb = view.kb;
    const handoffsBefore = view.handoffs().filter((h) => h.conversationId === conversationId).length;
    const optedOut = () => view.conversation(conversationId)!.optedOut;
    if (optedOut()) return { kind: "ignored_opted_out" };
    // 4. Urgent symptoms: a person, at once; no model.
    if (isUrgent(m.text)) {
      const h = view.handoff(conversationId, "urgent_symptoms", "urgent symptoms in the customer's message");
      const reply = `We are passing this to our team right away. Please do not wait for a reply: ${kb.handoff.emergency}.`;
      await this.send(m.clientId, m.channel, conversationId, reply);
      return { kind: "urgent_handoff", reply, handoffId: h.id };
    }
    // 5. The agent drafts a reply.
    const prompt = this.d.prompt(m.clientId);
    const def: AgentDefinition = { ...this.d.definition, instructions: prompt.text };
    const session = new ToolGateway(this.d.registry, this.d.audit).openSession(
      { agentId: def.id, projectId: m.clientId, objectiveId: `inbound:${m.clientId}`, taskId: `inbound:${conversationId}`, grantedPermissions: new Set(def.permissions), quarantined: def.quarantined },
      def.tools, def.outputSchema, { services: { stopped: () => this.stopped(m.clientId) } as TaskServices, honeytokens: this.d.honeytokens },
    );
    const conv = view.conversation(conversationId)!;
    const input = {
      message: m.text,
      history: conv.messages.slice(0, -1).slice(-10).map((x) => ({ from: x.from, text: x.text })),
      channel: m.channel,
      today: this.now().toISOString().slice(0, 10),
    };
    const run = await runAgent({ definition: def, input, provider: this.d.providerFor(def), session, stopped: () => this.stopped(m.clientId), model: selectModel(def), prices: this.d.prices, honeytokens: this.d.honeytokens, meter: spendMeter(this.d.spend, { projectId: m.clientId, agent: def.id, correlation: `inbound:${conversationId}:${randomUUID()}` }) });
    // A trip goes to a person whatever else happened, and is written down even if the customer has opted out.
    const trip = session.honeytoken;
    if (trip && trippedWhere("detail" in run ? String(run.detail) : "") === "prompt") await recordPromptTrip(this.d.audit, session, trip);
    if (trip) return this.toPerson(m, conversationId, "other", `the responder stopped: it reached a honeytoken (${trip.hint})`, [], prompt.version);
    if (optedOut()) return { kind: "ignored_opted_out" }; // STOP arrived meanwhile: nothing is booked or sent
    if (run.status === "stopped") return this.halted(m.clientId, conversationId);
    // ADR-0045: the person is told why, so they can raise the cap.
    if (run.status === "spend_cap") return this.toPerson(m, conversationId, "other", `the responder stopped: ${run.detail}`, [], prompt.version);
    if (run.status !== "submitted") return this.toPerson(m, conversationId, "other", `the responder stopped (${run.status})`, [], prompt.version);
    const draft = run.output as ReplyDraft & { holdKey?: string };
    // 6. Checks, with the drafted hold's date and time allowed in the reply.
    const drafted = draft.holdKey ? this.draftedHold(m.clientId, conversationId, draft.holdKey) : null;
    const checks = checkReply(kb, this.d.host.allKnowledgeBases(), m.text, draft, drafted);
    if (draft.action === "book" && !drafted) checks.push({ check: "inbound.booking_has_hold", ok: false, problems: ["a booking reply needs a drafted hold"] });
    if (drafted && !draft.reply.includes(drafted.start)) checks.push({ check: "inbound.booking_has_hold", ok: false, problems: [`the reply must give the hold's time ${drafted.start}`] });
    if (checks.some((c) => !c.ok)) {
      return this.toPerson(m, conversationId, "check_failed", checks.filter((c) => !c.ok).flatMap((c) => c.problems).join("; "), checks, prompt.version);
    }
    // 7. Place the hold, now that the reply is checked.
    const placed = draft.action === "book" && draft.holdKey ? draft.holdKey : null;
    if (placed) {
      try {
        view.placeHold(conversationId, placed);
      } catch (err) {
        return this.toPerson(m, conversationId, "booking_change", `the hold could not be placed: ${(err as Error).message}`, checks, prompt.version);
      }
    }
    if (draft.action === "handoff" && view.handoffs().filter((h) => h.conversationId === conversationId).length === handoffsBefore) {
      view.handoff(conversationId, "other", "the responder handed off without giving a reason");
    }
    // 8. Send.
    if (!(await this.send(m.clientId, m.channel, conversationId, draft.reply))) {
      if (placed) view.handoff(conversationId, "booking_change", "a hold was placed, but the customer opted out before the reply confirming it was sent");
      return { kind: "ignored_opted_out" };
    }
    return { kind: "sent", action: draft.action, reply: draft.reply, checks, ...(draft.holdKey ? { holdKey: draft.holdKey } : {}), promptVersion: prompt.version };
  }

  private draftedHold(clientId: string, conversationId: string, holdKey: string): { start: string; date: string } | null {
    const view = this.d.host.forIdentity({ projectId: clientId });
    const d = view.draft(holdKey);
    return d && d.conversationId === conversationId ? { start: d.slot.start, date: d.slot.date } : null;
  }

  private async toPerson(m: { clientId: string; channel: "web_chat" | "whatsapp" }, conversationId: string, reason: HandoffReason, note: string, checks: CheckResult[], promptVersion: string | null): Promise<Outcome> {
    const view = this.d.host.forIdentity({ projectId: m.clientId });
    const h = view.handoff(conversationId, reason, note);
    const reply = HOLDING_REPLY(view.kb.business.name);
    if (!(await this.send(m.clientId, m.channel, conversationId, reply))) return { kind: "ignored_opted_out" };
    return { kind: "handoff", reply, handoffId: h.id, reason, checks, promptVersion };
  }

  /**
   * Every reply goes out through the client's single-owner lane (add-on A) and
   * the channel's own rules. Consent is read again here, with nothing between
   * the check and the delivery: false means the customer's choice changed while
   * the reply waited, and nothing was sent. `toOptedOut` is for the one
   * confirmation of a STOP.
   */
  private async send(clientId: string, channel: "web_chat" | "whatsapp", conversationId: string, text: string, toOptedOut = false): Promise<boolean> {
    const view = this.d.host.forIdentity({ projectId: clientId });
    const lane = this.d.lane(clientId);
    const got = await lane.acquire(10_000, 10_000);
    if (!got) throw new Error("the client's send lane stayed busy");
    try {
      if (view.conversation(conversationId)!.optedOut !== toOptedOut) return false;
      if (await this.stopped(clientId)) throw new StoppedError();
      await this.d.channels[channel].deliver(conversationId, text, { lastCustomerAt: view.conversation(conversationId)!.lastCustomerAt, now: this.now() });
      view.addMessage(conversationId, { from: "business", text });
      return true;
    } finally {
      await lane.release(got.fence);
    }
  }
}
