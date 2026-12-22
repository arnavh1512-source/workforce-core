import { createHash, randomBytes, randomUUID } from "node:crypto";
import type pg from "pg";
import { asRoleCommit } from "./helpers.ts";

/** Calls to the workspace functions, each as the role that would make them in real use. */
export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
export const newHash = () => sha(randomBytes(32).toString("hex"));
export const fakePassword = () => `scrypt$test$${randomBytes(9).toString("base64url")}`;

export function calls(pool: pg.Pool) {
  const run = (role: "wf_member" | "wf_human", fn: string, args: unknown[]) =>
    asRoleCommit(pool, role, async (c) => (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as any);
  const member = (fn: string, ...args: unknown[]) => run("wf_member", fn, args);
  const owner = (fn: string, ...args: unknown[]) => run("wf_human", fn, args);

  const lookup = (company: string, email: string) =>
    asRoleCommit(pool, "wf_member", async (c) => (await c.query(`SELECT * FROM wf.ws_login_lookup($1, $2)`, [company, email])).rows as Array<{ user_id: string | null; password_hash: string | null }>);

  async function signIn(company: string, email: string): Promise<string> {
    const [u] = await lookup(company, email);
    const token = newHash();
    await member("ws_session_create", u!.user_id, u!.password_hash, token, "c".repeat(43));
    return token;
  }
  async function accept(invite: string, company: string, email: string) {
    await member("ws_invite_accept", invite, fakePassword());
    const token = await signIn(company, email);
    return { token, id: (await member("ws_me", token)).userId as string, email, company };
  }
  /** A company with one signed-in admin. */
  async function company(id: string) {
    await owner("ws_owner_create_company", "owner", id, `Company ${id}`);
    const invite = newHash();
    await owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", invite);
    return accept(invite, id, `boss@${id}.test`);
  }
  /** A signed-in person invited by an admin. */
  async function person(admin: { token: string; company: string }, name: string, departments: string[], isAdmin = false) {
    const invite = newHash();
    const email = `${name}@${admin.company}.test`;
    await member("ws_invite_user", admin.token, email, name, departments, isAdmin, invite);
    return accept(invite, admin.company, email);
  }
  return { member, owner, lookup, signIn, accept, company, person };
}

/** A file as the app would hand it over: the database never sees what is inside, so random bytes do. */
export function files(api: ReturnType<typeof calls>) {
  /** The company's (stand-in) wrapped data key, made on first use. */
  const key = (token: string) => api.member("ws_file_key_set", token, randomBytes(60), 1);
  async function add(token: string, department: string, name: string, size = 10, kind = name.slice(name.lastIndexOf(".") + 1).toLowerCase()): Promise<string> {
    await key(token);
    return api.member("ws_file_add", token, department, name, kind, randomUUID(), 1, randomBytes(12), randomBytes(size + 16));
  }
  return { key, add };
}
