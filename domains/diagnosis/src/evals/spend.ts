import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelProvider, type ProviderErrorKind, type Usage } from "../../../../src/providers/types.ts";
import type { PriceTable } from "../../../../src/providers/pricing.ts";
import type { Role } from "../team/outputs.ts";

/** The gates in front of real, paid model calls. All are checked in code, and none of this reads a key. */
export type LiveApproval = { live: boolean; capUsd: number | null; ownerConfirmation: string | null };
export class LiveRefusedError extends Error {}

/** What is being asked for: how many business runs, what they should cost, and the cost cap of one agent run if it is not the definition's. */
export type LiveRequest = { businessRuns: number; expectedUsd: number; agentCapUsd: number | null };

/** The words the owner types. They name the caps and the size, so a bigger run needs a new approval. */
export const confirmationFor = (capUsd: number, businessRuns: number, agentCapUsd: number | null = null): string =>
  `I, the owner, approve up to $${capUsd.toFixed(2)} for ${businessRuns} runs${agentCapUsd === null ? "" : `, with up to $${agentCapUsd.toFixed(2)} for one agent`}`;

/** Throws unless the flag, a real cap and the owner's exact words are all there, and the expected cost fits the cap. */
export function assertLiveAllowed(a: LiveApproval | null, q: LiveRequest): void {
  if (!a?.live) throw new LiveRefusedError("real model calls need the --live flag");
  if (a.capUsd === null || !Number.isFinite(a.capUsd) || a.capUsd <= 0) throw new LiveRefusedError("real model calls need a total spend cap above zero (--cap-usd)");
  if (a.ownerConfirmation !== confirmationFor(a.capUsd, q.businessRuns, q.agentCapUsd)) throw new LiveRefusedError("real model calls need the owner's own confirmation, for these caps and this number of runs (--owner-confirmation); see docs/quality/model-comparison.md. An agent must not type it for the owner");
  if (q.expectedUsd > a.capUsd) throw new LiveRefusedError(`the expected cost ($${q.expectedUsd.toFixed(2)}) is above the cap ($${a.capUsd.toFixed(2)}), so the comparison would stop half way`);
}

/** One cap for every call of every mix. A call is allowed only if its worst case still fits, counting the calls in flight. */
export class SpendLedger {
  readonly capUsd: number;
  spentUsd = 0;
  /** Calls that failed without telling us their usage: counted at their worst case, because they may be billed. */
  unknownUsd = 0;
  private reservedUsd = 0;
  /** Set once; after that no call is made. */
  stopped: string | null = null;
  constructor(capUsd: number) {
    if (Number.isNaN(capUsd) || capUsd <= 0) throw new Error("the spend cap must be above zero");
    this.capUsd = capUsd;
  }
  reserve(worst: number): boolean {
    if (this.stopped || this.spentUsd + this.unknownUsd + this.reservedUsd + worst > this.capUsd) return false;
    this.reservedUsd += worst;
    return true;
  }
  settle(worst: number, actual: number, unknown = 0): void {
    this.reservedUsd -= worst;
    this.spentUsd += actual;
    this.unknownUsd += unknown;
  }
  stop(why: string): void {
    this.stopped ??= why;
  }
}

export type MeteredCall = { role: Role; model: string; usage: Usage; costUsd: number; unknownUsd: number; ms: number };

/** The provider answered these before doing any paid work. */
const NOT_BILLED: ReadonlySet<ProviderErrorKind> = new Set(["rate_limit", "overloaded", "auth", "invalid_request", "billing"]);
/** Every later call would fail the same way: stop instead of recording failures that say nothing about a model. */
const POINTLESS: ReadonlySet<ProviderErrorKind> = new Set(["auth", "billing"]);
const NONE: Usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

export type MeterOptions = { inner: ModelProvider; role: Role; ledger: SpendLedger; prices: PriceTable; calls: MeteredCall[]; now: () => number };

/** Wraps a provider: holds every call to the shared cap, and records its tokens, cost and time. */
export class MeteredProvider implements ModelProvider {
  readonly id: string;
  readonly live: boolean;
  readonly countTokens?: ModelProvider["countTokens"];
  private readonly o: MeterOptions;
  constructor(o: MeterOptions) {
    this.o = o;
    this.id = o.inner.id;
    this.live = o.inner.live;
    if (o.inner.countTokens) this.countTokens = o.inner.countTokens.bind(o.inner);
  }

  async generate(q: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    const { inner, role, ledger, prices, calls, now } = this.o;
    if (ledger.stopped) throw new ProviderError("billing", ledger.stopped);
    // Bytes bound tokens from above; the provider's own count is asked for only when bytes alone would refuse (ADR-0037).
    const upper = Buffer.byteLength(JSON.stringify(q), "utf8") + 1000;
    let worst = prices.worstCase(q.model, upper, q.maxOutputTokens);
    let ok = ledger.reserve(worst);
    if (!ok && this.countTokens) {
      const n = await this.countTokens(q, options).catch(() => NaN);
      if (n > 0) ok = ledger.reserve(worst = prices.worstCase(q.model, Math.min(upper, Math.ceil(n * 1.1) + 1000), q.maxOutputTokens));
    }
    if (!ok) {
      ledger.stop(`the next call could pass the total spend cap of $${ledger.capUsd.toFixed(2)}`);
      throw new ProviderError("billing", ledger.stopped!);
    }
    const t0 = now();
    let costUsd = 0;
    let unknownUsd = 0;
    let usage = NONE;
    try {
      const r = await inner.generate(q, options);
      unknownUsd = worst; // until it is priced
      costUsd = prices.cost(r.model.startsWith(`${q.model}-`) ? q.model : r.model, r.usage);
      unknownUsd = 0;
      usage = r.usage;
      return r;
    } catch (e) {
      const kind = e instanceof ProviderError ? e.kind : "unknown";
      if (!NOT_BILLED.has(kind)) unknownUsd = worst;
      if (POINTLESS.has(kind)) ledger.stop(`the provider refused the account (${kind})`);
      throw e;
    } finally {
      ledger.settle(worst, costUsd, unknownUsd);
      calls.push({ role, model: q.model, usage, costUsd, unknownUsd, ms: now() - t0 });
    }
  }
}
