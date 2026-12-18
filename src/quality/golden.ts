import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/**
 * Add-on F: golden sets, at least 10 examples per domain. They live in
 * evals/golden/ (and, for the core, the seeded corpus in src/testing). They
 * are read-only to agents: no tool reads these files, the improvement loop
 * has no path to them, and copies handed out are frozen. Changes are made by
 * a person (CODEOWNERS; coding agents are denied edits by .claude/settings.json).
 */
export const GOLDEN_DIR = join(import.meta.dirname, "../../evals/golden");
export const MIN_GOLDEN = 10;

const GoldenFile = z.strictObject({
  domain: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  version: z.number().int().min(1),
  note: z.string().max(1000),
  examples: z.array(z.record(z.string(), z.unknown()).and(z.object({ id: z.string().regex(/^[a-z0-9-]{1,40}$/) }))).min(MIN_GOLDEN),
});
export type GoldenSet = z.infer<typeof GoldenFile>;

function deepFreeze<T>(x: T): T {
  if (x && typeof x === "object" && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x as Record<string, unknown>)) deepFreeze(v);
  }
  return x;
}

/** A domain's golden set: validated (10+ examples, unique ids) and frozen. */
export function loadGolden(domain: string, dir: string = GOLDEN_DIR): GoldenSet {
  if (!/^[a-z][a-z0-9-]{1,40}$/.test(domain)) throw new Error(`bad domain name ${domain}`);
  const set = GoldenFile.parse(JSON.parse(readFileSync(join(dir, `${domain}.json`), "utf8")));
  if (set.domain !== domain) throw new Error(`golden file for ${domain} says it is for ${set.domain}`);
  const ids = set.examples.map((e) => e.id);
  if (new Set(ids).size !== ids.length) throw new Error(`golden set ${domain} has duplicate ids`);
  return deepFreeze(set);
}
