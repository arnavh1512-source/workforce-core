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
  /** "Confirm it is you" with the password, for one action. Takes the session token's hash, as the functions do. */
  const confirmed = async (token: string, action: string, target = "") => member("ws_password_confirmed", token, await member("ws_my_password_hash", token), action, target, true);
  return { member, owner, lookup, signIn, accept, company, person, confirmed };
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

/** Inbox files and the agent's calls (ADR-0048), each as the role that makes them. */
export function agents(pool: pg.Pool, api: ReturnType<typeof calls>) {
  const agent = (fn: string, ...args: unknown[]) =>
    asRoleCommit(pool, "wf_agent", async (c) => (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as any);
  /** A file in the Inbox; `department` null is a drop on the home page. `content` decides the stored bytes. */
  async function drop(token: string, department: string | null, name: string, text: string | null = "some text", o: { unreadable?: string; content?: Buffer } = {}): Promise<string> {
    await files(api).key(token);
    const kind = name.slice(name.lastIndexOf(".") + 1).toLowerCase();
    return api.member("ws_inbox_add", token, department, name, kind, randomUUID(), 1, randomBytes(12), o.content ?? randomBytes(26), name, o.unreadable ? null : text, o.unreadable ?? null);
  }
  const claim = (worker = "w1", lease = 60) => agent("wa_job_claim", worker, lease) as Promise<Record<string, any> | null>;
  const suggest = (job: Record<string, any>, target: string, o: { name?: string; sure?: boolean; missing?: string[]; why?: string } = {}) =>
    agent("wa_job_suggest", job.job, job.fence, target, o.name ?? job.name, o.why ?? "It says so.", o.sure === false ? "unsure" : "sure", o.missing ?? [], "1", "rules", 0) as Promise<{ suggestion: string; automatic: boolean }>;
  const ask = (job: Record<string, any>, options: string[], o: { text?: string; usefulness?: number } = {}) =>
    agent("wa_job_ask", job.job, job.fence, o.text ?? "Where does this file go?", options, o.usefulness ?? 50, {}, "1", "rules", 0) as Promise<string>;
  return { agent, drop, claim, suggest, ask };
}
