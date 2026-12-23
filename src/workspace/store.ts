import { createHash, randomBytes } from "node:crypto";
import type { Pool } from "pg";

/**
 * The workspace site's only way into the database (ADR-0042): one call per
 * wf.ws_* function, on a login that is a member of wf_member and nothing else.
 * Raw tokens stay here and in the browser; the database gets their SHA-256.
 */
export type Passwords = {
  hash(password: string): Promise<string>;
  verify(password: string, stored: string): Promise<boolean>;
};

export const newToken = () => randomBytes(32).toString("base64url");
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export type Department = { slug: string; name: string };
export type Me = { userId: string; company: string; companyName: string; email: string; name: string; isAdmin: boolean; csrf: string; departments: Department[] };
export type Person = { id: string; email: string; name: string; isAdmin: boolean; status: "invited" | "active" | "disabled"; departments: string[] };
export type State = { status?: string; isAdmin?: boolean; name?: string; departments?: string[]; department?: string; file?: string; parcel?: string; reason?: string; kind?: string };
export type ParcelStatus = "new" | "accepted" | "returned" | "withdrawn";
type ParcelFacts = { id: string; kind: "file" | "request"; title: string; note: string; sender: string; sentAt: string; status: ParcelStatus; decidedBy: string | null; decidedAt: string | null; reason: string | null; answer: string | null };
export type ParcelRow = ParcelFacts & { from: string; to: string };
export type ParcelStep = { id: number; at: string; action: string; by: string; note: string | null; undoes: number | null; undoneBy: number | null };
/** `receiver` and `isSender`: which side the person is on. `copy` (the accepted file) is for the receiving side only. */
export type Parcel = ParcelFacts & { from: Department; to: Department; file: { name: string; kind: string; size: number } | null; receiver: boolean; isSender: boolean; copy: string | null; history: ParcelStep[] };
export type Courier = { department: Department; parcels: ParcelRow[]; more: boolean };
export type Activity = { at: string; action: string; title: string | null; file: string | null; parcel: string | null; by: string };
export type Dashboard = { department: Department; files: number; waiting: number; sentWaiting: number; activity: Activity[] };
export type Notice = { id: number; at: string; kind: string; text: string; department: string | null };
export type Change = { id: number; at: string; action: string; by: string | null; target: string | null; before: State | null; after: State | null; undoes: number | null; undoneBy: number | null; undoable: boolean };

export class WorkspaceStore {
  private readonly pool: Pool;
  constructor(pool: Pool) {
    this.pool = pool;
  }

  private async call<T>(fn: string, ...args: unknown[]): Promise<T> {
    const r = await this.pool.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args);
    return r.rows[0]!.v as T;
  }

  async loginLookup(company: string, email: string): Promise<{ userId: string | null; passwordHash: string | null }> {
    const r = (await this.pool.query(`SELECT user_id, password_hash FROM wf.ws_login_lookup($1, $2)`, [company, email])).rows[0]!;
    return { userId: r.user_id, passwordHash: r.password_hash };
  }
  loginFailed = (company: string, why: "wrong" | "rate_limited") => this.call<void>("ws_login_failed", company, why);
  sessionCreate = (userId: string, passwordHash: string, token: string, csrf: string) => this.call<void>("ws_session_create", userId, passwordHash, tokenHash(token), csrf);
  invitePeek = (token: string) => this.call<{ company: string; companyName: string; email: string; purpose: "invite" | "reset" }>("ws_invite_peek", tokenHash(token));
  inviteAccept = (token: string, passwordHash: string) => this.call<void>("ws_invite_accept", tokenHash(token), passwordHash);

  // Everything below is asked with the session token; the database works out who that is.
  me = (session: string) => this.call<Me>("ws_me", tokenHash(session));
  department = (session: string, slug: string) => this.call<Department>("ws_department", tokenHash(session), slug);
  sessionEnd = (session: string) => this.call<void>("ws_session_end", tokenHash(session));
  sessionEndAll = (session: string) => this.call<void>("ws_session_end_all", tokenHash(session));
  myPasswordHash = (session: string) => this.call<string>("ws_my_password_hash", tokenHash(session));
  changePassword = (session: string, oldHash: string, newHash: string) => this.call<void>("ws_change_password", tokenHash(session), oldHash, newHash);
  listUsers = (session: string) => this.call<Person[]>("ws_list_users", tokenHash(session));
  inviteUser = (session: string, email: string, name: string, departments: string[], admin: boolean, invite: string) => this.call<string>("ws_invite_user", tokenHash(session), email, name, departments, admin, tokenHash(invite));
  newLink = (session: string, user: string, invite: string) => this.call<"invite" | "reset">("ws_new_link", tokenHash(session), user, tokenHash(invite));
  setDepartments = (session: string, user: string, departments: string[]) => this.call<string>("ws_set_departments", tokenHash(session), user, departments);
  setAdmin = (session: string, user: string, admin: boolean) => this.call<string>("ws_set_admin", tokenHash(session), user, admin);
  renameUser = (session: string, user: string, name: string) => this.call<string>("ws_rename_user", tokenHash(session), user, name);
  disableUser = (session: string, user: string) => this.call<string>("ws_disable_user", tokenHash(session), user);
  enableUser = (session: string, user: string) => this.call<string>("ws_enable_user", tokenHash(session), user);
  myNotices = (session: string) => this.call<Notice[]>("ws_my_notices", tokenHash(session));
  /** I opened the department: its new files are not news any more. */
  filesSeen = (session: string, department: string) => this.call<void>("ws_files_seen", tokenHash(session), department);
  dismissNotice = (session: string, notice: number) => this.call<void>("ws_dismiss_notice", tokenHash(session), notice);
  listChanges = (session: string, before: number | null) => this.call<Change[]>("ws_list_changes", tokenHash(session), before);
  undo = (session: string, change: number) => this.call<string>("ws_undo", tokenHash(session), change);

  // ---- department dashboards and the Courier (ADR-0047) ----
  dashboard = (session: string, department: string) => this.call<Dashboard>("ws_dashboard", tokenHash(session), department);
  parcelCounts = (session: string) => this.call<Record<string, number>>("ws_parcel_counts", tokenHash(session));
  courier = (session: string, department: string, box: "inbox" | "sent", before: string | null = null) => this.call<Courier>("ws_courier", tokenHash(session), department, box, before);
  parcelTargets = (session: string, from: string) => this.call<{ department: Department; targets: Department[] }>("ws_parcel_targets", tokenHash(session), from);
  parcel = (session: string, parcel: string) => this.call<Parcel>("ws_parcel", tokenHash(session), parcel);
  sendFile = (session: string, file: string, to: string, note: string) => this.call<string>("ws_parcel_send_file", tokenHash(session), file, to, note);
  sendRequest = (session: string, from: string, to: string, title: string, note: string) => this.call<string>("ws_parcel_send_request", tokenHash(session), from, to, title, note);
  acceptParcel = (session: string, parcel: string, answer: string | null) => this.call<{ file: string | null }>("ws_parcel_accept", tokenHash(session), parcel, answer);
  returnParcel = (session: string, parcel: string, reason: string) => this.call<void>("ws_parcel_return", tokenHash(session), parcel, reason);
  withdrawParcel = (session: string, parcel: string) => this.call<void>("ws_parcel_withdraw", tokenHash(session), parcel);
  undoParcel = (session: string, change: number) => this.call<string>("ws_parcel_undo", tokenHash(session), change);
}

/**
 * Why this login may not run the workspace site. It must be a member of
 * wf_member and of no other role, own nothing in wf and have no table rights.
 */
export async function memberLoginProblems(pool: Pool): Promise<string[]> {
  const r = (
    await pool.query(`
      SELECT current_user AS u, r.rolsuper AS su, r.rolbypassrls AS bypass, r.rolcreaterole AS createrole, r.rolcreatedb AS createdb,
             (SELECT n.nspowner = r.oid FROM pg_namespace n WHERE n.nspname = 'wf') AS owner,
             COALESCE((SELECT pg_has_role(current_user, m.oid, 'MEMBER') FROM pg_roles m WHERE m.rolname = 'wf_member'), false) AS member,
             ARRAY(SELECT o.rolname::text FROM pg_roles o WHERE o.rolname NOT IN (current_user, 'wf_member') AND pg_has_role(current_user, o.oid, 'MEMBER') ORDER BY 1) AS others,
             ARRAY(SELECT c.relname::text FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                    WHERE n.nspname = 'wf' AND c.relkind IN ('r', 'v', 'm', 'p') AND has_table_privilege(c.oid, 'SELECT, INSERT, UPDATE, DELETE') ORDER BY 1) AS tables
        FROM pg_roles r WHERE r.rolname = current_user`)
  ).rows[0] as { u: string; su: boolean; bypass: boolean; createrole: boolean; createdb: boolean; owner: boolean | null; member: boolean; others: string[]; tables: string[] };
  const fix = "create a login with: pnpm workspace:login";
  if (r.su) return [`${r.u} is a superuser; ${fix}`];
  const out: string[] = [];
  if (r.bypass || r.createrole || r.createdb) out.push(`${r.u} can bypass row security, create roles or create databases; ${fix}`);
  if (r.owner) out.push(`${r.u} owns the wf schema; ${fix}`);
  if (!r.member) out.push(`${r.u} is not a member of wf_member; ${fix}`);
  if (r.others.length) out.push(`${r.u} is also a member of ${r.others.slice(0, 5).join(", ")}; ${fix}`);
  if (r.tables.length) out.push(`${r.u} has rights on tables (${r.tables.slice(0, 5).join(", ")}); ${fix}`);
  return out;
}
