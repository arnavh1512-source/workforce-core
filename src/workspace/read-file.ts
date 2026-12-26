import { Worker } from "node:worker_threads";
import type { Extracted } from "./extract.ts";
import { UNCHECKED, type FileCheck } from "./file-check.ts";
import type { Kind } from "./file-kind.ts";

/**
 * Reads a file in a thread of its own with a memory and a time limit, so that a
 * hostile file cannot stall or exhaust the site (ADR-0048). One that does is
 * "too large"; the file itself is kept.
 */
export const READ_LIMITS = { timeoutMs: 15_000, memoryMb: 384 };
type Limits = typeof READ_LIMITS;

/** `failed` gives the answer when the thread gave none: out of time or memory, or it broke. */
function inThread<T>(script: string, workerData: Record<string, unknown>, limits: Limits, failed: (why: "limits" | "broke") => T): Promise<T> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL(script, import.meta.url), {
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb },
      execArgv: ["--experimental-strip-types", "--no-warnings"],
    });
    const done = (r: T) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    };
    const timer = setTimeout(() => done(failed("limits")), limits.timeoutMs);
    worker.once("message", done);
    worker.once("error", (err) => done(failed((err as { code?: string }).code === "ERR_WORKER_OUT_OF_MEMORY" ? "limits" : "broke")));
    worker.once("exit", () => done(failed("limits")));
  });
}

export const readAndMask = (kind: Kind, data: Buffer, limits = READ_LIMITS): Promise<Extracted> =>
  inThread<Extracted>("./extract-worker.ts", { kind, data: new Uint8Array(data) }, limits, (why) => ({ text: null, unreadable: why === "limits" ? "too_large" : "damaged" }));

/** A check holds the whole table, so it may use more memory, and only two run at once. */
export const CHECK_LIMITS = { timeoutMs: 20_000, memoryMb: 768 };
const lanes: Array<Promise<unknown>> = [Promise.resolve(), Promise.resolve()];
let next = 0;
/** Whether a file can be trusted (ADR-0093). Never throws: a file that cannot be checked is said to be so. */
export function checkInThread(kind: Kind, data: Buffer, key: Buffer, limits = CHECK_LIMITS): Promise<FileCheck> {
  return inLane(() => inThread<FileCheck>("./check-worker.ts", { kind, data: new Uint8Array(data), key: new Uint8Array(key) }, limits, () => UNCHECKED));
}
function inLane<T>(job: () => Promise<T>): Promise<T> {
  const lane = next++ % lanes.length, run = lanes[lane]!.then(job);
  lanes[lane] = run.catch(() => undefined);
  return run;
}
/** The figures of "Find my money" (ADR-0095), in the same two lanes. Null: too much, or it broke. */
export const findInThread = <T>(workerData: Record<string, unknown>, limits = { timeoutMs: 40_000, memoryMb: 1024 }): Promise<T | null> =>
  inLane(() => inThread<T | null>("./find-worker.ts", workerData, limits, () => null));
