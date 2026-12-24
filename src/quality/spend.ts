import { isStoppedError } from "../core/stop.ts";
import type { Usage } from "../providers/types.ts";

/**
 * The one path every model call takes to the client's monthly spending cap
 * (ADR-0045): reserve the worst case before the call, then settle to what it
 * really cost, which is also what records the usage. The store is the Queue
 * (wf.spend_reserve / spend_settle) in a real run.
 */
export type SpendReservation = { allowed: boolean; id: string | null; usedUsd: number; capUsd: number };
export type SpendCall = { projectId: string; agent: string; model: string; worstUsd: number; ttlSeconds: number };
export type SpendSettlement = {
  reservationId: string;
  projectId: string;
  objectiveId: string | null;
  taskId: string | null;
  fenceToken: string | null;
  agent: string;
  model: string;
  usage: Usage;
  costUsd: number;
  correlationId: string;
};
export type SpendRole = "worker" | "orchestrator";
export type SpendStore = {
  spendReserve(call: SpendCall, as?: SpendRole): Promise<SpendReservation>;
  spendSettle(s: SpendSettlement, as?: SpendRole): Promise<void>;
  spendRelease(reservationId: string, as?: SpendRole): Promise<void>;
  /** The call may have been billed and its usage is not known. A store that keeps such a
      call at its worst case (ADR-0059) has this; without it the reservation is released. */
  spendUnknown?(reservationId: string, as?: SpendRole): Promise<void>;
  /** Is this client's work stopped (ADR-0051)? The database store answers; stand-ins may leave it out. */
  stopped?(projectId: string): Promise<boolean>;
};

export type SpendHold = {
  ok: true;
  settle(u: { model: string; usage: Usage; costUsd: number; turn: number }): Promise<void>;
  release(): Promise<void>;
  /** As release, for a call whose usage cannot be known. */
  unknown?(): Promise<void>;
};
export type SpendMeter = { reserve(call: { model: string; worstUsd: number; ttlSeconds: number }): Promise<SpendHold | { ok: false; detail: string; stopped?: true }> };

export function spendMeter(store: SpendStore, who: {
  projectId: string;
  agent: string;
  /** Unique per run; the turn is added to it. */
  correlation: string;
  objectiveId?: string;
  taskId?: string;
  fenceToken?: string;
  as?: SpendRole;
  /** A crashed process records nothing; its reservation expires. */
  killed?: () => boolean;
}): SpendMeter {
  const as = who.as ?? "worker";
  return {
    async reserve(call) {
      let r: SpendReservation;
      try {
        r = await store.spendReserve({ projectId: who.projectId, agent: who.agent, ...call }, as);
      } catch (err) {
        if (isStoppedError(err)) return { ok: false, stopped: true, detail: "agents are stopped" };
        throw err;
      }
      if (!r.allowed || r.id === null) {
        return { ok: false, detail: `the monthly AI spending cap of this client would be passed: $${r.usedUsd.toFixed(4)} of $${r.capUsd.toFixed(2)} is used or reserved, and this call could cost $${call.worstUsd.toFixed(4)}. A person raises the cap on the console's Costs page.` };
      }
      const id = r.id;
      return {
        ok: true,
        settle: async (u) => {
          if (who.killed?.()) return;
          await store.spendSettle({
            reservationId: id, projectId: who.projectId, objectiveId: who.objectiveId ?? null, taskId: who.taskId ?? null, fenceToken: who.fenceToken ?? null,
            agent: who.agent, model: u.model, usage: u.usage, costUsd: u.costUsd, correlationId: `${who.correlation}:${u.turn}`,
          }, as);
        },
        release: async () => {
          if (who.killed?.()) return;
          await store.spendRelease(id, as);
        },
        unknown: async () => {
          if (who.killed?.()) return;
          await (store.spendUnknown ? store.spendUnknown(id, as) : store.spendRelease(id, as));
        },
      };
    },
  };
}

/** For fakes and offline comparisons only: no database, so nothing outlives the process. */
export class MemorySpend implements SpendStore {
  readonly settled: SpendSettlement[] = [];
  private readonly held = new Map<string, SpendCall>();
  private n = 0;
  private readonly capUsd: number;
  constructor(capUsd = Infinity) {
    this.capUsd = capUsd;
  }
  get openReservations(): number {
    return this.held.size;
  }
  async spendReserve(call: SpendCall): Promise<SpendReservation> {
    const usedUsd = this.settled.filter((s) => s.projectId === call.projectId).reduce((n, s) => n + s.costUsd, 0)
      + [...this.held.values()].filter((h) => h.projectId === call.projectId).reduce((n, h) => n + h.worstUsd, 0);
    if (usedUsd + call.worstUsd > this.capUsd) return { allowed: false, id: null, usedUsd, capUsd: this.capUsd };
    const id = `m${++this.n}`;
    this.held.set(id, call);
    return { allowed: true, id, usedUsd, capUsd: this.capUsd };
  }
  async spendSettle(s: SpendSettlement): Promise<void> {
    this.held.delete(s.reservationId);
    this.settled.push(s);
  }
  async spendRelease(reservationId: string): Promise<void> {
    this.held.delete(reservationId);
  }
}
