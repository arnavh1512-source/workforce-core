import { parentPort, workerData } from "node:worker_threads";
import { checkFile } from "./file-check.ts";
import type { Kind } from "./file-kind.ts";

/** Checks one file in its own thread (see read-file.ts). */
const { kind, data, key } = workerData as { kind: Kind; data: Uint8Array; key: Uint8Array };
parentPort!.postMessage(checkFile(kind, Buffer.from(data), Buffer.from(key)));
