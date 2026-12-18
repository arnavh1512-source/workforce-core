import { Cassette, requestFingerprint, type CassetteEntry } from "../providers/cassette.ts";
import { ReplayProvider } from "../providers/replay.ts";
import type { GenerateRequest, GenerateResponse, ModelProvider } from "../providers/types.ts";
import { gainBeyondNoise, runStats, type RunStats } from "../improve/policy.ts";

/**
 * Add-on D (ADR-0028): the fold test. Before a sub-agent is kept, run it
 * against the folded (single-loop) version on the replay provider. Keep the
 * sub-agent only if the folded version scores worse beyond the noise of the
 * runs; otherwise fold it in: one agent is cheaper and simpler.
 */
export type FoldCase = { id: string; input: string };
export type VariantRun = { output: string; calls: number; costUsd: number };
/** One variant: how it uses the model to answer a case. Sub-agents are separate calls; folded is one loop. */
export type Variant = (provider: ModelProvider, c: FoldCase) => Promise<VariantRun>;

export type VariantResult = { score: RunStats; costUsd: number; calls: number };
export type FoldDecision = { keepSubAgent: boolean; reasons: string[]; subAgent: VariantResult; folded: VariantResult };

/**
 * Runs each variant `runs` times (at least 3) over every case, each run on a
 * fresh replay of its cassette, scores the outputs, and decides.
 */
export async function foldTest(opts: {
  cases: FoldCase[];
  subAgent: { run: Variant; cassette: Cassette };
  folded: { run: Variant; cassette: Cassette };
  score: (c: FoldCase, output: string) => number;
  runs?: number;
}): Promise<FoldDecision> {
  const runs = Math.max(3, opts.runs ?? 3);
  const measure = async (v: { run: Variant; cassette: Cassette }): Promise<VariantResult> => {
    const perRun: number[] = [];
    let cost = 0;
    let calls = 0;
    for (let r = 0; r < runs; r++) {
      const provider = new ReplayProvider(v.cassette); // a fresh replay each run
      let total = 0;
      for (const c of opts.cases) {
        const out = await v.run(provider, c);
        total += opts.score(c, out.output);
        cost += out.costUsd;
        calls += out.calls;
      }
      perRun.push(opts.cases.length ? total / opts.cases.length : 0);
    }
    return { score: runStats(perRun), costUsd: cost / runs, calls: calls / runs };
  };
  const subAgent = await measure(opts.subAgent);
  const folded = await measure(opts.folded);
  const keep = gainBeyondNoise(folded.score, subAgent.score);
  const reasons = keep
    ? [`keep the sub-agent: the folded version scores worse (${pct(folded.score.mean)} vs ${pct(subAgent.score.mean)}, beyond the noise of ${runs} runs)`]
    : [`fold it in: the folded version scores ${pct(folded.score.mean)} vs ${pct(subAgent.score.mean)} for the sub-agent, not worse beyond noise; one loop costs $${folded.costUsd.toFixed(6)} and ${folded.calls} calls vs $${subAgent.costUsd.toFixed(6)} and ${subAgent.calls}`];
  return { keepSubAgent: keep, reasons, subAgent, folded };
}
const pct = (x: number) => `${Math.round(x * 100)}%`;

/**
 * Wraps a fake (never a live) provider and writes what it answers as a
 * cassette labelled "synthesized" (ADR-0002), so a design can be compared on
 * the replay provider before any real model exists.
 */
export class SynthesizingProvider implements ModelProvider {
  readonly id = "synthesizing";
  readonly live = false;
  private readonly entries: CassetteEntry[] = [];
  private readonly inner: ModelProvider;
  constructor(inner: ModelProvider) {
    if (inner.live) throw new Error("SynthesizingProvider takes fakes only; record a live provider with RecordingProvider");
    this.inner = inner;
  }
  async generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    const response = await this.inner.generate(request, options);
    this.entries.push({ requestFingerprint: requestFingerprint(request), request: structuredClone(request), outcome: { response: structuredClone(response) } });
    return response;
  }
  cassette(note: string): Cassette {
    return Cassette.parse({ format: "workforce-cassette/v1", provenance: "synthesized", provider: this.inner.id, createdAt: new Date().toISOString(), note, entries: this.entries });
  }
}
