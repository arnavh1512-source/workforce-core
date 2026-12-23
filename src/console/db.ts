import type { Pool, PoolClient } from "pg";

/**
 * Database access for console pages of any domain (ADR-0033): a person's
 * reads run read-only as wf_human, a person's decisions run as wf_human
 * through the domain's guarded functions. Never as the schema owner.
 */
export async function asConsoleRole<T>(pool: Pool, role: "wf_human", readOnly: boolean, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
    await c.query(`SET LOCAL ROLE ${role}`);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}
export const humanRead = <T>(pool: Pool, fn: (c: PoolClient) => Promise<T>) => asConsoleRole(pool, "wf_human", true, fn);
export const humanAct = <T>(pool: Pool, fn: (c: PoolClient) => Promise<T>) => asConsoleRole(pool, "wf_human", false, fn);

/** Calls one function of the wf schema. `fn` is always a name written in this code, never input. */
export async function callFn<T>(db: Pick<Pool, "query">, fn: string, args: unknown[]): Promise<T> {
  const r = await db.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args);
  return r.rows[0]!.v as T;
}
/** The owner's one change, or one look, through such a function. */
export const humanCall = <T = void>(pool: Pool, fn: string, args: unknown[]) => humanAct(pool, (c) => callFn<T>(c, fn, args));
export const humanLook = <T>(pool: Pool, fn: string, args: unknown[]) => humanRead(pool, (c) => callFn<T>(c, fn, args));
