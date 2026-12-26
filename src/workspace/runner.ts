import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { PreparedChange } from "../connectors/types.ts";
import { guardLoader, type HoneytokenGuard } from "../core/honeytokens.ts";
import { isStoppedError } from "../core/stop.ts";
import type { ValidatedPlan } from "../orchestrator/plan.ts";
import { AnthropicProvider } from "../providers/anthropic.ts";
import { ProviderError, type ModelProvider } from "../providers/types.ts";
import type { SpendCall, SpendStore } from "../quality/spend.ts";
import { Queue, type Claim } from "../queue/queue.ts";
import { FakeAgentProvider, type FakeBehavior } from "../testing/fake-agents.ts";
import { AuditSink } from "../tools/audit-sink.ts";
import type { GatewayEventSink, TaskServices } from "../tools/types.ts";
import { buildTaskServices } from "../workers/engine.ts";
import { openAiKey, openBlob, readKeyRing, unwrapDataKey } from "./file-crypto.ts";
import { PRACTICE, type PracticeDepartment } from "./practice.ts";

/**
 * The department agents' runner (ADR-0057). One program for every company:
 * it claims one job at a time per company, the company served longest ago first,
 * opens only that job's chosen files and that company's AI key, runs the domain's
 * own pipeline through its adapter and leaves the finished work for Dash.
 *
 * Exactly once: a job is held by a lease and a fence; finished work is linked to
 * the job in the transaction that stores it, so a restart does not make it again.
 * Nothing here logs a key, a file name or a word of content: ids and codes only.
 */
/** "role": any request, answered by the department's agent from the files (ADR-0065). */
export type JobKind = "finance" | "sales" | "reports" | "front_desk" | "key_test" | "role" | "goal_split" | "howto_draft";
export type Job = { job: string; fence: number; company: string; kind: JobKind; standIn: boolean; question: string | null; /** The department asked. */ department?: string | null; /** For Ambrose, about the whole company. */ advisor?: boolean; /** The answer this request is about (ADR-0068). */ about?: { title: string; asked: string | null; text: string } | null; /** Whose files: '*' is the whole company, for an admin's request. */ scope?: string | null; info: string; sector: string; previousObjective: string | null; made: number; practice: boolean };
export type JobFile = { name: string; kind: string; data: Buffer; /** The connected tool that gave the file. A name proves nothing: anybody can upload one. */ link?: string };

/** Why a job failed, as a code the pages put into words. */
export type Reason = "bad_file" | "bad_info" | "no_data" | "no_contact_key" | "no_customer_key" | "dates" | "spend_cap" | "budget" | "provider" | "key" | "failed";
export type AdapterResult =
  | { status: "done" }
  /** Finished work that no domain table carries to Outcome: it goes as the answer to what was asked. */
  | { status: "answer"; work: Record<string, unknown>; /** Prepared, not made: each waits for a company admin (ADR-0070). */ changes?: PreparedChange[]; /** Files to ask other departments for, in the asker's name (ADR-0074). */ requests?: Array<{ department: string | null; what: string }> }
  | { status: "failed"; reason: Reason }
  /** A proposed split of a goal (ADR-0073): kept with the goal, for its admin to change and give out. */
  | { status: "split"; split: { parts: Array<{ department: string; task: string }>; left: string } }
  /** A draft of a department's own note (ADR-0077): kept for an admin to read, change and approve. */
  | { status: "draft"; body: string }
  | { status: "stopped" };
/** What the company taught its agents, as one job may see it (ADR-0077). */
export type JobMemory = { note: string | null; others: Array<{ department: string; name: string; note: string }>; answers: Array<{ id: string; question: string; reply: string; at: string; by: string }> };
/** A goal as the splitter gets it: its words, its day and the company's departments. */
export type JobGoal = { words: string; due: string | null; departments: Array<{ slug: string; name: string }> };

/** A claimed task in the engine's queue, for the domain's own store functions. */
export type Task = { claim: Claim; services: TaskServices; worker: string };

export type JobContext = {
  job: Job;
  company: string;
  pool: Pool;
  queue: Queue;
  /** The monthly cap and the stop button; a lost job also reads as stopped. */
  spend: SpendStore;
  audit: GatewayEventSink;
  honeytokens: HoneytokenGuard;
  owner: string;
  ownership: {
    ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null>;
    ownRenew(scope: string, project: string, key: string, owner: string, fence: string, ttlSeconds: number): Promise<boolean>;
    ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean>;
  };
  /** The model for one agent run: the company's own key, or the scripted stand-in. */
  provider(standIn: () => FakeBehavior): ModelProvider;
  files(): Promise<JobFile[]>;
  /** The goal of a split job (ADR-0073). */
  goal(): Promise<JobGoal>;
  /** The whole goal behind this request, where the request holds only its start (ADR-0092). */
  goalWords?(): Promise<string | null>;
  /** The company's own notes and kept answers, and which answers this job was given. */
  memory?: { get(): Promise<JobMemory>; used(ids: string[]): Promise<void> };
  /** The department whose note is to be drafted. */
  howto(): Promise<{ department: string; name: string }>;
  /** What answers from the same files share, kept between jobs (ADR-0064). */
  briefing: { get(): Promise<unknown>; set(body: object): Promise<void> };
  /** The connected tools a change may be prepared in for this job. Preparing is all an agent can do. */
  changes: { allowed(): Promise<Array<{ link: string; tool: string; department: string }>> };
  /** The departments this job's agent may ask for a file (ADR-0074). Asking is all it can do. */
  asking?: { departments(): Promise<Array<{ slug: string; name: string }>> };
  /** A new objective of this job, for a pipeline that plans its own tasks. */
  objective(statement?: string): Promise<string>;
  /** A claimed task, for a pipeline that runs in this program and stores through it. */
  task(): Promise<Task>;
};
export type Adapter = (c: JobContext) => Promise<AdapterResult>;

export type RunnerOptions = {
  pool: Pool;
  masterKeyFile: string;
  adapters: Partial<Record<Exclude<JobKind, "key_test">, Adapter>>;
  /** The owner's switch. Off: every job runs with the scripted stand-in and no key is opened for it. */
  realAi?: boolean;
  /** How a real provider is made from a company's key. Tests hand in a fake. */
  providerWithKey?: (apiKey: string) => ModelProvider;
  /** Jobs of different companies at once. */
  concurrency?: number;
  leaseSeconds?: number;
  worker?: string;
  log?: (line: string) => void;
  /** Tests stop the program here, as a crash would: nothing more is written. */
  crash?: (at: CrashPoint) => void;
};
export type CrashPoint = "claimed" | "made" | "finish";
export class Crash extends Error {}

export const withKey = (apiKey: string): ModelProvider => new AnthropicProvider({ apiKey });

/** Whether the key is accepted: asks the provider to count the tokens of one word, which runs no model and costs nothing. */
export async function testKey(provider: ModelProvider): Promise<"working" | "not_working" | "untested"> {
  if (!provider.countTokens) return "untested";
  try {
    await provider.countTokens({ model: "claude-haiku-5-5", messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], maxOutputTokens: 1 });
    return "working";
  } catch (err) {
    // Only a refusal of the key itself says anything about it; a busy or unreachable service does not.
    return err instanceof ProviderError && err.kind === "auth" ? "not_working" : "untested";
  }
}

/** A provider's error may quote what it was sent. Nothing that holds the key goes further. */
function withoutKey(provider: ModelProvider, apiKey: string): ModelProvider {
  const clean = async <T>(run: () => Promise<T>): Promise<T> => {
    try {
      return await run();
    } catch (err) {
      const e = err as ProviderError;
      if (!String(e?.message).includes(apiKey) && !String(e?.stack).includes(apiKey)) throw err;
      throw new ProviderError(e instanceof ProviderError ? e.kind : "unknown", "the provider refused the request");
    }
  };
  return {
    id: provider.id,
    live: provider.live,
    generate: (r, o) => clean(() => provider.generate(r, o)),
    ...(provider.countTokens ? { countTokens: (r, o) => clean(() => provider.countTokens!(r, o)) } : {}),
  } as ModelProvider;
}

const plan = (key: string): ValidatedPlan => ({
  mode: "single_agent", delegationReason: "none", estimatedTokenMultiple: null, notes: { uncheckedCriteria: [], sharedResources: {} },
  tasks: [{ key, description: "department agent job", instructions: "", agent: "workspace-runner", dependsOn: [], criteria: [{ id: "c1", text: "not empty", check: { type: "non_empty" } }], verificationMethod: "acceptance_checks", priority: 0, sharedResources: [], artifacts: [] }],
});

type Sealed = { company: string; key_version: number; nonce: Buffer; wrapped: Buffer; master_version: number };

export class Runner {
  private readonly o: RunnerOptions;
  private readonly queue: Queue;
  private readonly guard: () => Promise<HoneytokenGuard>;
  private readonly worker: string;
  private readonly lease: number;

  constructor(o: RunnerOptions) {
    this.o = o;
    this.queue = new Queue(o.pool);
    this.guard = guardLoader(this.queue);
    this.worker = o.worker ?? `runner-${randomUUID().slice(0, 8)}`;
    this.lease = o.leaseSeconds ?? 120;
  }

  private async call<T>(fn: string, ...args: unknown[]): Promise<T> {
    const r = await this.o.pool.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args);
    return r.rows[0]!.v as T;
  }

  /**
   * The queue as one job uses it: every record says which job it is for, so the money page
   * can (ADR-0059). The stand-in is no AI and nobody is billed for it: recorded at no cost.
   * A real call is noted until it is settled, so that a lost one is still counted.
   */
  private meteredQueue(job: Job, real: boolean): Queue & SpendStore {
    const q = this.queue;
    const open = new Map<string, SpendCall>();
    const mark = (mode: "r" | "t" | "u", id: string, rest: string) => `wsjob:${job.job}:${mode}:${id}:${rest}`;
    const metered: Required<Omit<SpendStore, "stopped">> = {
      spendReserve: async (c, as) => {
        const r = await q.spendReserve(c, as);
        if (real && r.allowed && r.id) {
          open.set(r.id, c);
          await this.call("wr_call_open", job.job, job.fence, r.id, c.agent, c.model, c.worstUsd.toFixed(8));
        }
        return r;
      },
      spendSettle: (s, as) => q.spendSettle({ ...s, costUsd: real ? s.costUsd : 0, correlationId: mark(real ? "r" : "t", s.reservationId, s.correlationId) }, as),
      spendRelease: async (id, as) => {
        await q.spendRelease(id, as);
        if (open.delete(id)) await this.call("wr_call_close", id);
      },
      spendUnknown: async (id, as) => {
        const c = open.get(id);
        if (!c) return q.spendRelease(id, as);
        await q.spendSettle({
          reservationId: id, projectId: c.projectId, objectiveId: null, taskId: null, fenceToken: null, agent: c.agent, model: c.model,
          usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd: c.worstUsd, correlationId: mark("u", id, "unknown"),
        }, as);
        open.delete(id);
      },
    };
    return Object.assign(Object.create(q) as Queue, metered);
  }

  /** Runs everything that can run now. Returns how many jobs ended (done or failed). */
  async runOnce(): Promise<number> {
    const real = this.o.realAi === true;
    if (real && !(await this.call<boolean>("ws_spend_cap_enforced"))) throw new Error("real AI is switched on but the monthly spending cap does not enforce");
    // Calls a dead runner left open are counted now, at their worst.
    await this.call("wr_calls_lost");
    const running = new Set<Promise<void>>();
    const released = new Set<string>();
    let ended = 0;
    let failure: unknown;
    for (;;) {
      while (!failure && running.size < (this.o.concurrency ?? 2)) {
        const job = await this.call<Job | null>("wr_claim", this.worker, this.lease, real);
        if (!job) break;
        // A job put back in this round is left for the next one.
        if (released.has(job.job)) {
          await this.call("wr_release", job.job, job.fence);
          break;
        }
        const p: Promise<void> = this.run(job).then((how) => void (how === "released" ? released.add(job.job) : ended++), (err) => void (failure = err)).finally(() => running.delete(p));
        running.add(p);
      }
      if (!running.size) break;
      await Promise.race(running);
    }
    if (failure) throw failure;
    return ended;
  }

  /** The company's AI key, opened in memory for this job only. */
  private async apiKey(job: Job): Promise<string> {
    const row = (await this.o.pool.query<Sealed & { sealed: Buffer }>(`SELECT * FROM wf.wr_ai_key($1, $2)`, [job.job, job.fence])).rows[0]!;
    // The job's company, not the row's: a row of another company does not open.
    const dataKey = unwrapDataKey(readKeyRing(this.o.masterKeyFile), job.company, row.wrapped, row.master_version);
    const plain = openAiKey(dataKey, job.company, row.key_version, row.nonce, row.sealed);
    const key = plain.toString();
    plain.fill(0);
    dataKey.fill(0);
    return key;
  }

  private async files(job: Job): Promise<JobFile[]> {
    const rows = (await this.o.pool.query<Sealed & { name: string; kind: string; blob_id: string; content: Buffer; link?: string | null }>(`SELECT * FROM wf.${job.kind === "howto_draft" ? "wr_howto_files" : "wr_files"}($1, $2)`, [job.job, job.fence])).rows;
    const ring = readKeyRing(this.o.masterKeyFile);
    return rows.map((r) => ({ name: r.name, kind: r.kind, data: openBlob(unwrapDataKey(ring, job.company, r.wrapped, r.master_version), job.company, r.blob_id, r.key_version, r.nonce, r.content), ...(r.link ? { link: r.link } : {}) }));
  }

  private async run(job: Job): Promise<"ended" | "released"> {
    let lost = false;
    let crashed = false;
    const owned = new Map<string, { scope: string; key: string; owner: string; fence: string }>();
    const tasks: Task[] = [];
    const objectives: string[] = [];
    let steps = 0;
    const newObjective = async (statement = `Workspace ${job.kind} job`) => {
      const id = await this.queue.createObjective({ projectId: job.company, statement, hardConstraints: ["Nothing is sent."], maxCostUsd: 2, maxTasks: 10, maxConcurrentAgents: 6, maxAgentSpawns: 100, maxApprovalRequests: 1 });
      objectives.push(id);
      // The one a restart drops first is the latest, which may still hold a claimed task.
      await this.call("wr_objective", job.job, job.fence, id);
      return id;
    };
    const beat = setInterval(() => {
      void (async () => {
        try {
          await this.call("wr_renew", job.job, job.fence, this.lease);
          for (const t of tasks) await this.queue.heartbeat(t.claim, t.worker, this.lease);
          for (const h of owned.values()) await this.queue.ownRenew(h.scope, job.company, h.key, h.owner, h.fence, this.lease);
        } catch {
          lost = true;
        }
      })();
    }, Math.max(20, (this.lease * 1000) / 4));
    const say = (what: string) => this.o.log?.(`job ${job.job} ${what}`);
    const ttl = (s: number) => Math.min(s, Math.ceil(this.lease));
    try {
      this.o.crash?.("claimed");
      if (job.previousObjective) await this.queue.cancelObjective(job.previousObjective, "the job was taken up again").catch(() => {});
      let apiKey: string | null = null;
      if (job.kind === "key_test" || !job.standIn) {
        try {
          apiKey = await this.apiKey(job);
        } catch (err) {
          if ((err as { code?: string }).code) throw err;
          say("could not open the key");
          if (job.kind === "key_test") await this.call("wr_key_tested", job.job, job.fence, "not_working");
          else await this.call("wr_fail", job.job, job.fence, "key");
          return "ended";
        }
      }
      const real = apiKey === null || job.standIn ? null : withoutKey((this.o.providerWithKey ?? withKey)(apiKey), apiKey);
      if (job.kind === "key_test") {
        // Without the owner's switch nothing leaves this machine, so nothing can be said about the key.
        await this.call("wr_key_tested", job.job, job.fence, real && this.o.realAi ? await testKey(real) : "untested");
        return "ended";
      }
      // Finished work of this job is already stored (a restart): it is not made a second time.
      let result: AdapterResult = { status: "done" };
      if (job.practice) {
        // A made-up file, no model and no key (ADR-0061): nothing of the company's is read.
        result = { status: "answer", work: PRACTICE[job.kind as PracticeDepartment].work() };
      } else if (!job.made) {
        const adapter = this.o.adapters[job.kind];
        if (!adapter) throw new Error(`no adapter for ${job.kind}`);
        const queue = this.meteredQueue(job, real !== null);
        result = await adapter({
          job, company: job.company, pool: this.o.pool, queue,
          spend: {
            spendReserve: (c, as) => queue.spendReserve(c, as),
            spendSettle: (s, as) => queue.spendSettle(s, as),
            spendRelease: (id, as) => queue.spendRelease(id, as),
            spendUnknown: (id, as) => queue.spendUnknown!(id, as),
            stopped: async (p) => lost || (await queue.stopped(p)),
          },
          audit: new AuditSink(queue, () => say("could not write the audit log")),
          honeytokens: await this.guard(),
          owner: `${this.worker}:${job.job}:${job.fence}`,
          ownership: {
            ownClaim: async (scope, project, key, owner, seconds) => {
              const fence = await queue.ownClaim(scope, project, key, owner, ttl(seconds));
              if (fence !== null) owned.set(`${scope} ${key}`, { scope, key, owner, fence });
              return fence;
            },
            ownRenew: (scope, project, key, owner, fence, seconds) => queue.ownRenew(scope, project, key, owner, fence, ttl(seconds)),
            ownRelease: (scope, project, key, owner, fence) => {
              owned.delete(`${scope} ${key}`);
              return queue.ownRelease(scope, project, key, owner, fence);
            },
          },
          provider: (standIn) => real ?? new FakeAgentProvider(standIn()),
          files: () => this.files(job),
          goal: () => this.call<JobGoal>("wr_goal", job.job, job.fence),
          goalWords: () => this.call<string | null>("wr_goal_words", job.job, job.fence),
          memory: { get: () => this.call<JobMemory>("wr_memory", job.job, job.fence), used: (ids) => this.call<void>("wr_memory_used", job.job, job.fence, ids) },
          howto: () => this.call<{ department: string; name: string }>("wr_howto", job.job, job.fence),
          briefing: { get: () => this.call<unknown>("wr_briefing", job.job, job.fence), set: (body) => this.call<void>("wr_briefing_set", job.job, job.fence, JSON.stringify(body)) },
          changes: { allowed: () => this.call<Array<{ link: string; tool: string; department: string }>>("wr_can_change", job.job, job.fence) },
          asking: { departments: () => this.call<Array<{ slug: string; name: string }>>("wr_wanted_can", job.job, job.fence) },
          objective: newObjective,
          task: async () => {
            const objective = await newObjective();
            await queue.persistPlan(objective, plan(`job-${++steps}`));
            const claim = await queue.claim(this.worker, this.lease, { project: job.company, agents: ["workspace-runner"] });
            if (!claim) throw new Error("the job's task could not be claimed");
            await queue.start(claim, this.worker);
            const t = { claim, worker: this.worker, services: buildTaskServices(queue, claim, this.worker, await queue.context(claim, this.worker), () => lost) };
            tasks.push(t);
            return t;
          },
        });
      }
      this.o.crash?.("made");
      if (lost) return "ended";
      if (result.status === "stopped" || (result.status === "failed" && (await this.queue.stopped(job.company)))) {
        await this.call("wr_release", job.job, job.fence);
        say("waits: agents are stopped");
        return "released";
      }
      this.o.crash?.("finish");
      // The month's limit: the job waits for a higher one or a new month, unless it alone is too big (ADR-0059).
      if (result.status === "failed" && result.reason === "spend_cap" && (await this.call<boolean>("wr_cap_wait", job.job, job.fence))) {
        for (const id of objectives) await dropObjective(this.queue, id);
        say("waits: the monthly limit is reached");
        return "released";
      }
      if (result.status === "failed") {
        await this.call("wr_fail", job.job, job.fence, result.reason);
        for (const id of objectives) await dropObjective(this.queue, id);
        say(`failed (${result.reason})`);
      } else if (result.status === "split") {
        await this.call("wr_goal_split", job.job, job.fence, JSON.stringify(result.split));
        say("done");
      } else if (result.status === "draft") {
        await this.call("wr_howto_drafted", job.job, job.fence, result.body);
        say("done");
      } else {
        await this.finish(job, result);
        for (const t of tasks) await this.close(t);
        say("done");
      }
      return "ended";
    } catch (err) {
      if (err instanceof Crash) {
        crashed = true;
        throw err;
      }
      // Whatever a stop interrupted waits; it did not fail.
      if (isStoppedError(err) || (await this.queue.stopped(job.company).catch(() => true))) {
        await this.call("wr_release", job.job, job.fence).catch(() => {});
        return "released";
      }
      const code = (err as { code?: string }).code;
      // Taken over by another runner: nothing more to say about it.
      if (code === "WF272") return "ended";
      say(`did not finish (${code ?? (err as Error).name})`);
      await this.call("wr_fail", job.job, job.fence, "failed").catch(() => {});
      for (const id of objectives) await dropObjective(this.queue, id);
      return "ended";
    } finally {
      clearInterval(beat);
      if (!crashed) for (const h of owned.values()) await this.queue.ownRelease(h.scope, job.company, h.key, h.owner, h.fence).catch(() => {});
    }
  }

  /**
   * The finished work, what was prepared with it and the files to ask for, in one transaction: a
   * crash leaves none of it. If an admin forbade changes meanwhile, the answer arrives without them.
   */
  private async finish(job: Job, result: Extract<AdapterResult, { status: "done" | "answer" }>): Promise<void> {
    const work = result.status === "answer" ? result.work : null;
    const changes = result.status === "answer" ? (result.changes ?? []) : [];
    const requests = result.status === "answer" ? (result.requests ?? []) : [];
    if (!changes.length && !requests.length) return void (await this.call("wr_finish", job.job, job.fence, work && JSON.stringify(work)));
    const db = await this.o.pool.connect();
    try {
      await db.query("BEGIN");
      const asked = await this.ask(db, job, requests);
      if (changes.length) {
        await db.query("SAVEPOINT prepared");
        await db.query("SELECT wf.wr_prepare($1, $2, $3)", [job.job, job.fence, JSON.stringify(changes)]).catch(async (err: { code?: string }) => {
          if (err.code !== "WF302") throw err;
          await db.query("ROLLBACK TO SAVEPOINT prepared");
          this.o.log?.(`job ${job.job}: changes are no longer allowed; the answer goes without them`);
        });
      }
      const sections = [...((work?.sections ?? []) as unknown[]), ...(asked.length ? [{ heading: "Asked for you", text: asked.join("\n") }] : [])];
      await db.query("SELECT wf.wr_finish($1, $2, $3)", [job.job, job.fence, work && JSON.stringify(asked.length ? { ...work, sections } : work)]);
      await db.query("COMMIT");
    } catch (err) {
      await db.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      db.release();
    }
  }

  /** Records each request, and says in code's own words what became of it. */
  private async ask(db: PoolClient, job: Job, requests: ReadonlyArray<{ department: string | null; what: string }>): Promise<string[]> {
    const said: string[] = [];
    for (const r of requests.slice(0, 3)) {
      await db.query("SAVEPOINT asked");
      try {
        const out = (await db.query("SELECT wf.wr_wanted_ask($1, $2, $3, $4) AS v", [job.job, job.fence, r.department, r.what])).rows[0]!.v as { asked: string | null };
        said.push(out.asked ? `I asked ${out.asked} for a file in your name; you will be told when it arrives.` : "I asked around for a file in your name; you will be told when it arrives.");
      } catch (err) {
        // Too many open, or the right to ask is gone: the answer still arrives.
        if (!["WF151", "WF153", "WF313", "WF314", "WF316"].includes((err as { code?: string }).code ?? "")) throw err;
        await db.query("ROLLBACK TO SAVEPOINT asked");
        said.push("A request for a file could not be made: too many are open already, or you may no longer ask. Ask on your department's page.");
      }
    }
    return [...new Set(said)];
  }

  /** The engine task that carried the store calls is closed; the finished work is already elsewhere. */
  private async close(t: Task): Promise<void> {
    try {
      await this.queue.submitOutput(t.claim, t.worker, { status: "completed" }, "trusted");
      await this.queue.review(t.claim.taskId, "pass", "acceptance_checks", []);
    } catch (err) {
      this.o.log?.(`task ${t.claim.taskId} was not closed (${(err as { code?: string }).code ?? (err as Error).name})`);
    }
  }
}
const dropObjective = (q: Queue, objective: string) => q.cancelObjective(objective, "the job did not finish").then(() => {}, () => {});
