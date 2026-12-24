import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Meter, Step } from "./meter.ts";

/**
 * Finished runs and the owner's labels, as files (ADR-0062). Only the bench
 * writes here, and only made-up companies: no company's data is ever in it, so
 * the run reader cannot show one. A trace service could stand behind the same
 * few functions later.
 */
export type Check = { check: string; ok: boolean; problems: string[] };
export type Answer = { status: string; action?: string; text: string; data: Record<string, unknown> };
export type Failure = { type: string; detail: string };
export type Run = {
  id: string;
  /** The same case, settings and repeat: what "already done" means. */
  key: string;
  at: string;
  /** "advisor" is the exam; runs of the older jobs carry their department. */
  department: string;
  caseId: string | null;
  attempt: number;
  mode: "split" | "one-writer";
  /** A draft Front Desk wording that was tried; absent: the one in use. */
  wording?: string;
  standIn: boolean;
  input: unknown;
  answer: Answer;
  checks: Check[];
  /** Null: no case, so nothing to judge it by. */
  failures: Failure[] | null;
  steps: Step[];
  totals: ReturnType<Meter["totals"]> & { ms: number };
  /** The session limit stopped it: it is not finished and is run again later. */
  cutShort: string | null;
};
export type Label = { run: string; at: string; who: string; label: string; note: string };

export const benchDir = (env: Record<string, string | undefined> = process.env) => resolve(env.WF_BENCH_DIR || join(import.meta.dirname, "../../.bench"));
const ID = /^[a-z0-9-]{1,80}$/;

export class RunStore {
  readonly dir: string;
  constructor(dir: string = benchDir()) {
    this.dir = dir;
  }
  get ledgerFile(): string {
    return join(this.dir, "spend.json");
  }
  save(run: Run): void {
    if (!ID.test(run.id)) throw new Error("bad run id");
    const dir = join(this.dir, "runs");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${run.id}.tmp`), JSON.stringify(run, null, 1));
    renameSync(join(dir, `${run.id}.tmp`), join(dir, `${run.id}.json`));
  }
  get(id: string): Run | null {
    if (!ID.test(id)) return null;
    try {
      return JSON.parse(readFileSync(join(this.dir, "runs", `${id}.json`), "utf8")) as Run;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }
  /** Newest first. */
  list(): Run[] {
    let names: string[];
    try {
      names = readdirSync(join(this.dir, "runs"));
    } catch {
      return [];
    }
    return names.filter((n) => n.endsWith(".json")).map((n) => this.get(n.slice(0, -5))!).filter(Boolean).sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  }
  /** Appended, never rewritten: an earlier label stays on file. The last one counts. */
  addLabel(l: Label): void {
    mkdirSync(this.dir, { recursive: true });
    appendFileSync(join(this.dir, "labels.jsonl"), `${JSON.stringify(l)}\n`);
  }
  labels(): Label[] {
    try {
      return readFileSync(join(this.dir, "labels.jsonl"), "utf8").split("\n").filter(Boolean).map((x) => JSON.parse(x) as Label);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }
}
