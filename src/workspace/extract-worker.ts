import { parentPort, workerData } from "node:worker_threads";
import { extractMasked } from "./extract.ts";
import type { Kind } from "./file-kind.ts";

/** Runs one extraction in its own thread (see read-file.ts). */
const { kind, data } = workerData as { kind: Kind; data: Uint8Array };
parentPort!.postMessage(extractMasked(kind, Buffer.from(data)));
