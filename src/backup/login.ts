import type pg from "pg";

/** The login the daily backup runs as: it can read every table and change nothing (PostgreSQL's pg_read_all_data). */
export async function provisionBackupLogin(admin: pg.Pool | pg.ClientBase, name: string, password: string): Promise<void> {
  if (!/^[a-z_][a-z0-9_]{2,62}$/.test(name)) throw new Error(`invalid login name ${name}`);
  const exists = (await admin.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [name])).rowCount;
  await admin.query(`${exists ? "ALTER" : "CREATE"} ROLE ${name} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOREPLICATION INHERIT PASSWORD '${password.replace(/'/g, "''")}'`);
  await admin.query(`GRANT pg_read_all_data TO ${name}`);
}
