import { Worker } from "node:worker_threads";
import type { Extracted } from "./extract.ts";
import type { Kind } from "./file-kind.ts";

/**
 * Reads a file in a thread of its own with a memory and a time limit, so that a
 * hostile file cannot stall or exhaust the site (ADR-0048). One that does is
 * "too large"; the file itself is kept.
 */
export const READ_LIMITS = { timeoutMs: 15_000, memoryMb: 384 };

export function readAndMask(kind: Kind, data: Buffer, limits = READ_LIMITS): Promise<Extracted> {
  return new Promise((resolve) => {
    const worker = new Worker(new URL("./extract-worker.ts", import.meta.url), {
      workerData: { kind, data: new Uint8Array(data) },
      resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb },
      execArgv: ["--experimental-strip-types", "--no-warnings"],
    });
    const done = (r: Extracted) => {
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    };
    const gaveUp: Extracted = { text: null, unreadable: "too_large" };
    const timer = setTimeout(() => done(gaveUp), limits.timeoutMs);
    worker.once("message", done);
    worker.once("error", (err) => done({ text: null, unreadable: (err as { code?: string }).code === "ERR_WORKER_OUT_OF_MEMORY" ? "too_large" : "damaged" }));
    worker.once("exit", () => done(gaveUp));
  });
}
