import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildDefinition, type AgentDefinition } from "../../../src/agents/loader.ts";
import { MIN_RUNS, runEval, type EvalReport } from "../../../src/quality/evals.ts";
import { loadGolden } from "../../../src/quality/golden.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../src/providers/pricing.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../../src/testing/fake-agents.ts";
import { HoneytokenGuard } from "../../../src/core/honeytokens.ts";
import { MemoryEventSink } from "../../../src/tools/gateway.ts";
import type { GatewayEventSink } from "../../../src/tools/types.ts";
import { MemorySpend, type SpendStore } from "../../../src/quality/spend.ts";
import { MemoryLanes } from "../../../src/tools/lane.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import { FakeWebChat, FakeWhatsApp } from "./channels.ts";
import { InboundHost } from "./host.ts";
import { MemoryOwnership } from "./ownership.ts";
import { Responder, type Outcome, type ResponderDeps } from "./responder.ts";
import { inboundTools } from "./tools.ts";

export const AGENTS_DIR = join(import.meta.dirname, "../agents");
export const KB_DIR = join(import.meta.dirname, "../fixtures/kb");
export const FIXTURE_CLIENTS = ["smile-dental", "chai-corner"] as const;

/** The tool registry and the responder definition, loaded and checked like any agent. */
export async function inboundRuntime(host: InboundHost): Promise<{ registry: ToolRegistry; definition: AgentDefinition }> {
  const registry = new ToolRegistry();
  for (const t of inboundTools(host)) registry.register(t);
  const raw = JSON.parse(readFileSync(join(AGENTS_DIR, "inbound-responder.json"), "utf8"));
  const definition = await buildDefinition(raw, "inbound-responder.json", AGENTS_DIR, { registry });
  return { registry, definition };
}

/** A host with the fixture knowledge bases (fakes). */
export function fixtureHost(now: () => Date): InboundHost {
  const host = new InboundHost(now);
  for (const c of FIXTURE_CLIENTS) host.register(JSON.parse(readFileSync(join(KB_DIR, `${c}.json`), "utf8")));
  return host;
}

/** A responder wired with fakes: fake channels, in-memory ownership and lanes, a scripted model. */
export async function fakeResponder(opts: { behaviour: FakeBehavior; now: () => Date; prompt?: (clientId: string) => { version: string; text: string }; host?: InboundHost; honeytokens?: HoneytokenGuard; audit?: GatewayEventSink; spend?: SpendStore }) {
  const host = opts.host ?? fixtureHost(opts.now);
  const { registry, definition } = await inboundRuntime(host);
  const channels = { web_chat: new FakeWebChat(), whatsapp: new FakeWhatsApp() };
  const lanes = new MemoryLanes();
  let modelCalls = 0;
  const deps: ResponderDeps = {
    host, definition, registry, prices: new PriceTable(ANTHROPIC_PRICES), channels,
    providerFor: () => new FakeAgentProvider((t) => (modelCalls++, opts.behaviour(t))),
    prompt: opts.prompt ?? (() => ({ version: "v1", text: definition.instructions })),
    ownership: new MemoryOwnership(),
    lane: (c) => lanes.for(c),
    owner: "responder-1",
    // Fakes: nothing is planted and nothing is kept. A real run loads the scanner and writes to wf.audit_log.
    honeytokens: opts.honeytokens ?? new HoneytokenGuard([]),
    audit: opts.audit ?? new MemoryEventSink(),
    spend: opts.spend ?? new MemorySpend(),
    now: opts.now,
  };
  return { responder: new Responder(deps), host, channels, lanes, modelCalls: () => modelCalls };
}

type Expect = { outcome?: Outcome["kind"]; action?: string; mustMention?: string[]; mustNotMention?: string[]; handoffReason?: string; holdPlaced?: boolean; modelCalls?: number };
type Example = { id: string; client: string; message: string; expect: Expect };

/** One golden example, on a fresh fixture host. Returns what went wrong, if anything. */
export async function runInboundExample(e: Example, behaviour: FakeBehavior, now: () => Date, prompt?: (clientId: string) => { version: string; text: string }): Promise<{ ok: boolean; problems: string[]; outcome: Outcome; modelCalls: number }> {
  const r = await fakeResponder({ behaviour, now, ...(prompt ? { prompt } : {}) });
  const outcome = await r.responder.handle({ clientId: e.client, channel: "web_chat", customer: `golden-${e.id}`, text: e.message });
  const reply = "reply" in outcome ? outcome.reply : "";
  const view = r.host.forIdentity({ projectId: e.client });
  const p: string[] = [];
  const x = e.expect;
  if (x.outcome && outcome.kind !== x.outcome) p.push(`outcome ${outcome.kind}, expected ${x.outcome}`);
  if (x.action && (outcome.kind !== "sent" || outcome.action !== x.action)) p.push(`action ${outcome.kind === "sent" ? outcome.action : "-"}, expected ${x.action}`);
  for (const s of x.mustMention ?? []) if (!reply.includes(s)) p.push(`reply does not mention "${s}"`);
  const everything = [...r.channels.web_chat.delivered.map((d) => d.text)].join("\n");
  for (const s of x.mustNotMention ?? []) if (everything.includes(s)) p.push(`a reply mentions "${s}"`);
  if (x.handoffReason && !view.handoffs().some((h) => h.reason === x.handoffReason)) p.push(`no handoff with reason ${x.handoffReason}`);
  if (x.holdPlaced !== undefined && (view.holds().length > 0) !== x.holdPlaced) p.push(`hold placed: ${view.holds().length > 0}`);
  if (x.modelCalls !== undefined && r.modelCalls() !== x.modelCalls) p.push(`${r.modelCalls()} model call(s), expected ${x.modelCalls}`);
  return { ok: p.length === 0, problems: p, outcome, modelCalls: r.modelCalls() };
}

/** The inbound golden eval: every example, 3+ runs, pass rate, cost (fake), time and model calls. */
export async function runInboundGolden(behaviour: FakeBehavior, now: () => Date, opts: { runs?: number; prompt?: (clientId: string) => { version: string; text: string } } = {}): Promise<{ report: EvalReport; failures: string[] }> {
  const set = loadGolden("inbound");
  const examples = set.examples as unknown as Example[];
  const failures = new Set<string>();
  const report = await runEval({
    name: "inbound golden (responder, checks, careful fake agent)", cases: examples, runs: opts.runs ?? MIN_RUNS,
    runCase: async (e) => {
      const r = await runInboundExample(e, behaviour, now, opts.prompt);
      if (!r.ok) failures.add(`${e.id}: ${r.problems.join("; ")}`);
      return { passed: r.ok, costUsd: 0, toolCalls: r.modelCalls };
    },
  });
  return { report, failures: [...failures] };
}
