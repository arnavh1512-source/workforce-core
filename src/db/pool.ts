import pg from "pg";

/**
 * Connection settings come from the standard libpq environment variables
 * (PGHOST, PGDATABASE, ...) or DATABASE_URL. Nothing is hard-coded and no
 * credential is stored in the repository.
 */
export function createPool(overrides: pg.PoolConfig = {}): pg.Pool {
  const base: pg.PoolConfig = process.env.DATABASE_URL ? { connectionString: process.env.DATABASE_URL } : {};
  return new pg.Pool({ max: 10, ...base, ...overrides });
}
