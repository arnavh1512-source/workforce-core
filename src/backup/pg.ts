import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { BackupError } from "./format.ts";
import type { Env } from "./places.ts";

/** How to reach one database, and PostgreSQL's own programs of the right version. */
export type Target = { host?: string; port?: number; user?: string; password?: string; database: string };

export function targetFromEnv(env: Env = process.env): Target {
  if (env.DATABASE_URL) {
    const u = new URL(env.DATABASE_URL);
    return { host: u.hostname, port: u.port ? Number(u.port) : undefined, user: decodeURIComponent(u.username) || undefined, password: u.password ? decodeURIComponent(u.password) : undefined, database: u.pathname.slice(1) };
  }
  const user = env.PGUSER ?? env.USER;
  return { host: env.PGHOST, port: env.PGPORT ? Number(env.PGPORT) : undefined, user, password: env.PGPASSWORD, database: env.PGDATABASE ?? user ?? "postgres" };
}

/** For pg_dump and pg_restore: everything, the password too, goes by environment, never as an argument. */
export function childEnv(t: Target, env: Env = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { PATH: env.PATH, HOME: env.HOME, LANG: "C" };
  for (const name of ["PGPASSFILE", "PGSSLMODE", "PGSSLROOTCERT", "PGSSLCERT", "PGSSLKEY"]) if (env[name]) out[name] = env[name];
  if (t.host) out.PGHOST = t.host;
  if (t.port) out.PGPORT = String(t.port);
  if (t.user) out.PGUSER = t.user;
  if (t.password) out.PGPASSWORD = t.password;
  return out;
}

/** The program for this server's major version, or a newer one. */
export async function pgProgram(name: "pg_dump" | "pg_restore", serverMajor: number, env: Env = process.env): Promise<string> {
  const places = env.WF_PG_BIN ? [join(env.WF_PG_BIN, name)] : [`/usr/lib/postgresql/${serverMajor}/bin/${name}`, name];
  for (const program of places) {
    if (program.includes("/") && !existsSync(program)) continue;
    const out = await promisify(execFile)(program, ["--version"]).catch(() => null);
    const major = Number(/\(PostgreSQL\) (\d+)/.exec(out?.stdout ?? "")?.[1] ?? 0);
    if (major >= serverMajor) return program;
  }
  throw new BackupError(`${name} of PostgreSQL ${serverMajor} or newer was not found; install it or set WF_PG_BIN to its folder`);
}
