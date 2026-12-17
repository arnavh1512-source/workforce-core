import pg from "pg";
import { migrateUp } from "../../src/db/migrate.ts";
import { adminQuery, baseConfig, MIGRATIONS, TEMPLATE_DB } from "./helpers.ts";

/** Builds one migrated template database; each test file clones it. */
export default async function setup(): Promise<() => Promise<void>> {
  await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
  await adminQuery(`CREATE DATABASE ${TEMPLATE_DB} TEMPLATE template0`);
  const pool = new pg.Pool({ ...baseConfig(), database: TEMPLATE_DB });
  try {
    await migrateUp(pool, MIGRATIONS);
  } finally {
    await pool.end();
  }
  return async () => {
    await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
  };
}
