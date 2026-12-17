import pg from "pg";

/**
 * Connection settings come from the standard libpq environment variables
 * (PGHOST, PGDATABASE, ...) or DATABASE_URL. Nothing is hard-coded and no
 * credential is stored in the repository.
 */
export function createPool(overrides: pg.PoolConfig = {}, onError?: (err: Error) => void): pg.Pool {
  const base: pg.PoolConfig = process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {};
  const pool = new pg.Pool({ max: 10, ...base, ...overrides });
  // An idle connection that the network or the server drops emits 'error' on the
  // pool. Without a listener Node treats it as uncaught and the process exits.
  pool.on("error", (err) => onError?.(err));
  return pool;
}
