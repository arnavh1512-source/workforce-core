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
