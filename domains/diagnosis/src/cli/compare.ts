/**
 * Compare model mixes on the golden diagnosis businesses. Fakes only until M1:
 * no network, no key, no spend. How to use it: docs/quality/model-comparison.md
 *   pnpm diagnosis:compare                 estimates, then a dry run with fakes
 *   pnpm diagnosis:compare -- --estimate   the cost estimates only
 *   pnpm diagnosis:compare -- --agent-cap-usd 0.45   a higher cost cap per agent, for the comparison only
 *   pnpm diagnosis:compare -- --write      also write the report (Markdown and JSON) to docs/quality/
 */
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { ModelProvider } from "../../../../src/providers/types.ts";
import { estimates, renderComparison, renderEstimates, runComparison, type Comparison } from "../evals/compare.ts";
import { MIXES } from "../evals/mixes.ts";
import { LiveRefusedError, type LiveApproval } from "../evals/spend.ts";

/**
 * The real provider. null while M1 is on hold: whatever the flags say, no real
 * call can be made. Only the owner lifts the hold, in a reviewed change.
 */
export const LIVE_PROVIDER: (() => ModelProvider) | null = null;

const OUT = join(import.meta.dirname, "../../../../docs/quality");
/** Results that were paid for are never overwritten: a dry run has another name, and each live run has its own. */
export const fileName = (live: boolean, startedAt: Date) => (live ? `diagnosis-model-comparison-live-${startedAt.toISOString().slice(0, 19).replace(/:/g, "")}` : "diagnosis-model-comparison-fakes");

export function parse(argv: readonly string[]): { mixes: Array<(typeof MIXES)[string]>; runs: number | undefined; write: boolean; estimate: boolean; agentCapUsd: number | null; approval: LiveApproval } {
  const { values: v } = parseArgs({
    args: argv.filter((a) => a !== "--"), strict: true, allowPositionals: false,
    options: { mixes: { type: "string" }, runs: { type: "string" }, write: { type: "boolean" }, estimate: { type: "boolean" }, live: { type: "boolean" }, "cap-usd": { type: "string" }, "agent-cap-usd": { type: "string" }, "owner-confirmation": { type: "string" } },
  });
  const num = (name: string, s: string | undefined) => {
    if (s === undefined) return undefined;
    if (!/^\d+(\.\d+)?$/.test(s) || Number(s) <= 0) throw new Error(`--${name} must be a number above zero`);
    return Number(s);
  };
  const ids = v.mixes?.split(",") ?? Object.keys(MIXES);
  for (const id of ids) if (!Object.hasOwn(MIXES, id)) throw new Error(`unknown mix "${id}"; there are ${Object.keys(MIXES).join(", ")}`);
  if (new Set(ids).size !== ids.length) throw new Error("a mix is named twice");
  return { mixes: ids.map((id) => MIXES[id]!), runs: num("runs", v.runs), write: v.write ?? false, estimate: v.estimate ?? false, agentCapUsd: num("agent-cap-usd", v["agent-cap-usd"]) ?? null, approval: { live: v.live ?? false, capUsd: num("cap-usd", v["cap-usd"]) ?? null, ownerConfirmation: v["owner-confirmation"] ?? null } };
}

export async function main(argv: readonly string[], io: { print: (s: string) => void; save: (name: string, text: string) => Promise<void> }, liveProvider = LIVE_PROVIDER): Promise<number> {
  const a = parse(argv);
  const startedAt = new Date();
  const size = { mixes: a.mixes, agentCapUsd: a.agentCapUsd, ...(a.runs ? { runs: a.runs } : {}) };
  if (a.estimate) {
    io.print(renderEstimates(await estimates(size)).join("\n"));
    return 0;
  }
  if (a.approval.live && !liveProvider) throw new LiveRefusedError("M1 is on hold: no real provider is connected, so --live is refused whatever else is given");
  const save = async (c: Comparison) => {
    await io.save(`${fileName(c.live, startedAt)}.json`, `${JSON.stringify(c, null, 1)}\n`);
    await io.save(`${fileName(c.live, startedAt)}.md`, renderComparison(c));
  };
  // The owner sees what it should cost before the first call.
  if (a.approval.live) io.print(renderEstimates(await estimates(size)).join("\n"));
  const c = await runComparison({
    ...size, approval: a.approval,
    ...(a.approval.live ? { providerFor: () => liveProvider!(), onProgress: save } : {}),
  });
  io.print(renderComparison(c));
  if (a.write || c.live) await save(c);
  return c.stopped ? 2 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = await main(process.argv.slice(2), {
      print: (s) => void process.stdout.write(`${s}\n`),
      save: async (name, text) => {
        const path = join(OUT, name);
        await writeFile(`${path}.tmp`, text);
        await rename(`${path}.tmp`, path);
      },
    });
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exitCode = 1;
  }
}
