/**
 * The stop drill (ADR-0051): stops, checks that nothing moves, starts again and
 * prints a report. Run it now and then, so the switch is known to work.
 *   pnpm stop:drill                       everything
 *   pnpm stop:drill -- --company acme     one company
 *   pnpm stop:drill -- --seconds 30       watch for longer (default 6)
 * PG* / DATABASE_URL: the console's login (`pnpm console:login`). It refuses to
 * run while something is already stopped, so it never ends a real stop. It uses
 * no AI, sends nothing and leaves no work behind; the drill itself is in the
 * log, in Changes and in the admins' notices.
 */
import { pathToFileURL } from "node:url";
import type { Pool, PoolClient } from "pg";
import { asConsoleRole, humanAct, humanRead } from "../console/db.ts";
import { createPool } from "../db/pool.ts";

export type DrillReport = { ok: boolean; lines: string[]; inForceMs: number; probes: Record<string, boolean>; activity: Record<string, number> };
export type DrillOptions = { project?: string | null; seconds?: number; operator?: string };

/** Tries something a program ignoring the switch would try, as a worker, and always takes it back. */
async function probe(pool: Pool, sql: string, args: unknown[], refusedIf: (rows: number) => boolean): Promise<boolean> {
  const c: PoolClient = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL ROLE wf_worker");
    const r = await c.query(sql, args);
    return refusedIf(r.rowCount ?? 0);
  } catch (err) {
    if ((err as { code?: string }).code === "WF190") return true;
    throw err;
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

export async function runDrill(pool: Pool, o: DrillOptions = {}): Promise<DrillReport> {
  const project = o.project ?? null;
  const seconds = o.seconds ?? 6;
  const operator = o.operator ?? "stop:drill";
  const scope = project ?? "everything";
  const stops = () => humanRead(pool, async (c) => (await c.query(`SELECT wf.stops_list() AS v`)).rows[0].v as Array<{ project: string | null; level: string; at: string }>);
  if ((await stops()).some((s) => project === null || s.project === null || s.project === project)) {
    throw new Error("something is already stopped. A drill would end it, so it does not run. Start agents again first.");
  }
  const started = Date.now();
  await humanAct(pool, async (c) => void (await c.query(`SELECT wf.stop_set($1, 'A drill: nothing is wrong', $2)`, [project, operator])));
  let report: DrillReport;
  try {
    // As the database wrote it, to the microsecond: everything after this must be still.
    const since = (await humanRead(pool, async (c) => (await c.query(`SELECT max(x->>'at') AS at FROM jsonb_array_elements(wf.stops_list()) x`)).rows[0].at as string));
    const target = project ?? "stop-drill";
    const probes = {
      "take a job": await probe(pool, `SELECT * FROM wf.claim_task('stop-drill', 1, NULL, $1)`, [project], (n) => n === 0),
      "reserve money for an AI call": await probe(pool, `SELECT * FROM wf.spend_reserve($1, 'stop-drill', 'stop-drill', 0, 30)`, [target], () => false),
      "take ownership of an action": await probe(pool, `SELECT wf.own_claim('stop_drill', $1, 'drill', 'stop-drill', 1)`, [target], () => false),
    };
    const inForceMs = Date.now() - started;
    await new Promise((r) => setTimeout(r, seconds * 1000));
    const activity = await asConsoleRole(pool, "wf_human", true, async (c) => (await c.query(`SELECT wf.stop_activity($1, $2) AS v`, [project, since])).rows[0].v as Record<string, number>);
    const moved = activity.claims! + activity.operations! + activity.reservations! + activity.agentJobs!;
    const ok = Object.values(probes).every(Boolean) && moved === 0 && inForceMs < 5000;
    report = {
      ok, inForceMs, probes, activity,
      lines: [
        `Stop drill: ${scope}`,
        `In force, and checked, after ${inForceMs} ms (the limit is 5000 ms).`,
        ...Object.entries(probes).map(([what, refused]) => `  A program that tried to ${what}: ${refused ? "got nothing" : "WAS LET THROUGH"}`),
        `Watched for ${seconds} s. New jobs taken: ${activity.claims}. New tool actions: ${activity.operations}. New AI calls: ${activity.reservations}. File agent jobs running: ${activity.agentJobs}.`,
        activity.stillRunning
          ? `${activity.stillRunning} job(s) were still finishing a step that had begun before the stop; they wait where they are.`
          : "No job was still in the middle of a step.",
        ...(activity.settled ? [`${activity.settled} AI call(s) made before the stop finished, and their cost was recorded.`] : []),
      ],
    };
  } finally {
    await humanAct(pool, async (c) => void (await c.query(`SELECT wf.stop_lift($1, 'owner', 'The drill is over', $2)`, [project, operator])));
  }
  report.lines.push("Started again.", report.ok ? "RESULT: the switch works." : "RESULT: FAILED. Do not rely on the switch until this is looked into.");
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (name: string) => {
    const i = process.argv.indexOf(name);
    return i > 0 ? process.argv[i + 1] : undefined;
  };
  const pool = createPool({ statement_timeout: 10_000 });
  try {
    const seconds = Number(arg("--seconds") ?? 6);
    const r = await runDrill(pool, { project: arg("--company") ?? null, seconds: Number.isFinite(seconds) && seconds >= 0 ? Math.min(seconds, 600) : 6, operator: `stop:drill (${process.env.USER ?? process.env.USERNAME ?? "operator"})` });
    console.log(r.lines.join("\n"));
    process.exitCode = r.ok ? 0 : 1;
  } catch (err) {
    console.error(`the drill did not run: ${(err as Error).message}`);
    process.exitCode = 2;
  } finally {
    await pool.end();
  }
}
