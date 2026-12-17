/**
 * TEST INFRASTRUCTURE. Entry point for a real worker process used by the
 * chaos tests (SIGKILL, SIGSTOP/SIGCONT, database faults). Configuration
 * comes from environment variables, so passwords never appear in `ps`:
 *   WF_PG              JSON connection settings {host, port, database, user, password}
 *   WF_WORKER_CONFIG   JSON {workerId, project, concurrency, leaseSeconds, heartbeatMs, pollMs,
 *                            behavior, delayMs?, tool?, note?, effectUrl?, modelUrl?, trustHeartbeat?, fastBackoff?}
 * It prints one JSON object per line on stdout for every engine event.
 */
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { buildDefinition, loadDefinitions, type AgentDefinition } from "../agents/loader.ts";
import { createPool } from "../db/pool.ts";
import { AnthropicProvider } from "../providers/anthropic.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../providers/pricing.ts";
import type { ModelProvider } from "../providers/types.ts";
import { Queue } from "../queue/queue.ts";
import { ToolRegistry } from "../tools/registry.ts";
import type { ToolAdapter } from "../tools/types.ts";
import { WorkerEngine } from "../workers/engine.ts";
import { FakeAgentProvider, echoWorker, type FakeBehavior } from "./fake-agents.ts";

const cfg = JSON.parse(process.env.WF_WORKER_CONFIG ?? "{}") as {
  workerId: string; project: string; concurrency: number; leaseSeconds: number; heartbeatMs: number; pollMs: number;
  behavior: string; delayMs?: number; queryTimeoutMs?: number; tool?: string; note?: string; effectUrl?: string; modelUrl?: string; trustHeartbeat?: boolean; fastBackoff?: boolean;
};
const log = (o: Record<string, unknown>) => process.stdout.write(JSON.stringify({ t: Date.now(), pid: process.pid, ...o }) + "\n");

const post = async (url: string, body: unknown, signal: AbortSignal) => {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error(`effect service answered ${r.status}`);
  return r.json();
};
const effectTool = (name: string, idempotency: "none" | "native" | "reconcilable"): ToolAdapter<{ note: string }> => ({
  name,
  description: `Apply one external effect (${idempotency}).`,
  intent: "write",
  inputSchema: z.strictObject({ note: z.string() }),
  requiredPermissions: ["effects:write"],
  sideEffects: "external_write",
  idempotency,
  outputTrust: "trusted",
  interruptible: false, // an HTTP request that has been sent cannot be recalled
  timeoutMs: 20_000,
  execute: (input, ctx) =>
    post(`${cfg.effectUrl}/effect`, { note: input.note, ...(idempotency === "native" ? { key: ctx.idempotencyKey } : idempotency === "reconcilable" ? { ref: ctx.idempotencyKey } : {}) }, ctx.signal),
  ...(idempotency === "reconcilable"
    ? {
        reconcile: async (_input: { note: string }, ctx: { idempotencyKey?: string; signal: AbortSignal }) => {
          const r = (await (await fetch(`${cfg.effectUrl}/lookup?ref=${ctx.idempotencyKey}`, { signal: ctx.signal })).json()) as { found: boolean; result?: unknown };
          return r.found ? { found: true as const, result: r.result } : { found: false as const };
        },
      }
    : {}),
});

const registry = new ToolRegistry()
  .register(effectTool("record_effect", "none"))
  .register(effectTool("record_effect_idem", "native"))
  .register(effectTool("record_effect_recon", "reconcilable"));

const behaviors: Record<string, () => FakeBehavior> = {
  echo: () => echoWorker({ delayMs: cfg.delayMs ?? 0 }),
  hang: () => () => ({ hang: true }),
  "delay-submit": () => () => ({ delayMs: cfg.delayMs ?? 1000, then: { submit: { status: "completed", result: `submitted by ${cfg.workerId}` } } }),
  "effect-then-hang": () => (t) => (t.turn === 0 ? { call: [{ name: cfg.tool ?? "record_effect", input: { note: cfg.note ?? "x" } }] } : { hang: true }),
  "effect-then-submit": () => (t) => (t.turn === 0 ? { call: [{ name: cfg.tool ?? "record_effect", input: { note: cfg.note ?? "x" } }] } : { submit: { status: "completed", result: `effect done by ${cfg.workerId}` } }),
};

async function main() {
  const pg = JSON.parse(process.env.WF_PG ?? "{}");
  let poolErrors = 0;
  // Short client-side query deadline relative to the lease, so a dead connection costs one lease at most.
  // queryTimeoutMs: 0 disables client-side deadlines (negative control in the chaos tests only).
  const queryTimeout = cfg.queryTimeoutMs ?? Math.max(2000, cfg.leaseSeconds * 1000);
  const pool = createPool({ ...pg, max: Math.max(4, cfg.concurrency * 2 + 2), connectionTimeoutMillis: 3000, query_timeout: queryTimeout || undefined, ...(queryTimeout ? {} : { keepAlive: false }) }, (err) => {
    poolErrors++;
    log({ type: "pool_error", message: err.message });
  });
  const queue = new Queue(pool);
  const dir = join(import.meta.dirname, "../../definitions/agents");
  const defs = await loadDefinitions(dir, { registry });
  const workerRaw = JSON.parse(await readFile(join(dir, "worker.json"), "utf8"));
  defs.set("tool-worker", await buildDefinition({ ...workerRaw, id: "tool-worker", tools: ["record_effect", "record_effect_idem", "record_effect_recon"], permissions: ["effects:write"] }, "inline:tool-worker", dir, { registry }));

  const providerFor = (_def: AgentDefinition): ModelProvider =>
    cfg.behavior === "http-model"
      ? new AnthropicProvider({ apiKey: "test-placeholder-not-a-key", baseURL: cfg.modelUrl!, timeoutMs: 1500 })
      : new FakeAgentProvider(behaviors[cfg.behavior]!());

  const engine = new WorkerEngine({
    queue, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES),
    workerId: cfg.workerId, project: cfg.project, concurrency: cfg.concurrency, leaseSeconds: cfg.leaseSeconds,
    heartbeatMs: cfg.heartbeatMs, pollMs: cfg.pollMs, trustHeartbeat: cfg.trustHeartbeat ?? true,
    ...(cfg.fastBackoff ? { runtime: { random: () => 0.02 } } : {}),
    onEvent: (e) => log({ ...e, inFlight: engine.inFlightCount }),
  });
  process.on("SIGTERM", async () => {
    log({ type: "stopping" });
    await engine.stop();
    await pool.end().catch(() => {});
    log({ type: "stopped", poolErrors });
    process.exit(0);
  });
  process.on("SIGUSR2", () =>
    log({ type: "diagnostics", inFlight: engine.inFlightStages(), pool: { total: pool.totalCount, idle: pool.idleCount, waiting: pool.waitingCount } }),
  );
  process.on("unhandledRejection", (err) => log({ type: "unhandled_rejection", message: String((err as Error)?.message ?? err) }));
  engine.start();
  log({ type: "ready", workerId: cfg.workerId });
}

main().catch((err) => {
  log({ type: "fatal", message: (err as Error).message });
  process.exit(1);
});
