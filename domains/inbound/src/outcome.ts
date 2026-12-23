import type { Pool } from "pg";
import type { HandoffSummary } from "./summary.ts";

/**
 * Hands the Front Desk's weekly summary to be carried to the Outcome department
 * (ADR-0055). Call it on a connection that may act as wf_worker. The same week
 * handed again changes nothing, unless it was sent back as incomplete.
 */
export async function handOverSummary(pool: Pool, company: string, summary: HandoffSummary): Promise<string> {
  return (await pool.query(`SELECT wf.frontdesk_hand($1, $2, $3) AS v`, [company, summary.weekStart, JSON.stringify(summary)])).rows[0]!.v as string;
}
