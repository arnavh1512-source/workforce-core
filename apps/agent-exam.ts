import { parseArgs } from "node:util";
import { chosen, estimateUsd, exam, summary } from "./bench/exam.ts";
import { setup } from "./bench/run.ts";
import { RunStore } from "./bench/store.ts";
import type { Level } from "../evals/company/cases.ts";

/**
 * The company advisor's exam: owners' own questions on whole sets of files (ADR-0063).
 *   pnpm agent:exam [--level entry|mid|senior] [--set saanjh|bigtwo|public] [--only id,id] [--model fit|opus|haiku] [--at 4] [--k 1..5] [--dry-run] [--show]
 * Real AI only with WF_AGENTS_REAL_AI=1 and a key, under the bench's session limit.
 */
try {
  const { values: v } = parseArgs({ options: { level: { type: "string" }, set: { type: "string" }, only: { type: "string" }, model: { type: "string" }, at: { type: "string" }, k: { type: "string" }, "dry-run": { type: "boolean" }, show: { type: "boolean" } } });
  const o = { ...(v.level ? { level: v.level as Level } : {}), ...(v.set ? { set: v.set } : {}), ...(v.only ? { only: v.only.split(",") } : {}), ...(v.model ? { model: v.model } : {}), ...(v.at ? { at: Number(v.at) } : {}), k: v.k === undefined ? 1 : Number(v.k) };
  if (!Number.isInteger(o.k) || o.k < 1 || o.k > 5) throw new Error("--k is a whole number from 1 to 5");
  const estimate = () => `estimate with real AI: $${estimateUsd(chosen(o), o.k, o.model).toFixed(2)} for ${chosen(o).length} questions, ${o.k} run${o.k === 1 ? "" : "s"} each`;
  if (v["dry-run"]) console.log(`${chosen(o).map((c) => `${c.level.padEnd(7)}${c.id.padEnd(20)}${c.request}`).join("\n")}\n\n${estimate()}`);
  else {
    console.log(estimate());
    const store = new RunStore();
    const r = await exam(store, setup(store), o);
    for (const l of r.lines) {
      console.log(`${l.passed ? "PASS" : "FAIL"} ${l.level.padEnd(7)}${l.id.padEnd(20)}${o.k > 1 ? `run ${l.attempt} ` : ""}$${l.costUsd.toFixed(3)} ${(l.ms / 1000).toFixed(0)}s rounds ${l.rounds}${l.why.length ? `\n     ${l.why.join("\n     ")}` : ""}`);
      if (v.show) console.log(`\n${store.get(l.run)!.answer.text}\n`);
    }
    if (r.briefing) console.log(r.briefing);
    const total = r.lines.reduce((n, l) => n + l.costUsd, 0);
    console.log(`\n${summary(r)}\n$${total.toFixed(3)}${r.skipped.length ? `, skipped (no files): ${r.skipped.join(", ")}` : ""}${r.stopped ? `, STOPPED: ${r.stopped}` : ""}`);
    if (r.limits.length) process.exitCode = 1;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
