import { resolve } from "node:path";
import { createPool } from "../db/pool.ts";
import { migrateDown, migrateUp, migrationStatus } from "../db/migrate.ts";

const DIR = resolve(import.meta.dirname, "../../migrations");
const [cmd = "status", arg] = process.argv.slice(2);
const pool = createPool();
try {
  if (cmd === "up") console.log("applied:", await migrateUp(pool, DIR, arg ? Number(arg) : undefined));
  else if (cmd === "down") console.log("rolled back:", await migrateDown(pool, DIR, arg ? Number(arg) : 1));
  else if (cmd === "status") console.table(await migrationStatus(pool, DIR));
  else {
    console.error("usage: migrate up [target] | down [steps] | status");
    process.exitCode = 2;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
