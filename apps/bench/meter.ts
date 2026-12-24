import { closeSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { ProviderError, type ContentPart, type GenerateRequest, type GenerateResponse, type ModelProvider, type Usage } from "../../src/providers/types.ts";

/**
 * The bench's own two guards around every model call (ADR-0062):
 *  - a spending limit for the whole session, kept in a file: the worst the call
 *    can cost is written down before it is made, and replaced by what it did
 *    cost afterwards. Nothing is sent that could pass the limit;
 *  - no tool that sends is ever offered: a request with a tool outside this
 *    list is refused before it leaves.
 * It also keeps each call for the run reader.
 */
/** 8 at first, with 2 of the credit kept back; the owner released those on 2026-12-24. */
export const SESSION_LIMIT_USD = 10;
export const prices = new PriceTable(ANTHROPIC_PRICES);

/** Every tool the four departments give a model. None sends, pays or contacts anyone. */
export const BENCH_TOOLS: ReadonlySet<string> = new Set([
  "submit_result",
  "search_knowledge_base", "check_availability", "create_booking_hold", "handoff_to_human",
  "list_results", "query_records", "get_source_rows", "calculate", "list_findings",
  "list_files", "read_rows", "read_document", "know_how", "agreed_figure", "ask_table",
  "read_lead", "fetch_public_page",
  "compute_weekly_metrics", "compute_cod_rto_analysis", "compute_cart_recovery_potential", "compute_customer_segments", "compute_inventory_risk",
  "compute_ad_efficiency", "compute_profit_leaks", "compute_anomalies", "compute_forecast", "artifact_read", "artifact_write",
]);

export class LimitReached extends Error {}

const Entry = z.strictObject({ id: z.string(), at: z.string(), model: z.string(), usd: z.number().min(0), settled: z.boolean() });
const LedgerFile = z.strictObject({ entries: z.array(Entry) });

export class Ledger {
  readonly file: string;
  readonly limitUsd: number;
  /** A lower limit may be asked for, never a higher one. */
  constructor(file: string, limitUsd: number = SESSION_LIMIT_USD) {
    if (!(limitUsd >= 0 && limitUsd <= SESSION_LIMIT_USD)) throw new Error(`the session limit is between 0 and ${SESSION_LIMIT_USD} dollars`);
    this.file = file;
    this.limitUsd = limitUsd;
  }

  /** A missing file is an empty one; a file that does not read is refused, never treated as nothing spent. */
  private read(): z.infer<typeof LedgerFile> {
    let text: string;
    try {
      text = readFileSync(this.file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { entries: [] };
      throw err;
    }
    return LedgerFile.parse(JSON.parse(text));
  }

  spentUsd(): number {
    return this.read().entries.reduce((n, e) => n + e.usd, 0);
  }

  private locked<T>(work: (l: z.infer<typeof LedgerFile>) => T): T {
    mkdirSync(dirname(this.file), { recursive: true });
    const lock = `${this.file}.lock`;
    let fd: number | null = null;
    for (let i = 0; fd === null; i++) {
      try {
        fd = openSync(lock, "wx");
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
        if (i >= 200) throw new Error(`the spending file is locked: if no other run is going, delete ${lock}`);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
      }
    }
    try {
      const l = this.read();
      const out = work(l);
      writeFileSync(`${this.file}.tmp`, JSON.stringify(l, null, 1));
      renameSync(`${this.file}.tmp`, this.file);
      return out;
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  }

  reserve(model: string, worstUsd: number): string {
    return this.locked((l) => {
      const spent = l.entries.reduce((n, e) => n + e.usd, 0);
      if (spent + worstUsd > this.limitUsd) throw new LimitReached(`the session limit of $${this.limitUsd.toFixed(2)} would be passed: $${spent.toFixed(4)} is spent or held, and this call could cost $${worstUsd.toFixed(4)}`);
      const id = `${Date.now().toString(36)}-${l.entries.length}`;
      l.entries.push({ id, at: new Date().toISOString(), model, usd: worstUsd, settled: false });
      return id;
    });
  }

  settle(id: string, usd: number): void {
    this.locked((l) => {
      const e = l.entries.find((x) => x.id === id)!;
      e.usd = usd;
      e.settled = true;
    });
  }
}

export type Step = {
  agent: string;
  model: string;
  effort: string | null;
  /** What went in that the step before did not have: the instructions and task on an agent's first call, then tool results. */
  system: string | null;
  sent: ContentPart[];
  tools: string[];
  reply: ContentPart[];
  stop: string;
  usage: Usage;
  costUsd: number;
  ms: number;
};

/** Failures where the provider did not bill: the held money is given back. Anything else stays held at the worst case. */
const NOT_BILLED = new Set(["auth", "invalid_request", "rate_limit", "overloaded", "billing"]);

export class Meter {
  readonly steps: Step[] = [];
  limitHit: string | null = null;
  /** Null: the stand-in, which costs nothing and is charged nothing. */
  private readonly ledger: Ledger | null;
  constructor(ledger: Ledger | null) {
    this.ledger = ledger;
  }

  wrap(agent: string, inner: ModelProvider): ModelProvider {
    const generate = async (r: GenerateRequest, o?: { signal?: AbortSignal }): Promise<GenerateResponse> => {
      const bad = (r.tools ?? []).find((t) => !BENCH_TOOLS.has(t.name));
      if (bad) throw new ProviderError("invalid_request", `the bench does not offer a model the tool ${bad.name}`);
      let held: string | null = null;
      if (this.ledger) {
        // Bytes of the request bound its tokens from above, as in the runtime.
        const worst = prices.worstCase(r.model, Buffer.byteLength(JSON.stringify(r)) + 1000, r.maxOutputTokens);
        try {
          held = this.ledger.reserve(r.model, worst);
        } catch (err) {
          if (!(err instanceof LimitReached)) throw err;
          this.limitHit = err.message;
          throw new ProviderError("billing", err.message);
        }
      }
      const started = performance.now();
      let reply: GenerateResponse;
      try {
        reply = await inner.generate(r, o);
      } catch (err) {
        if (held && err instanceof ProviderError && NOT_BILLED.has(err.kind)) this.ledger!.settle(held, 0);
        throw err;
      }
      const costUsd = this.ledger ? prices.cost(prices.has(reply.model) ? reply.model : r.model, reply.usage) : 0;
      if (held) this.ledger!.settle(held, costUsd);
      const first = r.messages.length === 1;
      this.steps.push({
        agent, model: r.model, effort: r.effort ?? null, system: first ? (r.system ?? null) : null,
        sent: r.messages.at(-1)!.content.filter((p) => p.type !== "opaque"), tools: (r.tools ?? []).map((t) => t.name),
        reply: reply.content.filter((p) => p.type !== "opaque"), stop: reply.stopReason, usage: reply.usage, costUsd, ms: Math.round(performance.now() - started),
      });
      return reply;
    };
    return { id: inner.id, live: inner.live, generate, ...(inner.countTokens ? { countTokens: inner.countTokens.bind(inner) } : {}) };
  }

  totals() {
    const sum = (f: (s: Step) => number) => this.steps.reduce((n, s) => n + f(s), 0);
    const u = { inputTokens: sum((s) => s.usage.inputTokens), outputTokens: sum((s) => s.usage.outputTokens), cacheReadTokens: sum((s) => s.usage.cacheReadTokens), cacheWriteTokens: sum((s) => s.usage.cacheWriteTokens) };
    const prompt = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
    return { turns: this.steps.length, ...u, cacheHitRate: prompt ? u.cacheReadTokens / prompt : 0, costUsd: sum((s) => s.costUsd) };
  }
}
