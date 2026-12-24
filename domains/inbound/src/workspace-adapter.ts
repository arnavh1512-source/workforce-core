import { ANTHROPIC_PRICES, PriceTable } from "../../../src/providers/pricing.ts";
import { MemoryLanes } from "../../../src/tools/lane.ts";
import { deskInfo } from "../../../src/workspace/agent-info.ts";
import type { Adapter } from "../../../src/workspace/runner.ts";
import { FakeWebChat, FakeWhatsApp } from "./channels.ts";
import { carefulAgent } from "./fakes/careful-agent.ts";
import { InboundHost } from "./host.ts";
import { kbEntries, type KnowledgeBase } from "./kb.ts";
import { MemoryOwnership } from "./ownership.ts";
import { Responder } from "./responder.ts";
import { inboundRuntime } from "./runtime.ts";

/**
 * Front desk (ADR-0057): a pasted or test message answered from the company's own
 * information, by the responder as it is. No channel is connected: its "send"
 * lands in memory here, and what a person gets is a draft in Outcome.
 */
export const frontDeskAdapter: Adapter = async (c) => {
  const host = new InboundHost();
  let kb: KnowledgeBase;
  try {
    host.register(deskInfo(c.company, c.job.info));
    kb = host.forIdentity({ projectId: c.company }).kb;
  } catch {
    return { status: "failed", reason: "bad_info" };
  }
  const { registry, definition } = await inboundRuntime(host);
  const lanes = new MemoryLanes();
  let cited: string[] = [];
  const responder = new Responder({
    host, definition, registry, prices: new PriceTable(ANTHROPIC_PRICES),
    channels: { web_chat: new FakeWebChat(), whatsapp: new FakeWhatsApp() },
    // What the model cited, for the sources of the draft.
    providerFor: () => {
      const p = c.provider(() => carefulAgent);
      return {
        id: p.id, live: p.live, ...(p.countTokens ? { countTokens: p.countTokens.bind(p) } : {}),
        generate: async (r, o) => {
          const reply = await p.generate(r, o);
          for (const part of reply.content) if (part.type === "tool_call" && part.name === "submit_result") cited = (part.input as { citations?: string[] }).citations ?? [];
          return reply;
        },
      };
    },
    prompt: () => ({ version: "v1", text: definition.instructions }),
    ownership: new MemoryOwnership(), lane: (company) => lanes.for(company),
    honeytokens: c.honeytokens, spend: c.spend, audit: c.audit, owner: c.owner,
  });
  const out = await responder.handle({ clientId: c.company, channel: "web_chat", customer: c.job.job, text: c.job.question ?? "" });
  if (out.kind === "stopped") return { status: "stopped" };
  if (out.kind === "busy" || out.kind === "ignored_opted_out") return { status: "failed", reason: "failed" };

  let why: string | null = null;
  if (out.kind === "handoff" || out.kind === "urgent_handoff") {
    const note = host.forIdentity({ projectId: c.company }).handoffs().at(-1)!.note;
    // A responder that could not run has no draft to show.
    if (note.startsWith("the responder stopped:") && note.includes("spending cap")) return { status: "failed", reason: "spend_cap" };
    if (note.startsWith("the responder stopped (")) return { status: "failed", reason: "provider" };
    why = note;
  }
  if (out.kind === "sent" && out.action === "handoff") why = "the message needs a person";
  const sources = kbEntries(kb).filter((e) => cited.includes(e.id)).map((e) => ({ label: e.text.slice(0, 200) }));
  return {
    status: "answer",
    work: {
      kind: "text",
      title: "Draft reply to a customer's message",
      answer: why ? "A person should answer this one. A short holding reply is drafted. Nothing has been sent." : "A reply is drafted from your own information. Nothing has been sent.",
      saving: "Cannot be said yet, because the minutes a reply takes by hand are not recorded.",
      nextStep: why ? "Answer this customer yourself. Use the draft only as a first line." : "Read it, change what is wrong, then send it yourself.",
      sources: sources.length ? sources : [{ label: "The message you gave" }],
      // The draft is last: that is the text a person copies or changes.
      sections: [...(why ? [{ heading: "Why a person should answer", text: why }] : []), { heading: "Draft", text: out.reply }],
      agent: "Front desk responder", level: "entry",
    },
  };
};
