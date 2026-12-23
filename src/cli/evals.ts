/**
 * Add-on F: the core evals, in fake mode.
 *   pnpm evals:run             print the log
 *   pnpm evals:run -- --write  also write docs/quality/eval-log.md
 * 1. The verifier eval over the seeded corpus (the core golden set): caught,
 *    missed and false alarms with their spread over 3 runs, cost, time, calls.
 * 2. Effort levels compared for one role on the replay provider (synthesized
 *    cassettes from a fake whose answers depend on the effort it is asked for).
 * 3. Cases every configuration passes: candidates a person may retire.
 * Fake numbers measure the wiring, not a model (ADR-0019). M1 reruns this with
 * recorded cassettes.
 */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { comparePlaybooks, compareEffort, saturatedCases, verifierEval, type EvalReport, type VerifierEvalReport } from "../quality/evals.ts";
import { SynthesizingProvider } from "../quality/fold.ts";
import { loadDefinitions } from "../agents/loader.ts";
import { tokensOf } from "../agents/playbooks.ts";
import { runAgent } from "../agents/runtime.ts";
import { MemoryEventSink, ToolGateway } from "../tools/gateway.ts";
import { ToolRegistry } from "../tools/registry.ts";
import { fakeVoters, quorumDecision } from "../quality/verification.ts";
import type { Effort, GenerateRequest, ModelProvider } from "../providers/types.ts";
import { FAKE_MODEL, FAKE_PRICES, FakeAgentProvider } from "../testing/fake-agents.ts";
import { SEEDED_CASES } from "../testing/seeded-corpus.ts";
import { evaluateBasic } from "../verification/acceptance.ts";
import type { Criterion } from "../verification/checks.ts";
import type { Deliverable } from "../queue/queue.ts";

export type EffortCase = { id: string; numbers: number[] };
export const EFFORT_CASES: EffortCase[] = [
  { id: "e1", numbers: [40, 70] }, { id: "e2", numbers: [10, 20] }, { id: "e3", numbers: [99, 2] }, { id: "e4", numbers: [5, 5, 5] },
  { id: "e5", numbers: [60, 30, 30] }, { id: "e6", numbers: [1, 1] }, { id: "e7", numbers: [250, 3] }, { id: "e8", numbers: [7, 8] },
  { id: "e9", numbers: [33, 33, 33, 33] }, { id: "e10", numbers: [12, 0] },
];
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const request = (c: EffortCase, effort: Effort): GenerateRequest => ({
  model: FAKE_MODEL, system: "Add the numbers and say whether the total is above 100.", maxOutputTokens: 200, effort,
  messages: [{ role: "user", content: [{ type: "text", text: `Your task input, as JSON:\n${JSON.stringify({ numbers: c.numbers })}` }] }],
});
/** The fake role: at low effort it skips the judgement on long lists. */
const behaviour = new FakeAgentProvider((t) => {
  const n: number[] = t.input.numbers;
  const total = sum(n);
  const judged = t.request.effort === "low" && n.length > 2 ? "" : ` ${total > 100 ? "above 100" : "not above 100"}`;
  return { text: `Total: ${total}.${judged}` };
});
const answer = async (p: ModelProvider, c: EffortCase, effort: Effort) => {
  const r = await p.generate(request(c, effort));
  const text = r.content.map((x) => (x.type === "text" ? x.text : "")).join("");
  const t = sum(c.numbers);
  return { passed: text.includes(`Total: ${t}.`) && text.includes(t > 100 ? "above 100" : "not above 100"), costUsd: FAKE_PRICES.cost(FAKE_MODEL, r.usage), toolCalls: 1 }; // one model call
};

/** ADR-0046: the worker with and without its playbooks, on fakes. Never a real model. */
export async function playbookEval(dir: string = join(import.meta.dirname, "../../definitions/agents")) {
  const registry = new ToolRegistry();
  const load = async (enabled: boolean) => (await loadDefinitions(dir, { registry, playbooks: { enabled, off: [] } })).get("worker")!;
  const defs = { on: await load(true), off: await load(false) };
  const promptChars = { on: 0, off: 0 };
  const report = await comparePlaybooks({
    name: "worker", cases: EFFORT_CASES,
    run: async (on, c) => {
      const def = on ? defs.on : defs.off;
      const fake = new FakeAgentProvider((t) => {
        promptChars[on ? "on" : "off"] = t.request.system!.length;
        return { submit: { status: "completed", result: `Total: ${sum(c.numbers)}.` } };
      });
      const session = new ToolGateway(registry, new MemoryEventSink()).openSession({ agentId: def.id, projectId: "eval", objectiveId: "eval", taskId: c.id, grantedPermissions: new Set(), quarantined: false }, def.tools, def.outputSchema);
      const input = { objective: "Add the numbers", hardConstraints: ["Be exact"], task: JSON.stringify(c.numbers), acceptanceCriteria: [{ id: "c1", text: "The total is right" }], inputs: [] };
      const r = await runAgent({ definition: def, input, provider: fake, session, model: { provider: "fake", model: FAKE_MODEL, tier: "medium", justification: null }, prices: FAKE_PRICES });
      return { passed: r.status === "submitted", costUsd: r.state.costUsd, toolCalls: r.state.turns };
    },
  });
  return { ...report, promptChars, versions: defs.on.playbookVersions ?? [] };
}

export async function coreEvals(): Promise<{ verifier: VerifierEvalReport[]; effort: Array<{ effort: Effort; report: EvalReport }>; saturated: string[]; playbooks: Awaited<ReturnType<typeof playbookEval>> }> {
  const basic = (d: Deliverable, cr: Criterion[]) => evaluateBasic(d.content, cr, "acceptance_checks", new Map(d.artifacts.map((a) => [a.name, a.content])));
  const verifier = [
    await verifierEval({ name: "acceptance checks (deterministic)", cases: SEEDED_CASES, judgeFor: () => ({ judge: basic, meter: () => ({ costUsd: 0, toolCalls: 0 }) }) }),
    await verifierEval({
      name: "quorum of 3 fake voters (2 must agree)", cases: SEEDED_CASES,
      judgeFor: () => {
        let calls = 0;
        return {
          judge: async (d, cr) => {
            calls += 3;
            return quorumDecision(fakeVoters(basic, [[], ["c3"], ["c2", "c3"]]), d, cr, 2);
          },
          meter: () => ({ costUsd: 0, toolCalls: calls }),
        };
      },
    }),
  ];
  const levels: Array<{ effort: Effort; cassette: ReturnType<SynthesizingProvider["cassette"]> }> = [];
  for (const effort of ["low", "medium", "high"] as const) {
    const p = new SynthesizingProvider(behaviour);
    for (const c of EFFORT_CASES) await p.generate(request(c, effort));
    levels.push({ effort, cassette: p.cassette(`worker at effort ${effort} (synthesized from a fake)`) });
  }
  const effort = await compareEffort({ role: "worker", cases: EFFORT_CASES, levels, run: (p, e, c) => answer(p, c, e) });
  return { verifier, effort, saturated: saturatedCases(effort.map((x) => x.report)), playbooks: await playbookEval() };
}

export function renderEvalLog(r: Awaited<ReturnType<typeof coreEvals>>, when: string): string {
  const s = (x: { mean: number; spread: number }, d = 2) => `${x.mean.toFixed(d)} (±${x.spread.toFixed(d)})`;
  return [
    "# Evals (core)",
    "",
    `Generated by \`pnpm evals:run\` on ${when}. Fake mode: deterministic judges and a synthesized replay; these numbers measure the wiring, not a model (ADR-0019). Every eval runs 3 or more times and reports its spread, cost, time and calls. M1 reruns this with recorded cassettes.`,
    "",
    "## Verifier eval (seeded corpus: 10 known-bad, 5 clean)",
    "",
    "| Judge | Runs | Caught | Missed | False alarms | Recall | False-positive rate | Cost (USD) | Model and tool calls | Time (ms) | Ever missed | Ever false alarm |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...r.verifier.map((v) => `| ${v.name} | ${v.runs} | ${s(v.caught, 1)} | ${s(v.missed, 1)} | ${s(v.falseAlarms, 1)} | ${s(v.recall)} | ${s(v.falsePositiveRate)} | ${s(v.costUsd, 6)} | ${s(v.toolCalls, 0)} | ${s(v.timeMs)} | ${v.everMissed.join(", ") || "none"} | ${v.everFalseAlarm.join(", ") || "none"} |`),
    "",
    "## Effort levels for the worker role (replay provider)",
    "",
    "| Effort | Runs | Pass rate | Cost (USD) | Model and tool calls | Time (ms) |",
    "| --- | --- | --- | --- | --- | --- |",
    ...r.effort.map((e) => `| ${e.effort} | ${e.report.runs} | ${s(e.report.passRate)} | ${s(e.report.costUsd, 6)} | ${s(e.report.toolCalls, 0)} | ${s(e.report.timeMs)} |`),
    "",
    `## Saturated cases (every effort level passed them in every run)`,
    "",
    `${r.saturated.join(", ") || "none"}. They no longer tell the levels apart; a person may retire them (database sets: wf.retire_eval_case; file sets: edit the golden file, which needs the owner's review).`,
    "",
    "## Playbooks on and off (worker role, fake provider)",
    "",
    "A fake cannot tell whether know-how makes answers better, and its cost does not count the system prompt: this shows that both arms run and how much longer the prompt is.",
    "",
    "| Playbooks | Runs | Pass rate | System prompt (characters) | About (tokens) |",
    "| --- | --- | --- | --- | --- |",
    ...(["on", "off"] as const).map((k) => `| ${k} | ${r.playbooks[k].runs} | ${s(r.playbooks[k].passRate)} | ${r.playbooks.promptChars[k]} | ${tokensOf("x".repeat(r.playbooks.promptChars[k]))} |`),
    "",
  ].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const md = renderEvalLog(await coreEvals(), new Date().toISOString());
  process.stdout.write(md);
  if (process.argv.includes("--write")) await writeFile(join(import.meta.dirname, "../../docs/quality/eval-log.md"), md);
}
