import type pg from "pg";

/** The login the daily backup runs as: it can read every table and change nothing (PostgreSQL's pg_read_all_data). */
export async function provisionBackupLogin(admin: pg.Pool | pg.ClientBase, name: string, password: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(name)) throw new Error(`invalid login name ${name}`);
  const there = (await admin.query<{ more: boolean }>(
    `SELECT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls
             OR EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid WHERE m.member = r.oid AND g.rolname <> 'pg_read_all_data')) AS more
       FROM pg_roles r WHERE r.rolname = $1`, [name])).rows[0];
  // Never takes rights from a login that does something else, such as the owner's own.
  if (there?.more) throw new Error(`${name} is a login with more rights than a backup needs; choose a new name`);
  // One that exists has none of these rights (above); repeating them needs a superuser, which a hosted database has not.
  await admin.query(`${there ? "ALTER" : "CREATE"} ROLE ${name} LOGIN${there ? "" : " NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION"} INHERIT PASSWORD '${password.replace(/'/g, "''")}'`);
  await admin.query(`GRANT pg_read_all_data TO ${name}`);
}
