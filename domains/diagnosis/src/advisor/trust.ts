import { ageText } from "../../../../src/ingest/any-table.ts";
import type { RunState } from "../team/run-state.ts";
import { findingsFor, type Ask, type Library } from "./tables.ts";

/**
 * How far the files behind an answer can be trusted (ADR-0076). Code writes it
 * under the answer, from the figures the answer cites: a right sum of a wrong
 * file is a wrong number, and the person has to hear it.
 */
export function aboutFiles(cited: readonly string[], s: RunState, lib: Library, today: string): string[] {
  const asks: Ask[] = [], seen = new Set<string>();
  const follow = (id: string) => {
    const r = s.results.get(id);
    if (!r || seen.has(id)) return;
    seen.add(id);
    if (r.calc) r.calc.inputs.forEach((i) => follow(i.resultId));
    else if (r.tool === "ask_table") asks.push(JSON.parse(String(r.params.query)) as Ask);
  };
  cited.forEach(follow);
  const files = new Set(asks.flatMap((q) => [q.file, ...(q.lookup ? [q.lookup.file] : [])]).map((f) => f.toLowerCase()));
  const old = lib.tables.filter((t) => files.has(t.file.toLowerCase())).flatMap((t) => { const a = ageText(t.period, today); return a ? [`${t.file}: ${a}`] : []; });
  return [...new Set([...asks.flatMap((q) => findingsFor(lib, q)).toSorted((a, b) => Number(b.problem) - Number(a.problem)).map((f) => `${f.file}: ${f.text}`), ...old])].slice(0, 12);
}
