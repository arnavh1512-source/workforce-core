import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin, type BaseRole } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer, type WorkspaceOptions } from "../../../src/workspace/server.ts";
import { memberLoginProblems, tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

const PW = "a long test password";
const suffix = randomBytes(3).toString("hex");
const passwords = { hash: hashPassword, verify: verifyPassword };
let db: TestDb;
let api: ReturnType<typeof calls>;
let tcp: { host: string; port: number };
let pool: pg.Pool;
let server: WorkspaceServer;
let base: string;
const logins: string[] = [];
const extra: Array<WorkspaceServer | pg.Pool> = [];

async function login(memberOf: BaseRole | BaseRole[]): Promise<{ pool: pg.Pool; name: string; password: string }> {
  const name = `wstest_${suffix}_${logins.length}`;
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name, memberOf, password });
  logins.push(name);
  const p = new pg.Pool({ ...tcp, database: db.name, user: name, password, max: 6 });
  p.on("error", () => {});
  return { pool: p, name, password };
}

async function start(o: Partial<WorkspaceOptions> = {}): Promise<{ server: WorkspaceServer; base: string }> {
  const s = new WorkspaceServer({ pool, passwords, ...o });
  const port = await s.listen(0, "127.0.0.1");
  extra.push(s);
  return { server: s, base: `http://127.0.0.1:${port}` };
}

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  tcp = await tcpTarget();
  pool = (await login("wf_member")).pool;
  ({ server, base } = await start());
});
afterAll(async () => {
  for (const x of extra) if (x instanceof WorkspaceServer) await x.close();
  await pool?.end();
  for (const x of extra) if (x instanceof pg.Pool) await x.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  for (const name of logins) await dropLogin(admin, name);
  await admin.end();
});

/** A browser with a cookie jar. */
class Browser {
  readonly jar = new Map<string, string>();
  readonly base: string;
  constructor(at: string = base) {
    this.base = at;
  }
  private async send(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    const res = await fetch(this.base + path, {
      method,
      redirect: "manual",
      body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }), ...headers },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
  }
  get(path: string) {
    return this.send("GET", path);
  }
  post(path: string, fields: Array<[string, string]> | Record<string, string> = {}, headers: Record<string, string> = {}) {
    return this.send("POST", path, new URLSearchParams(fields as Record<string, string>).toString(), headers);
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
  }
  /** A POST from one of my own pages. */
  async act(path: string, fields: Array<[string, string]> = []) {
    return this.post(path, [["_csrf", await this.csrf()], ...fields]);
  }
  async openForm(path: string) {
    const page = await this.get(path);
    return { page, token: /name="form_token" value="([^"]+)"/.exec(page.text)?.[1] ?? "" };
  }
  async signIn(company: string, email: string, password = PW) {
    const { token } = await this.openForm("/login");
    return this.post("/login", { form_token: token, company, email, password });
  }
  async accept(link: string, password = PW, again = password) {
    const path = new URL(link).pathname;
    const { token } = await this.openForm(path);
    return this.post(path, { form_token: token, password, again });
  }
}

const linkIn = (text: string) => /<pre>(http[^<]+)<\/pre>/.exec(text)![1]!;

/** A company with a signed-in admin, set up the way the operator does it. */
async function company(id: string, at = base) {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  const browser = new Browser(at);
  expect((await browser.accept(`${at}/invite/${token}`)).location).toBe("/login?set=1");
  expect((await browser.signIn(id, `boss@${id}.test`)).location).toBe("/");
  return { browser, id, inviteToken: token };
}
async function join(admin: { browser: Browser; id: string }, name: string, departments: string[], display = name, asAdmin = false) {
  const email = `${name}@${admin.id}.test`;
  const res = await admin.browser.act("/people/invite", [["email", email], ["name", display], ...departments.map((d) => ["department", d] as [string, string]), ...(asAdmin ? [["admin", "yes"] as [string, string]] : [])]);
  expect(res.status).toBe(200);
  const link = linkIn(res.text);
  const browser = new Browser(admin.browser.base);
  await browser.accept(link);
  expect((await browser.signIn(admin.id, email)).location).toBe("/");
  const id = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = $1 AND email = $2`, [admin.id, email])).rows[0].id as string;
  return { browser, id, email, link };
}
const snapshot = async (c: string) =>
  JSON.stringify((await db.pool.query(`SELECT id, status, is_admin, display_name, password_hash, wf._ws_departments_of(id) AS d, (SELECT count(*) FROM wf.ws_invites i WHERE i.user_id = u.id) AS links FROM wf.ws_users u WHERE company = $1 ORDER BY id`, [c])).rows);

let a: Awaited<ReturnType<typeof company>>, b: typeof a;
let sam: Awaited<ReturnType<typeof join>>, bSid: typeof sam;
beforeAll(async () => {
  a = await company("acme");
  b = await company("beta");
  sam = await join(a, "sam", ["sales"]);
  bSid = await join(b, "sid", ["hr"]);
});

// A department's page is its files, so those are asked of a second site that has a key for them.
let withFiles = "";
const keyDir = mkdtempSync(resolve(tmpdir(), "wf-http-key-"));
beforeAll(async () => {
  createKeyFile(resolve(keyDir, "master.key"));
  withFiles = (await start({ masterKeyFile: resolve(keyDir, "master.key") })).base;
});
afterAll(() => rmSync(keyDir, { recursive: true, force: true }));
const at = (b: Browser) => {
  const x = new Browser(withFiles);
  for (const [k, v] of b.jar) x.jar.set(k, v);
  return x;
};

describe("the database login", () => {
  it("accepts a wf_member login and nothing stronger", async () => {
    expect(await memberLoginProblems(pool)).toEqual([]);
    expect(await memberLoginProblems(db.pool)).toEqual([expect.stringContaining("superuser")]);
    for (const [roles, says] of [["wf_human", "not a member of wf_member"], [["wf_member", "wf_human"], "also a member of wf_human"], [["wf_member", "wf_worker"], "also a member of wf_worker"]] as const) {
      const l = await login(roles as BaseRole | BaseRole[]);
      extra.push(l.pool);
      expect((await memberLoginProblems(l.pool)).join(" ")).toContain(says);
    }
    const t = await login("wf_member");
    extra.push(t.pool);
    await db.pool.query(`GRANT SELECT ON wf.ws_users TO ${t.name}`);
    expect((await memberLoginProblems(t.pool)).join(" ")).toContain("rights on tables (ws_users)");
    await db.pool.query(`ALTER ROLE ${t.name} CREATEDB`);
    expect((await memberLoginProblems(t.pool)).join(" ")).toContain("create databases");
  });

  it("the program refuses to start with a stronger login", async () => {
    const l = await login("wf_human");
    extra.push(l.pool);
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, "../../workspace.ts")], {
      env: { PATH: process.env.PATH, PGHOST: tcp.host, PGPORT: String(tcp.port), PGDATABASE: db.name, PGUSER: l.name, PGPASSWORD: l.password, WF_WORKSPACE_PORT: "0" },
    });
    let err = "";
    child.stderr.on("data", (d) => (err += d));
    const exit = await new Promise((r) => child.on("exit", r));
    expect({ exit, says: err.includes("will not start") }).toEqual({ exit: 2, says: true });
  });
});

describe("departments on the site", () => {
  it("a person sees their own departments only; another one is not found", async () => {
    const home = await sam.browser.get("/");
    expect(home.text).toContain(`href="/d/sales"`);
    expect(home.text).not.toContain(`href="/d/hr"`);
    expect((await at(sam.browser).get("/d/sales")).text).toContain("<h1>Sales</h1>");
    const missing = await at(sam.browser).get("/d/nope");
    for (const path of ["/d/hr", "/d/finance", "/d/front_desk"]) {
      const res = await sam.browser.get(path);
      expect([res.status, res.text]).toEqual([404, missing.text]);
    }
    expect((await at(a.browser).get("/d/hr")).status).toBe(200);
  });

  it("a department only another company has is not found, for its admin too", async () => {
    await db.pool.query(`INSERT INTO wf.ws_departments (company, slug, name, position) VALUES ('beta', 'secret_lab', 'Secret lab', 99)`);
    expect((await at(b.browser).get("/d/secret_lab")).status).toBe(200);
    for (const who of [a.browser, sam.browser, bSid.browser]) expect((await at(who).get("/d/secret_lab")).status).toBe(404);
    expect((await a.browser.get("/")).text).not.toContain("Secret lab");
  });

  it("changing someone's departments changes what they see on their next request", async () => {
    const w = await join(a, "moves", ["legal"]);
    await a.browser.act(`/people/${w.id}/departments`, [["department", "it"], ["department", "hr"]]);
    expect([(await at(w.browser).get("/d/legal")).status, (await at(w.browser).get("/d/it")).status, (await at(w.browser).get("/d/hr")).status]).toEqual([404, 200, 200]);
  });
});

describe("every signed-in page and action, against other companies and other people", () => {
  const NONE = "00000000-0000-0000-0000-000000000000";
  // One entry per route of the server. `deny` says what a non-admin and another company's admin get.
  const routes = (): Record<string, { path: string; fields?: Array<[string, string]>; adminOnly?: boolean; foreign?: string }> => ({
    "GET ^\\/$": { path: "/" },
    // Outcome (ADR-0055); other companies' and people's results are tried in workspace-outcome-http.test.ts.
    "GET outcome department": { path: "/d/outcome" },
    "GET ^/outcome$": { path: "/outcome" },
    "GET result": { path: `/outcome/results/${NONE}` },
    "GET evidence": { path: `/outcome/results/${NONE}/evidence/0` },
    "GET copy": { path: `/outcome/results/${NONE}/copy` },
    "GET download": { path: `/outcome/results/${NONE}/pdf` },
    result_accept: { path: `/outcome/results/${NONE}/accept` },
    result_not_right: { path: `/outcome/results/${NONE}/not-right` },
    result_change: { path: `/outcome/results/${NONE}/change` },
    result_ask: { path: `/outcome/results/${NONE}/ask` },
    result_keep: { path: `/outcome/results/${NONE}/keep` },
    result_undo: { path: "/outcome/changes/1/undo" },
    "GET ask": { path: "/d/hr/ask" },
    ask_send: { path: "/d/hr/ask" },
    regular: { path: "/d/hr/regular", fields: [["question", "q"], ["when", "week:1"]], adminOnly: true },
    ask_cancel: { path: `/outcome/asks/${NONE}/cancel` },
    regular_end: { path: `/outcome/regular/${NONE}/end`, adminOnly: true },
    "GET ^\\/guide$": { path: "/guide" },
    // The tour and "Meet your departments" (ADR-0061); their own rules are in workspace-tour-http.test.ts.
    "GET ^/meet$": { path: "/meet" },
    "GET meet department": { path: "/meet/sales" },
    practice_start: { path: "/meet/sales/practice" },
    practice_remove: { path: "/practice/sales/remove" },
    tour_next: { path: "/tour/next" },
    tour_skip: { path: "/tour/skip" },
    tour_restart: { path: "/tour/restart" },
    checklist_hide: { path: "/checklist/hide", adminOnly: true },
    "GET ^\\/account$": { path: "/account" },
    // The company's AI key and the department agents (ADR-0057); their own rules are in workspace-runner-http.test.ts.
    "GET ^/ai-key$": { path: "/ai-key", adminOnly: true },
    ai_key_open: { path: "/ai-key/open", adminOnly: true },
    ai_key_set: { path: "/ai-key/set", adminOnly: true },
    ai_key_remove: { path: "/ai-key/remove", adminOnly: true },
    ai_key_test: { path: "/ai-key/test", adminOnly: true },
    // Connected tools (ADR-0069); their own rules are in workspace-tools-http.test.ts.
    "GET tools": { path: "/d/hr/tools" },
    "GET free-tools": { path: "/d/hr/free-tools" },
    tool_open: { path: "/d/hr/tools/keka/open", adminOnly: true },
    tool_set: { path: "/d/hr/tools/keka/set", adminOnly: true },
    tool_read: { path: `/tools/${NONE}/read` },
    tool_remove: { path: `/tools/${NONE}/remove`, adminOnly: true },
    // Changes in a connected tool (ADR-0070); their own rules are in workspace-changes-http.test.ts.
    tool_allow: { path: `/tools/${NONE}/allow`, adminOnly: true },
    tool_forbid: { path: `/tools/${NONE}/forbid`, adminOnly: true },
    change_undo: { path: `/tools/changes/${NONE}/undo`, adminOnly: true },
    // Not found before anything else is said about who may.
    changes_decide: { path: `/outcome/results/${NONE}/changes`, fields: [["answer", "yes"], ["change", NONE]] },
    // The AI money page (ADR-0059); who sees what is tried in workspace-money-http.test.ts.
    "GET ^/ai-money$": { path: "/ai-money" },
    "GET money excel": { path: "/ai-money/excel" },
    money_set: { path: "/ai-money/set", fields: [["what", "limit"], ["amount", "5"]], adminOnly: true },
    // What the work was worth (ADR-0071); who sees what is tried in workspace-worth-http.test.ts.
    "GET ^/worth$": { path: "/worth" },
    worth_say: { path: `/outcome/results/${NONE}/worth`, fields: [["minutes", "60"]] },
    worth_remove: { path: `/outcome/results/${NONE}/worth/remove` },
    worth_confirm: { path: `/worth/${NONE}/confirm`, fields: [["answer", "yes"]], adminOnly: true },
    worth_preview: { path: "/worth/share/preview", fields: [["totals", "yes"]], adminOnly: true },
    worth_share: { path: "/worth/share", fields: [["totals", "yes"]], adminOnly: true },
    worth_stop: { path: "/worth/share/stop", adminOnly: true },
    // Find my money (ADR-0095); its own rules are in find-money-http.test.ts. Somebody who is no admin sees the cases given to them.
    "GET ^/find-money$": { path: "/find-money" },
    find_lists: { path: "/find-money/lists", fields: [["file", NONE], ["skip", "yes"]], adminOnly: true },
    "GET find": { path: `/find-money/${NONE}` },
    find_give: { path: `/find-money/${NONE}/give`, adminOnly: true },
    find_say: { path: `/find-money/${NONE}/say`, fields: [["outcome", "paid"]] },
    find_undo: { path: "/find-money/said/1/undo" },
    // The company's own copy and leaving (ADR-0099); its own rules are in leaving-http.test.ts.
    "GET ^/your-data$": { path: "/your-data", adminOnly: true },
    leave_copy: { path: "/your-data/copy", adminOnly: true },
    leave_erase: { path: "/your-data/erase", fields: [["company", "acme"]], adminOnly: true },
    leave_keep: { path: "/your-data/keep", adminOnly: true },
    // Goals (ADR-0073); their own rules are in goals-http.test.ts.
    "GET ^/goals$": { path: "/goals", adminOnly: true },
    goal_create: { path: "/goals", fields: [["words", "g"], ["how", "hand"]], adminOnly: true },
    "GET goal": { path: `/goals/${NONE}`, adminOnly: true },
    goal_split: { path: `/goals/${NONE}/split`, adminOnly: true },
    goal_give: { path: `/goals/${NONE}/give`, fields: [["department", "hr"], ["task", "x y z"]], adminOnly: true },
    goal_add: { path: `/goals/${NONE}/add`, fields: [["department", "hr"], ["task", "x y z"]], adminOnly: true },
    goal_close: { path: `/goals/${NONE}/close`, adminOnly: true },
    goal_reopen: { path: `/goals/${NONE}/reopen`, adminOnly: true },
    goal_take_back: { path: `/goal-parts/${NONE}/take-back`, adminOnly: true },
    goal_send_again: { path: `/goal-parts/${NONE}/send-again`, adminOnly: true },
    goal_done: { path: `/goal-parts/${NONE}/done` },
    goal_stuck: { path: `/goal-parts/${NONE}/stuck` },
    goal_undo: { path: `/goal-parts/${NONE}/undo` },
    ask_advisor: { path: "/ask", fields: [["question", "what next?"]], adminOnly: true },
    // Ambrose's regular report (ADR-0076); its own rules are in reports-http.test.ts.
    // How we do it, and kept answers (ADR-0077); their own rules are in company-memory-http.test.ts.
    "GET how": { path: "/d/hr/how" },
    how_write: { path: "/d/hr/how", fields: [["body", "x"], ["do", "use"]], adminOnly: true },
    how_draft: { path: "/d/hr/how/draft", adminOnly: true },
    how_discard: { path: "/d/hr/how/discard", adminOnly: true },
    how_stop: { path: "/d/hr/how/stop", adminOnly: true },
    how_back: { path: "/d/hr/how/back", adminOnly: true },
    answer_edit: { path: `/answers/${NONE}/edit`, fields: [["reply", "x"]] },
    answer_delete: { path: `/answers/${NONE}/delete` },
    "GET ^/reports$": { path: "/reports", adminOnly: true },
    report_set: { path: "/reports", fields: [["question", "q"], ["when", "week:1"]], adminOnly: true },
    report_stop: { path: `/reports/${NONE}/stop`, adminOnly: true },
    money_undo: { path: "/ai-money/undo", fields: [["what", "limit"]], adminOnly: true },
    "POST ^\\/logout$": { path: "/logout" },
    "POST ^\\/account\\/sign-out-everywhere$": { path: "/account/sign-out-everywhere" },
    "POST ^\\/account\\/password$": { path: "/account/password" },
    "GET ^\\/people$": { path: "/people", adminOnly: true },
    "POST ^\\/people\\/invite$": { path: "/people/invite", fields: [["email", "x@acme.test"], ["name", "X"]], adminOnly: true },
    departments: { path: `/people/${sam.id}/departments`, fields: [["department", "hr"]], adminOnly: true, foreign: `/people/${bSid.id}/departments` },
    admin: { path: `/people/${sam.id}/admin`, fields: [["admin", "yes"]], adminOnly: true, foreign: `/people/${bSid.id}/admin` },
    rename: { path: `/people/${sam.id}/rename`, fields: [["name", "Zed"]], adminOnly: true, foreign: `/people/${bSid.id}/rename` },
    disable: { path: `/people/${sam.id}/disable`, adminOnly: true, foreign: `/people/${bSid.id}/disable` },
    enable: { path: `/people/${sam.id}/enable`, adminOnly: true, foreign: `/people/${bSid.id}/enable` },
    link: { path: `/people/${sam.id}/link`, adminOnly: true, foreign: `/people/${bSid.id}/link` },
    "GET ^\\/changes$": { path: "/changes", adminOnly: true },
    "GET ^\\/stop$": { path: "/stop", adminOnly: true },
    "POST ^\\/stop$": { path: "/stop", fields: [["reason", "why"]], adminOnly: true },
    "POST ^\\/stop\\/start$": { path: "/stop/start", fields: [["confirm", "yes"]], adminOnly: true },
    "POST ^\\/changes\\/(\\d{1,15})\\/undo$": { path: "/changes/1/undo", adminOnly: true, foreign: "/changes/BETA/undo" },
    "POST ^\\/notices\\/(\\d{1,15})\\/dismiss$": { path: "/notices/1/dismiss" },
    // What's new and the kind of business (ADR-0075); their own rules are in workspace-news-http.test.ts.
    look_set: { path: "/look", fields: [["choice", "off"]] },
    look_company: { path: "/look/company", fields: [["choice", "quiet"]], adminOnly: true },
    "GET ^/news$": { path: "/news" },
    news_read_all: { path: "/news/read-all" },
    news_choices: { path: "/news/choices" },
    "GET ^/business$": { path: "/business", adminOnly: true },
    business_set: { path: "/business", fields: [["kind", "manufacturing"]], adminOnly: true },
    business_hide: { path: "/business/hide", adminOnly: true },
    "GET ^/feedback$": { path: "/feedback" },
    "POST ^/feedback/preview$": { path: "/feedback/preview" },
    "POST ^/feedback/send$": { path: "/feedback/send" },
    preview_answer: { path: "/feedback/1/answer" },
    answer: { path: "/feedback/1/answer-send", fields: [["text", "x"]], foreign: "/feedback/BETA/answer-send" },
    withdraw: { path: "/feedback/1/withdraw", foreign: "/feedback/BETA/withdraw" },
    // Get help (ADR-0053); other companies' conversations are tried in workspace-help-http.test.ts.
    "GET ^/help$": { path: "/help" },
    "GET help thread": { path: `/help/t/${NONE}` },
    help_preview: { path: "/help/preview" },
    help_send: { path: "/help/send" },
    help_reply_preview: { path: `/help/t/${NONE}/preview` },
    help_reply_send: { path: `/help/t/${NONE}/send` },
    help_forward: { path: `/help/t/${NONE}/forward` },
    help_close: { path: `/help/t/${NONE}/close` },
    help_reopen: { path: `/help/t/${NONE}/reopen` },
    // Repeated work (ADR-0087); other people's cards are tried in repeats-http.test.ts.
    "GET ^/repeats$": { path: "/repeats" },
    "GET repeat": { path: `/repeats/${NONE}` },
    repeat_answer: { path: `/repeats/${NONE}/answer` },
    repeat_take: { path: `/repeats/${NONE}/take` },
    repeat_not_now: { path: `/repeats/${NONE}/not-now` },
    repeat_never: { path: `/repeats/${NONE}/never` },
    repeat_now: { path: `/repeats/${NONE}/now` },
    repeat_stop: { path: `/repeats/${NONE}/stop` },
    repeat_switch: { path: "/repeats/off" },
    repeat_company: { path: "/repeats/company/off", adminOnly: true },
    // Passkeys (ADR-0054). This server's address is an IP, so they are off here; workspace-passkeys-http.test.ts has them on.
    "GET ^\\/devices$": { path: "/devices" },
    "GET ^\\/devices\\/first$": { path: "/devices/first" },
    "GET ^\\/sign-in-rules$": { path: "/sign-in-rules" },
    devices_add_start: { path: "/devices/add-start" },
    devices_options: { path: "/devices/options" },
    devices_add: { path: "/devices/add" },
    devices_remove: { path: `/devices/${NONE}/remove` },
    devices_codes: { path: "/devices/codes" },
    devices_confirm: { path: "/devices/confirm/options" },
    rules_set: { path: "/sign-in-rules", fields: [["rule", "passkey_only"]] },
    // Staying signed in (ADR-0085); other people's devices are tried in workspace-access-http.test.ts.
    kept_end: { path: `/account/kept/${NONE}/end` },
    keep_rule: { path: "/sign-in-rules/keep", fields: [["allow", "no"]], adminOnly: true },
  });
  const method = (k: string, path: string) => (k !== "goal_create" && (k.startsWith("GET") || path === "/changes" || path === "/people") ? "GET" : "POST");

  it("the table covers every route the server has", () => {
    const served = (server as unknown as { signed: Array<{ method: string; path: RegExp }> }).signed;
    const table = Object.entries(routes());
    for (const r of served) expect(table.some(([k, t]) => r.path.test(t.path) && method(k, t.path) === r.method), `${r.method} ${r.path.source}`).toBe(true);
    for (const [k, t] of table) expect(served.some((r) => r.method === method(k, t.path) && r.path.test(t.path.replace("BETA", "1"))), k).toBe(true);
    expect(table).toHaveLength(served.length);
  });

  it("need a sign-in", async () => {
    const before = await snapshot("acme");
    for (const [k, t] of Object.entries(routes())) {
      const nobody = new Browser();
      nobody.jar.set("wfw_session", randomBytes(32).toString("base64url"));
      for (const who of [new Browser(), nobody]) {
        const res = method(k, t.path) === "GET" ? await who.get(t.path) : await who.post(t.path, t.fields ?? []);
        // "/" without any sign-in cookie is the public home (decision 52): it holds nothing of any company.
        if (k === "GET ^\\/$" && !who.jar.has("wfw_session")) {
          expect({ k, status: res.status }).toEqual({ k, status: 200 });
          expect(res.text).toContain("Ask for access");
          expect(res.text).not.toMatch(/Your desk|acme|beta|name="_csrf"/i);
          continue;
        }
        expect({ k, status: res.status, to: res.location }).toEqual({ k, status: method(k, t.path) === "GET" ? 303 : 401, to: method(k, t.path) === "GET" ? "/login" : null });
      }
    }
    expect(await snapshot("acme")).toBe(before);
  });

  it("every action needs this session's own form token and the same origin", async () => {
    const before = await snapshot("acme");
    const other = await b.browser.csrf();
    const mine = await a.browser.csrf();
    for (const [k, t] of Object.entries(routes()).filter(([k, t]) => method(k, t.path) === "POST")) {
      for (const [why, fields, headers] of [
        ["no token", [], {}],
        ["wrong token", [["_csrf", "x".repeat(43)]], {}],
        ["another session's token", [["_csrf", other]], {}],
        ["another origin", [["_csrf", mine]], { origin: "http://evil.example" }],
        ["null origin", [["_csrf", mine]], { origin: "null" }],
      ] as Array<[string, Array<[string, string]>, Record<string, string>]>) {
        const res = await a.browser.post(t.path, [...fields, ...(t.fields ?? [])], headers);
        expect({ k, why, status: res.status }).toEqual({ k, why, status: 403 });
      }
    }
    expect(await snapshot("acme")).toBe(before);
    expect((await a.browser.get("/")).status).toBe(200); // and nobody was signed out
  });

  it("admin pages and actions refuse everyone else", async () => {
    const before = await snapshot("acme");
    const plain = await join(a, "plain", ["sales"]);
    const after = await snapshot("acme");
    expect(after).not.toBe(before);
    for (const [k, t] of Object.entries(routes()).filter(([, t]) => t.adminOnly)) {
      const res = method(k, t.path) === "GET" ? await plain.browser.get(t.path) : await plain.browser.act(t.path, t.fields);
      expect({ k, status: res.status }).toEqual({ k, status: 403 });
      expect(res.text).not.toContain("sam@acme.test");
    }
    expect(await snapshot("acme")).toBe(after);
  });

  it("another company's people and changes are not found", async () => {
    await b.browser.act(`/people/${bSid.id}/rename`, [["name", "Sid B"]]);
    const betaChange = (await db.pool.query(`SELECT max(id) AS id FROM wf.ws_changes WHERE company = 'beta' AND undoable`)).rows[0].id;
    const before = await snapshot("beta");
    for (const [k, t] of Object.entries(routes()).filter(([, t]) => t.foreign)) {
      const res = await a.browser.act(t.foreign!.replace("BETA", String(betaChange)), t.fields);
      expect({ k, status: res.status }).toEqual({ k, status: 404 });
      expect(res.text).not.toMatch(/sid|beta/i);
    }
    expect(await snapshot("beta")).toBe(before);
    for (const path of ["/people", "/changes"]) expect((await a.browser.get(path)).text).not.toContain("beta.test");
  });

  it("there is no route to the operator console's pages", async () => {
    for (const path of ["/companies", "/approvals/00000000-0000-0000-0000-000000000000", "/sales", "/diagnosis", "/clients", "/costs", "/imports", "/improvements"]) {
      expect((await a.browser.get(path)).status, path).toBe(404);
      expect((await a.browser.act(path)).status, path).toBe(404);
    }
  });
});

describe("signing in", () => {
  const body = (text: string) => text.replace(/value="[A-Za-z0-9_-]{43}"/g, "");

  it("gives one answer for an unknown company, unknown email, wrong password and a disabled person", async () => {
    const off = await join(a, "gone", []);
    await a.browser.act(`/people/${off.id}/disable`);
    const s = await start();
    const answers = [];
    for (const [c, e, p] of [["nope", "sam@acme.test", PW], ["acme", "nobody@acme.test", PW], ["acme", "sam@acme.test", "wrong password here"], ["acme", off.email, PW], ["beta", "sam@acme.test", PW]]) {
      const res = await new Browser(s.base).signIn(c!, e!, p!);
      answers.push([res.status, body(res.text), res.headers.getSetCookie().some((x) => x.startsWith("wfw_session"))]);
    }
    expect(answers[0]![0]).toBe(401);
    expect(answers[0]![2]).toBe(false);
    for (const x of answers) expect(x).toEqual(answers[0]);
  });

  it("checks the password even when there is nobody", async () => {
    const seen: string[] = [];
    const s = await start({ passwords: { hash: hashPassword, verify: (p, h) => (seen.push(h), verifyPassword(p, h)) } });
    await new Browser(s.base).signIn("nope", "nobody@nope.test");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/^scrypt\$32768\$/);
  });

  /** A site whose password checks are counted. */
  async function counted() {
    const n = { checks: 0, running: 0, most: 0 };
    const s = await start({
      passwords: {
        hash: hashPassword,
        verify: async (p, h) => {
          n.checks++;
          n.most = Math.max(n.most, ++n.running);
          try {
            await new Promise((r) => setTimeout(r, 20));
            return await verifyPassword(p, h);
          } finally {
            n.running--;
          }
        },
      },
    });
    const many = async (count: number, who: (i: number) => [string, string, string]) => {
      const browsers = await Promise.all(Array.from({ length: count }, async () => {
        const x = new Browser(s.base);
        return { x, token: (await x.openForm("/login")).token };
      }));
      const out = await Promise.all(browsers.map(({ x, token }, i) => {
        const [company, email, password] = who(i);
        return x.post("/login", { form_token: token, company, email, password });
      }));
      return out.map((r) => r.status).sort();
    };
    return { n, many, base: s.base };
  }

  it("parallel guesses at one account: five are checked, the rest refused, two at a time at most", async () => {
    const t = await counted();
    const statuses = await t.many(30, () => ["acme", "sam@acme.test", "wrong password here"]);
    expect(t.n.checks).toBe(5);
    expect(t.n.most).toBeLessThanOrEqual(2);
    expect(statuses).toEqual([...Array(5).fill(401), ...Array(25).fill(429)]);
    expect((await new Browser(t.base).signIn("acme", "sam@acme.test")).status).toBe(429); // the right password too
    expect((await new Browser(t.base).signIn("ACME", " Sam@Acme.test ")).status).toBe(429); // however it is typed
    expect((await new Browser(t.base).signIn("beta", "sid@beta.test")).status).toBe(303);
  });

  it("a stranger elsewhere cannot lock a person out, but tries from everywhere together still end", async () => {
    const t = await start({ passwords: { hash: hashPassword, verify: async (p) => p === "the right password" } });
    /** One sign-in from another address of this computer: 127.0.0.<n>. */
    const from = async (n: number, email: string, password: string) => {
      const x = new Browser(t.base);
      const token = /name="form_token" value="([^"]+)"/.exec((await x.get("/login")).text)![1]!;
      const body = new URLSearchParams({ form_token: token, company: "acme", email, password }).toString();
      return new Promise<number>((done, bad) => {
        const req = request(`${t.base}/login`, { method: "POST", localAddress: `127.0.0.${n}`, headers: { cookie: [...x.jar].map(([k, v]) => `${k}=${v}`).join("; "), "content-type": "application/x-www-form-urlencoded", "content-length": Buffer.byteLength(body) } }, (res) => { res.resume(); done(res.statusCode!); });
        req.on("error", bad);
        req.end(body);
      });
    };
    for (let i = 0; i < 5; i++) expect(await from(9, "sam@acme.test", "wrong")).toBe(401);
    expect(await from(9, "sam@acme.test", "the right password"), "the stranger's place").toBe(429);
    expect(await from(1, "sam@acme.test", "the right password"), "the person, from their own").toBe(303);
    // Their own success does not wipe the stranger's tries. 100 from everywhere, then nobody.
    expect(await from(9, "sam@acme.test", "wrong")).toBe(429);
    for (let n = 20; n < 39; n++) for (let i = 0; i < 5; i++) expect(await from(n, "sam@acme.test", "wrong")).toBe(401);
    expect(await from(50, "sam@acme.test", "the right password")).toBe(429);
    expect(await from(51, "sid@acme.test", "wrong"), "another person is not touched").toBe(401);
  });

  it("parallel guesses across many accounts from one address stop at twenty", async () => {
    const t = await counted();
    const statuses = await t.many(40, (i) => ["acme", `guess${i}@acme.test`, "wrong password here"]);
    expect(t.n.checks).toBe(20);
    expect(statuses.filter((s) => s === 429)).toHaveLength(20);
  });

  it("a successful sign-in does not wipe the address's failures", async () => {
    const t = await counted();
    await t.many(19, (i) => ["acme", `g${i}@acme.test`, "wrong password here"]);
    for (let i = 0; i < 3; i++) expect((await new Browser(t.base).signIn("acme", "sam@acme.test")).status).toBe(303);
    expect((await new Browser(t.base).signIn("acme", "g98@acme.test", "nope nope nope")).status).toBe(401);
    expect((await new Browser(t.base).signIn("acme", "g99@acme.test", "nope nope nope")).status).toBe(429);
  });

  it("needs the form's token and the same origin (login CSRF)", async () => {
    const x = new Browser();
    const { token } = await x.openForm("/login");
    const good = { company: "acme", email: "sam@acme.test", password: PW };
    expect((await x.post("/login", good)).status).toBe(403);
    expect((await x.post("/login", { ...good, form_token: "y".repeat(43) })).status).toBe(403);
    expect((await x.post("/login", { ...good, form_token: token }, { origin: "http://evil.example" })).status).toBe(403);
    expect((await new Browser().post("/login", { ...good, form_token: token })).status).toBe(403);
    expect((await x.post("/login", { ...good, form_token: token })).status).toBe(303);
  });

  it("strange input is refused, never an error page", async () => {
    const s = await start();
    const x = new Browser(s.base);
    expect((await x.signIn("acme\u0000", "sam\u0000@acme.test", "x\u0000")).status).toBe(401);
    expect((await x.signIn("a".repeat(2000), "b".repeat(2000), "c".repeat(2000))).status).toBe(401);
  });
});

/** A reset link takes "Confirm it is you" first. */
async function confirmedLink(admin: Browser, userId: string) {
  const asked = await admin.act(`/people/${userId}/link`);
  expect([asked.status, asked.text.includes("Confirm it is you")]).toEqual([403, true]);
  expect(asked.text).not.toContain("/invite/");
  return admin.act(`/people/${userId}/link`, [["fresh_action", "reset_link"], ["fresh_target", userId], ["fresh_password", PW]]);
}

describe("links", () => {
  it("are shown once, work once, and a guessed or used one says only that", async () => {
    const w = await join(a, "once", []);
    expect((await a.browser.get("/people")).text).not.toContain("/invite/");
    const used = await new Browser().get(new URL(w.link).pathname);
    const guessed = await new Browser().get(`/invite/${randomBytes(32).toString("base64url")}`);
    expect([used.status, used.text]).toEqual([410, guessed.text]);
    expect((await new Browser().get("/invite/short")).status).toBe(404);
    const x = new Browser();
    const { token } = await x.openForm("/login");
    expect((await x.post(new URL(w.link).pathname, { form_token: token, password: PW + "2", again: PW + "2" })).status).toBe(410);
    expect((await new Browser().signIn("acme", w.email)).status).toBe(303);
  });

  it("the password is 12 characters or more, typed twice", async () => {
    const res = await a.browser.act("/people/invite", [["email", "twice@acme.test"], ["name", "Twice"]]);
    const link = linkIn(res.text);
    const x = new Browser();
    expect((await x.accept(link, "elevenchars")).status).toBe(400);
    expect((await x.accept(link, PW, PW + "x")).text).toContain("not the same");
    expect((await x.accept(link, "x".repeat(1025))).status).toBe(400);
    const path = new URL(link).pathname;
    expect((await x.post(path, { password: PW, again: PW })).status).toBe(403); // no form token
    expect((await x.accept(link)).status).toBe(303);
  });

  it("point to the configured address", async () => {
    const s = await start({ publicUrl: "https://work.example.test/", allowedHosts: [] });
    const x = new Browser(s.base);
    await x.signIn("acme", "boss@acme.test");
    const res = await x.act("/people/invite", [["email", "conf@acme.test"], ["name", "Conf"]]);
    expect(linkIn(res.text)).toMatch(/^https:\/\/work\.example\.test\/invite\/[A-Za-z0-9_-]{43}$/);
  });

  it("a reset link replaces the password and signs the person out", async () => {
    const w = await join(a, "forgot", []);
    const res = await confirmedLink(a.browser, w.id);
    expect(res.text).toContain("Password reset link");
    await new Browser().accept(linkIn(res.text), "another long password");
    expect((await w.browser.get("/")).status).toBe(303);
    expect((await new Browser().signIn("acme", w.email)).status).toBe(401);
    expect((await new Browser().signIn("acme", w.email, "another long password")).status).toBe(303);
  });
});

describe("my account", () => {
  it("changes the password with the current one, ending other sessions", async () => {
    const w = await join(a, "pw", []);
    const other = new Browser();
    await other.signIn("acme", w.email);
    const change = (current: string, password: string, again = password) => w.browser.act("/account/password", [["current", current], ["password", password], ["again", again]]);
    expect((await change("not it at all", "a brand new password")).status).toBe(403);
    expect((await change(PW, "short")).status).toBe(400);
    expect((await change(PW, "a brand new password")).location).toBe("/account?changed=1");
    expect([(await w.browser.get("/")).status, (await other.get("/")).status]).toEqual([200, 303]);
    expect((await new Browser().signIn("acme", w.email, "a brand new password")).status).toBe(303);
  });

  it("limits guesses at the current password", async () => {
    const s = await start();
    await join(a, "guessme", []);
    const x = new Browser(s.base);
    await x.signIn("acme", "guessme@acme.test");
    const token = await x.csrf();
    const statuses = await Promise.all(Array.from({ length: 12 }, () => x.post("/account/password", { _csrf: token, current: "wrong wrong wrong", password: PW, again: PW }).then((r) => r.status)));
    expect(statuses.sort()).toEqual([...Array(5).fill(403), ...Array(7).fill(429)]);
  });

  it("signs out here, or everywhere", async () => {
    const w = await join(a, "out", []);
    const second = new Browser();
    await second.signIn("acme", w.email);
    const kept = w.browser.jar.get("wfw_session")!;
    await w.browser.act("/logout");
    expect(w.browser.jar.has("wfw_session")).toBe(false);
    w.browser.jar.set("wfw_session", kept); // the old cookie is dead on the server, not only removed
    expect((await w.browser.get("/")).status).toBe(303);
    expect((await second.get("/")).status).toBe(200);
    const third = new Browser();
    await third.signIn("acme", w.email);
    await second.act("/account/sign-out-everywhere");
    expect((await third.get("/")).status).toBe(303);
  });
});

describe("the history page", () => {
  it("says what changed in words and undoes it", async () => {
    const w = await join(a, "hist", ["sales"]);
    await a.browser.act(`/people/${w.id}/departments`, [["department", "legal"]]);
    const page = (await a.browser.get("/changes")).text;
    expect(page).toContain("Changed departments");
    expect(page).toContain("departments: Sales");
    expect(page).toContain("departments: Legal");
    expect(page).toContain("No undo");
    const id = /action="\/changes\/(\d+)\/undo"/.exec(page)![1]!;
    expect((await a.browser.act(`/changes/${id}/undo`)).location).toBe("/changes");
    expect([(await at(w.browser).get("/d/sales")).status, (await at(w.browser).get("/d/legal")).status]).toEqual([200, 404]);
    const again = await a.browser.act(`/changes/${id}/undo`);
    expect([again.status, again.text.includes("already undone")]).toEqual([409, true]);
  });

  it("shows an admin's look into a department they are not in", async () => {
    expect((await at(a.browser).get("/d/procurement")).status).toBe(200);
    const page = (await a.browser.get("/changes")).text;
    expect(page).toContain("Opened a department they are not in");
    expect(page).toContain("department: Procurement");
  });

  it("keeping the last admin is said plainly", async () => {
    const c = await company("lonely");
    const id = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = 'lonely'`)).rows[0].id;
    for (const [path, fields] of [[`/people/${id}/disable`, []], [`/people/${id}/admin`, [["admin", "no"]]]] as Array<[string, Array<[string, string]>]>) {
      const res = await c.browser.act(path, fields);
      expect([res.status, res.text.includes("at least one active admin")]).toEqual([409, true]);
    }
  });
});

describe("hostile text and requests", () => {
  const HOSTILE = `"><script>alert(1)</script><img src=x onerror=alert(1)>'\`=`;

  it("names are escaped everywhere they appear", async () => {
    await api.owner("ws_owner_create_company", "owner", "evil", HOSTILE);
    const token = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_invite_admin", "owner", "evil", "boss@evil.test", HOSTILE, tokenHash(token));
    const x = new Browser();
    const pages = [(await x.openForm(`/invite/${token}`)).page.text];
    await x.accept(`${base}/invite/${token}`);
    await x.signIn("evil", "boss@evil.test");
    const invited = await x.act("/people/invite", [["email", "<svg/onload=alert(1)>@evil.test"], ["name", HOSTILE]]);
    pages.push(invited.text);
    for (const path of ["/", "/account", "/people", "/changes", "/d/hr"]) pages.push((await (path.startsWith("/d/") ? at(x) : x).get(path)).text);
    for (const page of pages) {
      // The site's own drawings (hidden from screen readers) and its town picture are set aside first.
      const text = page.replace(/<svg (?:class="[^"]*" )?viewBox="[^"]*"(?: class="[^"]*")? aria-hidden="true">[\s\S]*?<\/svg>/g, "").replace(/<img src="\/static\/town\.svg" alt="[^"<>]*">/g, "");
      expect(text).not.toMatch(/<script|<img|<svg/i);
    }
    expect(pages.join("")).toContain("&lt;script&gt;");
  });

  it("every answer carries the security headers and no script", async () => {
    const x = a.browser;
    for (const res of [await new Browser().get("/login"), await x.get("/"), await x.get("/people"), await x.get("/nope"), await new Browser().get("/"), await new Browser().post("/logout"), await x.get("/static/console.css"), await x.get(`/invite/${"z".repeat(43)}`)]) {
      expect(res.headers.get("content-security-policy")).toBe("default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      expect(res.headers.get("x-frame-options")).toBe("DENY");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("referrer-policy")).toBe("same-origin");
      expect(res.headers.get("cache-control")).toMatch(/no-store|max-age=300/);
      expect(res.text).not.toContain("<script");
    }
  });

  it("cookies are HttpOnly and SameSite=Strict, Secure when configured, and not the console's", async () => {
    const cookiesOf = async (at: string, secure: boolean) => {
      const x = new Browser(at);
      const first = await x.openForm("/login");
      const res = await x.post("/login", { form_token: first.token, company: "acme", email: "sam@acme.test", password: PW }, secure ? { origin: at.replace("http:", "https:") } : { origin: at });
      return [...first.page.headers.getSetCookie(), ...res.headers.getSetCookie()].filter((c) => !/Max-Age=0/.test(c));
    };
    for (const c of await cookiesOf(base, false)) {
      expect(c).toMatch(/^wfw_(form|session)=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Strict; Path=\//);
      expect(c).not.toContain("Secure");
    }
    const s = await start({ secureCookies: true });
    const secure = await cookiesOf(s.base, true);
    expect(secure).toHaveLength(2);
    for (const c of secure) expect(c).toContain("; Secure");
  });

  it("another host name is refused before anything else", async () => {
    const port = Number(new URL(base).port);
    const status = (host: string) =>
      new Promise<number>((r) => request({ host: "127.0.0.1", port, path: "/login", headers: { host } }, (res) => (res.resume(), r(res.statusCode!))).end());
    expect([await status("evil.example"), await status(`evil.example:${port}`), await status("127.0.0.1"), await status(`localhost:${port}`)]).toEqual([421, 421, 421, 200]);
  });

  it("binds only to loopback unless told otherwise", () => {
    const s = new WorkspaceServer({ pool, passwords });
    expect(() => s.listen(0, "0.0.0.0")).toThrow(/loopback/);
  });

  it("limits bodies and refuses other content types", async () => {
    expect((await a.browser.post("/people/invite", { _csrf: "x", name: "n".repeat(70_000) })).status).toBe(413);
    expect((await a.browser.post("/logout", {}, { "content-type": "text/plain" })).status).toBe(400);
    expect((await new Browser().post("/login", { company: "x".repeat(9000) })).status).toBe(413);
  });

  it("an unexpected fault shows a reference and nothing else", async () => {
    const s = await start({ passwords: { hash: hashPassword, verify: async () => { throw new Error("internal detail: /etc/secret"); } } });
    const quiet = console.error;
    const logged: string[] = [];
    console.error = (m: string) => void logged.push(m);
    try {
      const res = await new Browser(s.base).signIn("acme", "sam@acme.test");
      expect(res.status).toBe(500);
      expect(res.text).not.toContain("internal detail");
      expect(res.text).toMatch(/reference [0-9a-f]{8}/);
      expect(logged.join()).toContain("internal detail");
    } finally {
      console.error = quiet;
    }
  });

  it("no raw token or password reaches the database", async () => {
    const x = new Browser();
    await x.signIn("acme", "boss@acme.test");
    const all = [];
    for (const t of ["ws_companies", "ws_users", "ws_invites", "ws_sessions", "ws_changes", "audit_log"]) all.push(JSON.stringify((await db.pool.query(`SELECT * FROM wf.${t}`)).rows));
    const text = all.join("");
    for (const secret of [PW, x.jar.get("wfw_session")!, a.inviteToken, new URL(sam.link).pathname.split("/")[2]!]) expect(text).not.toContain(secret);
    expect(text).toContain(tokenHash(x.jar.get("wfw_session")!));
  });
});

describe("notices on the site", () => {
  const NEW = "another long password";
  const shown = (text: string) => [...text.matchAll(/action="\/notices\/(\d+)\/dismiss"/g)].map((m) => m[1]!);
  const resetFor = async (admin: { browser: Browser }, userId: string) => linkIn((await confirmedLink(admin.browser, userId)).text);
  async function signedIn(company: string, email: string, password: string) {
    const x = new Browser();
    expect((await x.signIn(company, email, password)).location).toBe("/");
    return x;
  }

  it("after a reset the person sees it on every page, through sign-out, until they dismiss it; the admin reads that they did", async () => {
    const c = await company("notes");
    const w = await join(c, "nina", ["sales"]);
    await new Browser().accept(await resetFor(c, w.id), NEW);
    expect(shown((await c.browser.get("/")).text)).toEqual([]);
    const x = await signedIn("notes", w.email, NEW);
    for (const path of ["/", "/account", "/d/sales"]) {
      const text = (await (path.startsWith("/d/") ? at(x) : x).get(path)).text;
      expect(text, path).toContain("A company admin (boss@notes.test, Boss) made a password reset link for your account on");
      expect(text, path).toContain("The link was used on");
    }
    await x.act("/logout");
    const y = await signedIn("notes", w.email, NEW);
    const [id] = shown((await y.get("/")).text);
    expect((await c.browser.act(`/notices/${id}/dismiss`)).status).toBe(404);
    expect((await y.post(`/notices/${id}/dismiss`, {})).status).toBe(403);
    expect(shown((await y.get("/")).text)).toEqual([id]);
    expect((await y.act(`/notices/${id}/dismiss`)).location).toBe("/");
    expect(shown((await y.get("/")).text)).toEqual([]);
    const changes = (await c.browser.get("/changes")).text;
    expect(changes).toContain("Dismissed a password reset notice");
  });

  it("the operator's link: the admins read who, when and why, escaped; dismissing does not survive the next reset", async () => {
    const c = await company("locked");
    const second = await join(c, "second", [], "<b>Second</b>", true);
    const boss = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE email = 'boss@locked.test'`)).rows[0].id;
    const token = randomBytes(32).toString("base64url");
    const why = `Forgot it <img src=x onerror=alert(1)> "quoted"`;
    await api.owner("ws_owner_reset_link", "owner", "locked", boss, why, tokenHash(token));
    for (const path of ["/", "/people", "/changes"]) {
      const text = (await second.browser.get(path)).text;
      expect(text, path).toContain("AK, who runs this app, made a password reset link for the admin boss@locked.test, Boss on");
      expect(text, path).not.toMatch(/<img|<b>/);
      expect(text, path).toContain("Forgot it &lt;img");
    }
    const changes = (await second.browser.get("/changes")).text;
    expect(changes).toContain("AK, who runs this app, made a password reset link for Boss (boss@locked.test). Reason: Forgot it &lt;img");

    // Whoever holds the link gets in and dismisses both notices; the admin comes back with a second link.
    await new Browser().accept(`${base}/invite/${token}`, NEW);
    const taker = await signedIn("locked", "boss@locked.test", NEW);
    for (const id of shown((await taker.get("/")).text)) expect((await taker.act(`/notices/${id}/dismiss`)).status).toBe(303);
    expect(shown((await taker.get("/")).text)).toEqual([]);
    const again = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_reset_link", "owner", "locked", boss, "locked out again", tokenHash(again));
    await new Browser().accept(`${base}/invite/${again}`, PW);
    expect(shown((await (await signedIn("locked", "boss@locked.test", PW)).get("/")).text)).toHaveLength(4);
  });
});
