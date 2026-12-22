/**
 * Add-on B (ADR-0029): one central allocator for shared limits (the model API,
 * page fetches, the fetch rate of each web domain). Every caller asks here
 * first, so the outside limit is not hit by accident, and no agent can crowd
 * out the others.
 *
 * Per resource, a token bucket (capacity, refill rate). Who gets the next token:
 *  1. urgent work first, in arrival order; urgent work may use the reserve;
 *  2. normal work only while more than the reserve is left, one agent at a
 *     time in rotation (round-robin), and an agent at its quota waits while
 *     others are waiting (the quota never idles the resource);
 *  3. normal work waiting longer than promoteAfterMs is treated as urgent, so a
 *     steady stream of urgent work cannot starve it.
 * Stats count how often the limit was hit (a request had to wait).
 */
export type Priority = "urgent" | "normal";

export type ResourceConfig = {
  /** Bucket size: the burst the outside resource allows. */
  capacity: number;
  /** Tokens added per second (the sustained rate). */
  refillPerSec: number;
  /** Tokens only urgent work may take. */
  urgentReserve: number;
  /** An agent's share of grants in the last window, while others wait (0-1). Default 1/3. */
  agentShare?: number;
  /** Normal work waiting this long counts as urgent. Default 2000 ms. */
  promoteAfterMs?: number;
  /** Tokens in the bucket at the start. Default capacity. */
  initialTokens?: number;
};

type Waiter = { granted?: boolean; agent: string; priority: Priority; since: number; resolve: () => void; reject: (e: Error) => void; signal?: AbortSignal };

export type ResourceStats = {
  requests: number;
  granted: number;
  /** Requests that had to wait because the limit was reached. */
  limitHits: number;
  urgentGranted: number;
  normalGranted: number;
  promoted: number;
  maxWaitMs: { urgent: number; normal: number };
  totalWaitMs: { urgent: number; normal: number };
  maxWaitByAgent: Record<string, number>;
};

class Resource {
  private tokens: number;
  private last: number;
  private readonly urgent: Waiter[] = [];
  private readonly normal = new Map<string, Waiter[]>();
  private rotation: string[] = [];
  private readonly recent: Array<{ agent: string; at: number }> = [];
  private timer: NodeJS.Timeout | null = null;
  readonly stats: ResourceStats = { requests: 0, granted: 0, limitHits: 0, urgentGranted: 0, normalGranted: 0, promoted: 0, maxWaitMs: { urgent: 0, normal: 0 }, totalWaitMs: { urgent: 0, normal: 0 }, maxWaitByAgent: {} };
  private readonly c: Required<ResourceConfig>;
  private readonly now: () => number;

  constructor(c: ResourceConfig, now: () => number) {
    if (!(c.capacity >= 1) || !(c.refillPerSec > 0)) throw new Error("a resource needs capacity >= 1 and a positive refill rate");
    if (!(c.urgentReserve >= 0 && c.urgentReserve < c.capacity)) throw new Error("the urgent reserve must be below the capacity");
    this.c = { agentShare: 1 / 3, promoteAfterMs: 2000, initialTokens: c.capacity, ...c };
    this.now = now;
    this.tokens = this.c.initialTokens;
    this.last = now();
  }

  acquire(agent: string, priority: Priority, signal?: AbortSignal): Promise<void> {
    this.stats.requests++;
    if (signal?.aborted) return Promise.reject(new Error("cancelled"));
    return new Promise<void>((resolve, reject) => {
      const w: Waiter = { agent, priority, since: this.now(), resolve, reject, ...(signal ? { signal } : {}) };
      if (priority === "urgent") this.urgent.push(w);
      else {
        if (!this.normal.has(agent)) {
          this.normal.set(agent, []);
          this.rotation.push(agent);
        }
        this.normal.get(agent)!.push(w);
      }
      signal?.addEventListener("abort", () => this.drop(w), { once: true });
      this.pump();
      // Not granted on the spot: the limit was hit.
      if (!w.granted) this.stats.limitHits++;
    });
  }

  private drop(w: Waiter): void {
    const q = w.priority === "urgent" ? this.urgent : this.normal.get(w.agent);
    const i = q?.indexOf(w) ?? -1;
    if (q && i >= 0) {
      q.splice(i, 1);
      w.reject(new Error("cancelled"));
    }
  }

  private refill(): void {
    const t = this.now();
    this.tokens = Math.min(this.c.capacity, this.tokens + ((t - this.last) / 1000) * this.c.refillPerSec);
    this.last = t;
  }

  private promote(): void {
    const t = this.now();
    for (const agent of this.rotation) {
      const q = this.normal.get(agent)!;
      while (q.length && t - q[0]!.since >= this.c.promoteAfterMs) {
        const w = q.shift()!;
        this.stats.promoted++;
        this.urgent.push(w); // keeps its arrival time, so it is served in order among the urgent
      }
    }
    this.urgent.sort((a, b) => a.since - b.since);
  }

  private nextNormal(): Waiter | null {
    const cap = Math.max(1, Math.floor(this.c.capacity * this.c.agentShare));
    // Build the usage counts once, preserving rotation order and the fallback
    // to the first waiting agent when everyone has already reached their share.
    if (!this.rotation.some(agent => this.normal.get(agent)!.length)) return null;
    const counts = new Map<string, number>();
    for (const { agent } of this.recent) counts.set(agent, (counts.get(agent) ?? 0) + 1);
    let pick: string | undefined;
    for (const agent of this.rotation) {
      if (!this.normal.get(agent)!.length) continue;
      pick ??= agent;
      if ((counts.get(agent) ?? 0) < cap) {
        pick = agent;
        break;
      }
    }
    if (pick === undefined) return null;
    this.rotation = [...this.rotation.filter((a) => a !== pick), pick];
    return this.normal.get(pick)!.shift()!;
  }

  private grant(w: Waiter, asUrgent: boolean): void {
    this.tokens -= 1;
    w.granted = true;
    const waited = this.now() - w.since;
    const k = asUrgent ? "urgent" : "normal";
    this.stats.granted++;
    if (w.priority === "urgent") this.stats.urgentGranted++;
    else this.stats.normalGranted++;
    this.stats.maxWaitMs[k] = Math.max(this.stats.maxWaitMs[k], waited);
    this.stats.totalWaitMs[k] += waited;
    this.stats.maxWaitByAgent[w.agent] = Math.max(this.stats.maxWaitByAgent[w.agent] ?? 0, waited);
    this.recent.push({ agent: w.agent, at: this.now() });
    w.resolve();
  }

  private pump(): void {
    this.refill();
    // Urgent-only traffic also needs to expire its quota history.
    const cutoff = this.last - (1000 * this.c.capacity) / this.c.refillPerSec;
    while (this.recent.length && this.recent[0]!.at < cutoff) this.recent.shift();
    this.promote();
    for (;;) {
      if (this.urgent.length && this.tokens >= 1) {
        this.grant(this.urgent.shift()!, true);
        continue;
      }
      if (!this.urgent.length && this.tokens - 1 >= this.c.urgentReserve) {
        const w = this.nextNormal();
        if (w) {
          this.grant(w, false);
          continue;
        }
      }
      break;
    }
    const waiting = this.urgent.length + [...this.normal.values()].reduce((n, q) => n + q.length, 0);
    if (waiting && !this.timer) {
      const need = this.urgent.length ? 1 : this.c.urgentReserve + 1;
      const ms = Math.max(1, Math.ceil(((need - this.tokens) / this.c.refillPerSec) * 1000));
      this.timer = setTimeout(() => {
        this.timer = null;
        this.pump();
      }, Math.min(ms, this.c.promoteAfterMs));
    }
  }
}

export class Allocator {
  private readonly resources = new Map<string, Resource>();
  private readonly now: () => number;
  private readonly templates: Record<string, ResourceConfig>;
  /** templates: config for resources created on first use, by name prefix (for example "fetch:" per web domain). */
  constructor(configs: Record<string, ResourceConfig>, templates: Record<string, ResourceConfig> = {}, now: () => number = () => Date.now()) {
    this.now = now;
    this.templates = templates;
    for (const [name, c] of Object.entries(configs)) this.resources.set(name, new Resource(c, now));
  }

  private resource(name: string): Resource {
    let r = this.resources.get(name);
    if (!r) {
      const t = Object.entries(this.templates).find(([prefix]) => name.startsWith(prefix));
      if (!t) throw new Error(`unknown shared resource "${name}": every shared limit must be configured`);
      r = new Resource(t[1], this.now);
      this.resources.set(name, r);
    }
    return r;
  }

  /** Wait for one unit of the resource. Rejects if the signal aborts while waiting. */
  acquire(resource: string, agent: string, opts: { priority?: Priority; signal?: AbortSignal } = {}): Promise<void> {
    return this.resource(resource).acquire(agent, opts.priority ?? "normal", opts.signal);
  }

  /** The per-domain fetch resource for a URL. */
  static fetchResource(url: string): string {
    return `fetch:${new URL(url).hostname.toLowerCase()}`;
  }

  stats(resource: string): ResourceStats {
    return structuredClone(this.resource(resource).stats);
  }

  /** How often each resource's limit was hit, for the report. */
  report(): Array<{ resource: string; requests: number; limitHits: number; hitRate: number; promoted: number; maxWaitMs: ResourceStats["maxWaitMs"] }> {
    return [...this.resources.entries()].map(([resource, r]) => ({
      resource,
      requests: r.stats.requests,
      limitHits: r.stats.limitHits,
      hitRate: r.stats.requests ? r.stats.limitHits / r.stats.requests : 0,
      promoted: r.stats.promoted,
      maxWaitMs: { ...r.stats.maxWaitMs },
    }));
  }
}

/** Defaults: placeholders until M1 measures the real limits. */
export const DEFAULT_SHARED_LIMITS: Record<string, ResourceConfig> = {
  model_api: { capacity: 10, refillPerSec: 2, urgentReserve: 2 },
  page_fetch: { capacity: 10, refillPerSec: 5, urgentReserve: 2 },
};
export const DEFAULT_FETCH_PER_DOMAIN: ResourceConfig = { capacity: 2, refillPerSec: 0.5, urgentReserve: 0 };
