import pg from "pg";

/**
 * Connection settings come from the standard libpq environment variables
 * (PGHOST, PGDATABASE, ...) or DATABASE_URL. Nothing is hard-coded and no
 * credential is stored in the repository.
 */
/**
 * Defaults every long-running component should use. A connection can die
 * without either side noticing (half-open TCP: a partition, a dropped NAT
 * entry); the server's statement_timeout cannot help when the server never
 * sees the query. Found by the M3 connection-cut chaos test, where one claim
 * query waited forever and stalled a worker.
 */
export const RESILIENT_POOL: pg.PoolConfig = {
  query_timeout: 10_000, // client-side deadline on every query; the connection is then discarded
  connectionTimeoutMillis: 5_000,
  keepAlive: true,
  keepAliveInitialDelayMillis: 5_000,
};

export function createPool(overrides: pg.PoolConfig = {}, onError?: (err: Error) => void): pg.Pool {
  const base: pg.PoolConfig = process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {};
  const pool = new pg.Pool({ max: 10, ...RESILIENT_POOL, ...base, ...overrides });
  // An idle connection that the network or the server drops emits 'error' on the
  // pool. Without a listener Node treats it as uncaught and the process exits.
  pool.on("error", (err) => onError?.(err));
  return pool;
}
