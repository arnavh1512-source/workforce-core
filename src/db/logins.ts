import type { Client, Pool, PoolClient } from "pg";

export const BASE_ROLES = ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human", "wf_member", "wf_agent", "wf_carrier", "wf_runner"] as const;
export type BaseRole = (typeof BASE_ROLES)[number];
/** The roles the operator console switches to (reads as wf_human, audit as wf_orchestrator, test runs as wf_worker). Review C5. */
export const CONSOLE_ROLES = ["wf_human", "wf_orchestrator", "wf_worker"] as const;

/**
 * Create a login role that is a member of one wf_* group role. Login roles
 * are never superusers and cannot create roles or databases. Per-database
 * settings made on the group role (statement and idle timeouts, ADR-0013) are
 * copied, because PostgreSQL applies role settings only to the role that logs
 * in, not to its members. The password is supplied by the caller and is
 * never logged or stored here.
 *
 * Needs a connection with CREATEROLE (the migration owner or an admin).
 */
export async function provisionLogin(admin: Pool | PoolClient, opts: { name: string; memberOf: BaseRole | readonly BaseRole[]; password: string }): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(opts.name)) throw new Error(`invalid login name ${opts.name}`);
  const roles: readonly BaseRole[] = typeof opts.memberOf === "string" ? [opts.memberOf] : opts.memberOf;
  if (!roles.length) throw new Error("a login needs at least one base role");
  for (const r of roles) if (!BASE_ROLES.includes(r)) throw new Error(`unknown base role ${r}`);
  const there = (await admin.query<{ more: boolean }>(
    `SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolbypassrls OR rolreplication AS more FROM pg_roles WHERE rolname = $1`, [opts.name])).rows[0];
  // An owner that is no superuser (a hosted database) may not even repeat NOSUPERUSER in an ALTER,
  // so it is said only when there is a right to take away.
  const plain = there && !there.more ? "" : " NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION";
  // DDL cannot take bind parameters: the name is validated above and the password
  // is a quoted literal. Note: with log_statement = 'ddl' or 'all', PostgreSQL
  // writes this statement (password included) to its server log.
  await admin.query(`${there ? "ALTER" : "CREATE"} ROLE ${opts.name} LOGIN${plain} INHERIT PASSWORD ${quote(opts.password)}`);
  for (const r of roles) await admin.query(`GRANT ${r} TO ${opts.name}`);
  // Settings of the first role listed win (statement and idle timeouts are the same for all wf_* roles).
  const settings = await admin.query<{ setting: string }>(
    `SELECT unnest(s.setconfig) AS setting FROM pg_db_role_setting s
      WHERE s.setrole = (SELECT oid FROM pg_roles WHERE rolname = $1)
        AND s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())`,
    [roles[0]],
  );
  const db = (await admin.query<{ d: string }>(`SELECT current_database() AS d`)).rows[0]!.d;
  for (const { setting } of settings.rows) {
    const eq = setting.indexOf("=");
    const key = setting.slice(0, eq);
    if (!/^[a-z_]+$/.test(key)) continue;
    await admin.query(`ALTER ROLE ${opts.name} IN DATABASE ${quoteIdent(db)} SET ${key} = ${quote(setting.slice(eq + 1))}`);
  }
}

/** Drop a login role created by provisionLogin (only from this database's grants). */
export async function dropLogin(admin: Pool | PoolClient | Client, name: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(name)) throw new Error(`invalid login name ${name}`);
  await admin.query(`DROP OWNED BY ${name}`).catch(() => {});
  await admin.query(`DROP ROLE IF EXISTS ${name}`);
}

/** A SQL string literal (standard_conforming_strings is on by default since PostgreSQL 9.1). */
function quote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

function quoteIdent(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}
