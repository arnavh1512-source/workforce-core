import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { isStoppedError } from "../core/stop.ts";

/**
 * Dash, the carrier (ADR-0055). Rules only: no model, no cost. It takes each
 * finished piece of work to the Outcome department. It never holds, reads or
 * changes the content: it names an errand, and the database checks the maker's
 * own row and delivers it, once. Logs carry ids and codes only.
 */
export type CarrierOptions = {
  worker?: string;
  leaseSeconds?: number;
  log?: (line: string) => void;
  /** Tests stop the program here, as a crash between two steps would. */
  crash?: (after: CarrierStep) => void;
};
export type CarrierStep = "claim" | "check" | "deliver";
type Errand = { errand: string; fence: number; company: string; maker: string };
export type CarriedCounts = { delivered: number; returned: number; other: number };

/** Carries everything that waits, one errand at a time. */
export async function carryOnce(pool: Pool, o: CarrierOptions = {}): Promise<CarriedCounts> {
  const worker = o.worker ?? `dash-${randomUUID().slice(0, 8)}`;
  const call = async <T>(fn: string, args: unknown[]) => (await pool.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T;
  const counts: CarriedCounts = { delivered: 0, returned: 0, other: 0 };
  for (let i = 0; i < 500; i++) {
    const job = await call<Errand | null>("wc_claim", [worker, o.leaseSeconds ?? 60]);
    if (!job) break;
    o.crash?.("claim");
    try {
      const missing = await call<string[] | null>("wc_check", [job.errand, job.fence]);
      o.crash?.("check");
      const state = missing?.length
        ? await call<string>("wc_return", [job.errand, job.fence])
        : (await call<{ state: string }>("wc_deliver", [job.errand, job.fence])).state;
      o.crash?.("deliver");
      counts[state === "delivered" ? "delivered" : state === "returned" ? "returned" : "other"]++;
    } catch (err) {
      // Stopped between two steps: the errand waits, and its short lease runs out.
      if (isStoppedError(err)) continue;
      const code = (err as { code?: string }).code;
      // A database refusal about this one errand must not hold up the rest; anything else ends the run.
      if (!code) throw err;
      o.log?.(`errand ${job.errand} was not carried (${code}); it will be tried again`);
      counts.other++;
    }
  }
  return counts;
}

/** Makes the requests that regular work is due for. Returns how many. */
export async function makeRegular(pool: Pool, now: Date | null = null): Promise<number> {
  return (await pool.query(`SELECT wf.wc_schedules($1) AS v`, [now])).rows[0]!.v as number;
}

/** Once a month the admins of a company with real work are asked what it was worth (ADR-0071). Returns how many companies. */
export async function askWorth(pool: Pool, now: Date | null = null): Promise<number> {
  return (await pool.query(`SELECT wf.wc_worth_ask($1) AS v`, [now])).rows[0]!.v as number;
}
