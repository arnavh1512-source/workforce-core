import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join, resolve } from "node:path";
import type { Socket } from "node:net";
import pg from "pg";
import { loadDefinitions } from "../../src/agents/loader.ts";
import { dropLogin, provisionLogin } from "../../src/db/logins.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import type { ValidatedPlan } from "../../src/orchestrator/plan.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { Queue } from "../../src/queue/queue.ts";
import { FakeAgentProvider } from "../../src/testing/fake-agents.ts";
import { TcpFaultProxy } from "../../src/testing/tcp-proxy.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { adminConfig, freshDb, MIGRATIONS, tcpTarget, type TestDb } from "../db/helpers.ts";
import { ROLES } from "../db/queue-helpers.ts";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const WORKER = resolve(import.meta.dirname, "../../src/testing/worker-process.ts");

export type PgSettings = { host: string; port: number; database: string; user: string; password: string };

/** A migrated database (role timeouts included) and a real wf_worker login for worker processes. */
export async function chaosDb(): Promise<{ db: TestDb; worker: PgSettings; cleanup: () => Promise<void> }> {
  const db = await freshDb({ fromTemplate: false });
  await migrateUp(db.pool, MIGRATIONS);
  const user = `chaos_worker_${randomBytes(3).toString("hex")}`;
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: user, memberOf: "wf_worker", password });
  return {
    db,
    worker: { ...(await tcpTarget()), database: db.name, user, password },
    cleanup: async () => {
      await db.drop();
      const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
      await admin.connect();
      await dropLogin(admin, user);
      await admin.end();
    },
  };
}

/**
 * The fault proxy, able to start a black hole on a chosen claim query: that
 * query's own bytes are the first ones lost. So a query is certainly hung on an
 * open connection, and it is one whose failure the worker always reports (the
 * claim loop). A black hole started at an arbitrary moment may instead hit only
 * a handshake, or the "stopped" check, which fails closed without a message.
 */
export class ClaimTrapProxy extends TcpFaultProxy {
  private claimsLeft = 0;
  swallowedClaim = false;

  override async start(): Promise<number> {
    const port = await super.start();
    // Prepended, so this sees each chunk before the proxy's forwarder does.
    this["server"]!.prependListener("connection", (client: Socket) => {
      client.on("data", (chunk: Buffer) => {
        if (this.claimsLeft > 0 && chunk.includes("wf.claim_task") && --this.claimsLeft === 0) {
          this.blackhole(true);
          this.swallowedClaim = true;
        }
      });
    });
    return port;
  }

  /** Black-hole everything from the nth claim query sent from now on; 0 disarms. */
  blackholeAtClaim(nth: number): void {
    this.claimsLeft = nth;
    this.swallowedClaim = false;
  }
}

export type WorkerConfig = {
  workerId: string;
  project: string;
  concurrency?: number;
  leaseSeconds?: number;
  heartbeatMs?: number;
  pollMs?: number;
  behavior: string;
  delayMs?: number;
  tool?: string;
  note?: string;
  effectUrl?: string;
  modelUrl?: string;
  trustHeartbeat?: boolean;
  fastBackoff?: boolean;
  queryTimeoutMs?: number;
};

export type WorkerEvent = { t: number; pid: number; type: string; [k: string]: unknown };

export class WorkerProc {
  readonly events: WorkerEvent[] = [];
  readonly proc: ChildProcess;
  readonly exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  stderr = "";

  constructor(cfg: WorkerConfig, pgSettings: PgSettings) {
    const full = { concurrency: 1, leaseSeconds: 1, heartbeatMs: 250, pollMs: 25, ...cfg };
    this.proc = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", WORKER], {
      env: { ...process.env, WF_PG: JSON.stringify(pgSettings), WF_WORKER_CONFIG: JSON.stringify(full) },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let buf = "";
    this.proc.stdout!.on("data", (chunk: Buffer) => {
      buf += chunk.toString();
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        try {
          this.events.push(JSON.parse(line));
        } catch {
          this.events.push({ t: Date.now(), pid: this.proc.pid ?? 0, type: "unparsed", line });
        }
      }
    });
    this.proc.stderr!.on("data", (c: Buffer) => (this.stderr += c.toString()));
    this.exited = new Promise((r) => this.proc.on("exit", (code, signal) => r({ code, signal })));
  }

  get pid(): number {
    return this.proc.pid!;
  }

  signal(sig: NodeJS.Signals): void {
    this.proc.kill(sig);
  }

  async waitFor(pred: (e: WorkerEvent) => boolean, timeoutMs = 15_000, what = "event"): Promise<WorkerEvent> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.events.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}; events: ${JSON.stringify(this.events.slice(-10))}; stderr: ${this.stderr.slice(-2000)}`);
      await sleep(20);
    }
  }

  async stop(): Promise<void> {
    if (this.proc.exitCode !== null || this.proc.signalCode !== null) return;
    this.signal("SIGTERM");
    await Promise.race([this.exited, sleep(5000)]);
    if (this.proc.exitCode === null && this.proc.signalCode === null) this.signal("SIGKILL");
    await this.exited;
  }

  count(type: string): number {
    return this.events.filter((e) => e.type === type).length;
  }
}

export async function waitUntil(fn: () => Promise<boolean> | boolean, timeoutMs = 15_000, what = "condition"): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await fn())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}

/** Orchestrator side in the test process; runs as wf_orchestrator through SET ROLE. */
export async function orchestratorFor(db: TestDb) {
  const queue = new Queue(db.pool, ROLES);
  const registry = new ToolRegistry();
  const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry });
  const orch = new Orchestrator({ queue, definitions: defs, registry, prices: new PriceTable(ANTHROPIC_PRICES), providerFor: () => new FakeAgentProvider(() => ({ hang: true })) });
  return { queue, orch };
}

let seq = 0;
export function project(): string {
  return `chaos-${process.pid}-${++seq}`;
}

/** A plan whose tasks run on the given agent; every criterion is executable. */
export function planOf(agent: string, spec: Record<string, string[]>): ValidatedPlan {
  const keys = Object.keys(spec);
  const order: string[] = [];
  while (order.length < keys.length) for (const k of keys) if (!order.includes(k) && spec[k]!.every((d) => order.includes(d))) order.push(k);
  return {
    mode: keys.length === 1 ? "single_agent" : "fan_out_synthesis",
    delegationReason: keys.length === 1 ? "none" : "independent_parallel_work",
    estimatedTokenMultiple: keys.length === 1 ? null : 3,
    notes: { uncheckedCriteria: [], sharedResources: {} },
    tasks: order.map((k) => ({
      key: k, description: `task ${k}`, instructions: "", agent, dependsOn: spec[k]!, priority: 0, sharedResources: [],
      criteria: [{ id: "c1", text: "result is present", check: { type: "non_empty" } }], verificationMethod: "acceptance_checks",
    })),
  };
}

export async function newObjective(q: Queue, proj: string, opts: { maxConcurrentAgents?: number } = {}) {
  return q.createObjective({ projectId: proj, statement: "Chaos objective.", hardConstraints: ["Do not duplicate effects."], maxCostUsd: 5, maxTasks: 100, maxConcurrentAgents: opts.maxConcurrentAgents ?? 20, maxAgentSpawns: 1000 });
}
