import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { newToken, tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig, tcpTarget } from "../../../test/db/helpers.ts";
import { dropLogin, provisionLogin, type BaseRole } from "../../../src/db/logins.ts";
import pg from "pg";

/** The AI key and agent pages over HTTP, and the one command that starts everything (ADR-0057). */
const PW = "a long test password";
let w: RunnerWorld;
let server: WorkspaceServer;
let base: string;
let dir: string;
let memberPool: pg.Pool;
const logins: string[] = [];
beforeAll(async () => {
  w = await runnerWorld();
  memberPool = new pg.Pool({ ...adminConfig(), database: w.db.name, max: 4, options: "-c role=wf_member" });
  memberPool.on("error", () => {});
  server = new WorkspaceServer({ pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  dir = await mkdtemp(join(tmpdir(), "wf-up-test-"));
});
afterAll(async () => {
  await server?.close();
  await memberPool?.end();
  await w?.close();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  for (const name of logins) await dropLogin(admin, name);
  await admin.end();
  await rm(dir, { recursive: true, force: true });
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


async function signedIn(company: string, email: string, invite: string) {
  const b = new Browser();
  await b.accept(`${base}/invite/${invite}`);
  await b.signIn(company, email);
  return b;
}
async function world(company: string) {
  await w.api.owner("ws_owner_create_company", "owner", company, "Made-up Company");
  const token = newToken();
  await w.api.owner("ws_owner_invite_admin", "owner", company, `boss@${company}.test`, "Boss", tokenHash(token));
  const boss = await signedIn(company, `boss@${company}.test`, token);
  const invite = newToken();
  const page = await boss.act("/people/invite", [["email", `sam@${company}.test`], ["name", "Sam"], ["department", "finance"], ["department", "front_desk"]]);
  const sam = await signedIn(company, `sam@${company}.test`, /\/invite\/([A-Za-z0-9_-]{43})/.exec(page.text)![1] ?? invite);
  return { boss, sam };
}

describe("the pages", () => {
  const KEY = "made-up-SECRET-web-key-0123456789";

  it("an admin adds, sees four characters of, and removes the key; it is never sent back", async () => {
    const { boss, sam } = await world("web-co");
    const seen: string[] = [];
    const see = <T extends { text: string; location: string | null }>(r: T) => (seen.push(r.text, r.location ?? ""), r);
    expect((await sam.get("/ai-key")).status).toBe(403);
    expect((await sam.act("/ai-key/set", [["ai_key", KEY]])).status).toBe(403);
    expect(see(await boss.get("/ai-key")).text).toContain("No key yet");
    // A key sent without a fresh check is not stored and not put into the page that asks for one.
    const early = see(await boss.act("/ai-key/set", [["ai_key", KEY]]));
    expect([early.status, early.text.includes("Confirm it is you")]).toEqual([403, true]);
    const ask = see(await boss.act("/ai-key/open"));
    expect(ask.text).toContain("add, replace or remove");
    expect((await boss.post("/ai-key/set", { ai_key: KEY, _csrf: "wrong" })).status).toBe(403);
    const form = see(await boss.act("/ai-key/open", [["fresh_action", "ai_key"], ["fresh_target", ""], ["fresh_password", PW]]));
    expect(form.text).toContain('name="ai_key"');
    expect(see(await boss.act("/ai-key/set", [["ai_key", "short"]])).status).toBe(400);
    expect(see(await boss.act("/ai-key/set", [["ai_key", KEY]])).status).toBe(303);
    expect(see(await boss.get("/ai-key")).text).toContain(`ending in <code>${KEY.slice(-4)}</code>`);
    expect(see(await boss.get("/changes")).text).toContain("Added the AI key");
    see(await boss.get("/"));
    expect(seen.join("\n")).not.toContain(KEY.slice(0, -4));
    expect((await boss.act("/ai-key/remove")).status).toBe(403);
    expect((await boss.act("/ai-key/remove", [["fresh_action", "ai_key"], ["fresh_target", ""], ["fresh_password", PW]])).status).toBe(303);
    expect((await boss.get("/ai-key")).text).toContain("No key yet");
  });

  it("says what waits and why, asks the same agent in every department, and marks a test result wherever it goes", async () => {
    const { boss, sam } = await world("web-two");
    await boss.act("/d/hr/ask", [["question", "a job post"]]);
    expect((await boss.get("/d/hr/ask")).text).toContain("Ask your HR agent anything");
    expect((await boss.get("/d/hr/ask")).text).toContain("Your admin must add an AI key");
    await sam.act("/d/front_desk/ask", [["question", "How much is chai?"]]);
    expect((await sam.get("/d/front_desk/ask")).text).toContain("Your admin must add an AI key");
    // The setup pages of the older fixed jobs are gone.
    expect((await boss.get("/d/front_desk/agent")).status).toBe(404);
    await boss.act("/ai-key/open", [["fresh_action", "ai_key"], ["fresh_target", ""], ["fresh_password", PW]]);
    await boss.act("/ai-key/set", [["ai_key", KEY]]);
    await w.runner().runOnce();
    await w.carry();
    const list = (await sam.get("/outcome")).text;
    expect(list).toContain("Test result made without real AI");
    const at = /\/outcome\/results\/[0-9a-f-]{36}/.exec(list)![0];
    const page = (await sam.get(at)).text;
    expect(page).toMatch(/<h2 class="warn">Test result made without real AI<\/h2>/);
    expect(page).not.toContain("TEST RESULT MADE WITHOUT REAL AI"); // once is enough on the page; copies and files keep it
    expect(page).toContain("It never sends anything");
    const copy = (await sam.get(`${at}/copy`)).text;
    expect(copy).toContain("TEST RESULT MADE WITHOUT REAL AI");
    expect((await sam.get(`${at}/docx`)).status).toBe(200);
  });

  it("the site and the runner refuse to start with real AI on while the cap only warns", async () => {
    const tcp = await tcpTarget();
    const start = async (script: string, roles: BaseRole[], more: Record<string, string> = {}) => {
      const name = `login_up_${randomBytes(3).toString("hex")}`;
      const password = randomBytes(24).toString("base64url");
      await provisionLogin(w.db.pool, { name, memberOf: roles, password });
      logins.push(name);
      const env = { PATH: process.env.PATH!, HOME: dir, PGHOST: tcp.host, PGPORT: String(tcp.port), PGDATABASE: w.db.name, PGUSER: name, PGPASSWORD: password, WF_AGENTS_REAL_AI: "1", WF_WORKSPACE_PORT: "0", WF_WORKSPACE_MASTER_KEY: w.masterKeyFile, ...more };
      const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, "../..", script), "--once"], { env });
      let out = "";
      child.stderr.on("data", (d) => (out += d));
      return { code: await new Promise((r) => child.on("exit", r)), out };
    };
    for (const [script, roles] of [["workspace.ts", ["wf_member"]], ["workspace-agents.ts", ["wf_runner", "wf_worker", "wf_orchestrator"]]] as const) {
      const r = await start(script, [...roles]);
      expect([r.code, r.out.includes("spending cap only warns")], r.out).toEqual([2, true]);
    }
    // Real AI on real files belongs in a walled-off place (ADR-0027): said while the gate observes, refused once it is enforced.
    const agents = (more?: Record<string, string>) => start("workspace-agents.ts", ["wf_runner", "wf_worker", "wf_orchestrator"], more);
    const gate = (name: string, mode: string) => w.db.pool.query(`SELECT wf.set_gate_mode($1, $2, 'test')`, [name, mode]);
    await gate("spend_caps", "enforce");
    const warned = await agents();
    expect([warned.code, /warning: .*needs an attested sandbox/.test(warned.out)], warned.out).toEqual([0, true]);
    await gate("sandbox_required", "enforce");
    const refused = await agents();
    expect([refused.code, /will not start: .*needs an attested sandbox/.test(refused.out)], refused.out).toEqual([2, true]);
    const walled = await agents({ WF_SANDBOX: "vm" });
    expect([walled.code, walled.out.includes("sandbox")], walled.out).toEqual([0, false]);
    await gate("sandbox_required", "observe");
    await gate("spend_caps", "observe");
  });

  it("one command starts the site, the agents, Dash and the Sorter, each on its own login", async () => {
    const tcp = await tcpTarget();
    await mkdir(join(dir, ".workforce"), { mode: 0o700, recursive: true });
    const parts: Array<[string, string, BaseRole[]]> = [["wf_workspace", "workspace.pgpass", ["wf_member"]], ["wf_workspace_runner", "workspace-runner.pgpass", ["wf_runner", "wf_worker", "wf_orchestrator"]],
      ["wf_workspace_carrier", "workspace-carrier.pgpass", ["wf_carrier"]], ["wf_workspace_agent", "workspace-agent.pgpass", ["wf_agent"]]];
    // These names are the real ones: only made where nothing has them already, and removed after.
    for (const [name, file, roles] of parts) {
      expect((await w.db.pool.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [name])).rowCount, `${name} already exists on this server`).toBe(0);
      const password = randomBytes(24).toString("base64url");
      await provisionLogin(w.db.pool, { name, memberOf: roles, password });
      logins.push(name);
      await writeFile(join(dir, ".workforce", file), `*:*:*:${name}:${password}\n`, { mode: 0o600 });
    }
    createKeyFile(join(dir, ".workforce", "workspace-master.key"));
    const env = { PATH: process.env.PATH!, HOME: dir, PGHOST: tcp.host, PGPORT: String(tcp.port), PGDATABASE: w.db.name, WF_WORKSPACE_PORT: "0", WF_WORKSPACE_HOST: "127.0.0.1" };
    const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, "../../workspace-up.ts")], { env });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const exit = new Promise((r) => child.on("exit", r));
    try {
      for (let i = 0; i < 200 && !(out.includes("workspace on http") && out.includes("real AI is off")); i++) await new Promise((r) => setTimeout(r, 100));
      await new Promise((r) => setTimeout(r, 500));
      expect(out).toContain("real AI is off");
      expect(out).toContain("workspace on http");
      expect(out).not.toMatch(/will not start|could not/);
    } finally {
      child.kill("SIGTERM");
      await exit;
    }
  }, 60_000);
});
