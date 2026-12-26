import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { consoleLoginProblems } from "../../../domains/shopify-bi/src/console/db.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { domainPages } from "../../pages.ts";

/** The Help Agent over real HTTP: the company site and the owner's message box in the real console (ADR-0053). */
const PW = "a long test password";
const suffix = randomBytes(3).toString("hex");
const logins = { member: `wshl_m_${suffix}`, console: `wshl_c_${suffix}` };
const pools: pg.Pool[] = [];
let db: TestDb, dir: string, site: WorkspaceServer, runner: TestRunner, console_: ConsoleServer, base: string, consoleBase: string;
let api: ReturnType<typeof calls>;
let helpKeyFile: string;

class Browser {
  readonly jar = new Map<string, string>();
  async send(path: string, fields?: Record<string, string> | URLSearchParams, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      redirect: "manual", method: fields ? "POST" : "GET", body: fields ? new URLSearchParams(fields) : null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  /** A form with a file, as a browser sends it. */
  async upload(path: string, fields: Record<string, string>, file?: { name: string; data: Buffer }) {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.append(k, v);
    if (file) f.append("file", new Blob([new Uint8Array(file.data)]), file.name);
    const res = await fetch(base + path, { redirect: "manual", method: "POST", body: f, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.send("/account")).text)![1]!;
  }
  async act(path: string, fields: Record<string, string> = {}) {
    return this.send(path, { _csrf: await this.csrf(), ...fields });
  }
}
const unescape = (s: string) => s.replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** The hidden fields of the preview page: what pressing "Send" would post. */
const hidden = (page: string) => Object.fromEntries([...page.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map((m) => [m[1]!, unescape(m[2]!)]));

async function join_(company: string, email: string, token: string): Promise<Browser> {
  const b = new Browser();
  const form = async (path: string) => /name="form_token" value="([^"]+)"/.exec((await b.send(path)).text)![1]!;
  expect((await b.send(`/invite/${token}`, { form_token: await form(`/invite/${token}`), password: PW, again: PW })).status).toBe(303);
  expect((await b.send("/login", { form_token: await form("/login"), company, email, password: PW })).location).toBe("/");
  return b;
}
let boss: Browser, sam: Browser, betaBoss: Browser;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const tcp = await tcpTarget();
  const poolFor = async (name: string, memberOf: "wf_member" | typeof CONSOLE_ROLES) => {
    const password = randomBytes(24).toString("base64url");
    await provisionLogin(db.pool, { name, memberOf, password });
    const p = new pg.Pool({ ...tcp, database: db.name, user: name, password, max: 5 });
    p.on("error", () => {});
    pools.push(p);
    return p;
  };
  const consolePool = await poolFor(logins.console, CONSOLE_ROLES);
  dir = await mkdtemp(join(tmpdir(), "wf-help-http-"));
  helpKeyFile = join(dir, "help.key");
  createKeyFile(helpKeyFile);
  const memberPool = await poolFor(logins.member, "wf_member");
  const masterKeyFile = resolve(mkdtempSync(resolve(tmpdir(), "wf-key-")), "master.key");
  createKeyFile(masterKeyFile); // a department's page is its files
  site = new WorkspaceServer({ pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, helpKeyFile, masterKeyFile });
  base = `http://127.0.0.1:${await site.listen(0)}`;
  const clients = new ClientRegistry();
  const host = await buildHost(consolePool, clients);
  runner = new TestRunner({ pool: consolePool, host, clients });
  console_ = new ConsoleServer({ pool: consolePool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(consolePool, { helpKeyFile }) });
  consoleBase = `http://127.0.0.1:${await console_.listen(0)}`;
  expect(await consoleLoginProblems(consolePool)).toEqual([]);

  for (const id of ["acme", "beta"]) {
    const token = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_create_company", "owner", id, id === "acme" ? "Acme <b>Ltd</b>" : "Beta");
    await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
    const b = await join_(id, `boss@${id}.test`, token);
    if (id === "acme") boss = b;
    else betaBoss = b;
  }
  const invite = await boss.send("/people/invite", new URLSearchParams([["_csrf", await boss.csrf()], ["email", "sam@acme.test"], ["name", "Samsecretname"], ["department", "sales"]]));
  sam = await join_("acme", "sam@acme.test", /\/invite\/([A-Za-z0-9_-]{43})/.exec(invite.text)![1]!);
});
afterAll(async () => {
  await runner?.stop();
  await console_?.close();
  await site?.close();
  for (const p of pools) await p.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  for (const l of Object.values(logins)) await dropLogin(admin, l);
  await admin.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("made-up picture bytes PLAINTEXTMARK")]);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const operator = async () => {
  const o = new ConsoleClient(consoleBase);
  await o.login("owner", PW);
  return o;
};
/** Write, look at the preview, press send. */
async function write(who: Browser, text: string, severity: string, extra: Record<string, string> = {}, file?: { name: string; data: Buffer }) {
  const preview = await who.act("/help/preview", { text, severity });
  expect(preview.status).toBe(200);
  const sent = await who.upload("/help/send", { ...hidden(preview.text), ...extra }, file);
  return { preview, sent };
}
const idOf = (location: string | null) => /\/help\/t\/([0-9a-f-]{36})/.exec(location!)![1]!;

describe("the company's side", () => {
  it("has Get help on every page, says who it goes to, and shows the text before anything is sent", async () => {
    for (const path of ["/", "/account", "/feedback", "/d/sales", "/guide"]) expect((await sam.send(path)).text, path).toContain('href="/help');
    const page = await sam.send("/help?from=%2Ffiles%2F0b9c1d2e-1111-2222-3333-444455556666%3Fq%3Dsalary");
    expect(page.text).toContain("This goes to AK, who runs this app.");
    expect(hidden(page.text).page).toBe("/files/:id");
    expect(hidden(page.text).at).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d IST$/);
    const preview = await sam.act("/help/preview", { text: "upload fails for ravi@example.com on 9876543210, password: Hunter2!", severity: "blocked", page: "/d/sales" });
    expect(preview.text).toContain("This goes to AK.");
    expect(preview.text).not.toMatch(/ravi@|9876543210|Hunter2/);
    expect(await rows("SELECT 1 FROM wf.ws_help_threads")).toEqual([]);
    // Text that was not the one shown is shown again, not sent.
    const sneaky = await sam.upload("/help/send", { ...hidden(preview.text), text: "mail ravi@example.com" });
    expect([sneaky.status, sneaky.location]).toEqual([200, null]);
    expect(await rows("SELECT 1 FROM wf.ws_help_threads")).toEqual([]);
  });

  it("sends a file only when chosen and ticked, encrypted, and only the owner opens it", async () => {
    const no = await write(sam, "picture attached for the upload trouble", "blocked", {}, { name: "screen.png", data: PNG });
    expect(no.sent.status).toBe(400);
    expect(await rows("SELECT 1 FROM wf.ws_help_threads")).toEqual([]);
    const fake = await write(sam, "picture attached", "blocked", { send_file: "yes" }, { name: "screen.png", data: Buffer.from("not a picture") });
    expect(fake.sent.status).toBe(400);
    expect(await rows("SELECT 1 FROM wf.ws_help_threads")).toEqual([]);

    const ok = await write(sam, "picture attached for the upload trouble", "blocked", { send_file: "yes", attach_facts: "yes" }, { name: "Ravi salary.png", data: PNG });
    expect(ok.sent.status).toBe(303);
    const id = idOf(ok.sent.location);
    const stored = (await rows("SELECT content FROM wf.ws_help_files"))[0].content as Buffer;
    expect(stored.includes("PLAINTEXTMARK")).toBe(false);
    const mine = await sam.send(`/help/t/${id}`);
    expect(mine.text).toContain("A file (png");
    expect(mine.text).not.toContain("salary");
    for (const who of [sam, boss, betaBoss]) expect((await who.send(`/help/t/${id}/attachment`)).status).toBe(404);

    const o = await operator();
    const thread = await o.get(`/help/t/${id}`);
    expect(thread.text).toContain("Download the attachment (png");
    // Opening needs the form token, and is written into the company's Changes.
    expect((await o.post(`/help/t/${id}/attachment`, {}, { csrf: "wrong" })).status).toBe(403);
    const got = await fetch(`${consoleBase}/help/t/${id}/attachment`, { method: "POST", body: new URLSearchParams({ _csrf: o.csrf }), headers: { cookie: o.cookieString() } });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-disposition")).toMatch(/^attachment; filename="help-[0-9a-f]{8}\.png"$/);
    expect(got.headers.get("content-security-policy")).toContain("sandbox");
    expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
    const changes = await boss.send("/changes");
    expect(changes.text).toContain("Sent a file with a help message");
    expect(changes.text).toContain("opened a file sent with a help message");
    expect((await betaBoss.send("/changes")).text).not.toContain("help message");
  });

  it("keeps it from colleagues and other companies on every address", async () => {
    const id = idOf((await write(sam, "private made-up trouble", "blocked")).sent.location);
    expect((await boss.send(`/help/t/${id}`)).text).toContain("private made-up trouble");
    expect((await boss.send("/help")).text).toContain("private made-up trouble");
    const outsider = betaBoss;
    expect((await outsider.send(`/help/t/${id}`)).status).toBe(404);
    expect((await outsider.send("/help")).text).not.toContain("private made-up");
    for (const action of ["forward", "close", "reopen"]) expect((await outsider.act(`/help/t/${id}/${action}`)).status, action).toBe(404);
    expect((await outsider.act(`/help/t/${id}/send`, { text: "hello" })).status).toBe(404);
    expect((await boss.act(`/help/t/${id}/close`)).status).toBe(409);
    // Forged and foreign requests, and no sign-in.
    expect((await sam.send(`/help/t/${id}/close`, { _csrf: "wrong" })).status).toBe(403);
    expect((await sam.send(`/help/t/${id}/close`, { _csrf: await sam.csrf() }, { origin: "http://evil.example" })).status).toBe(403);
    expect((await sam.upload("/help/send", { _csrf: "wrong", text: "x", severity: "blocked" })).status).toBe(403);
    expect((await new Browser().send(`/help/t/${id}`)).location).toBe("/login");
    expect((await new Browser().send("/help")).location).toBe("/login");
  });

  it("answers from the Guide when sure, and the owner hears only if it did not help", async () => {
    const o = await operator();
    const { sent } = await write(sam, "How do I change my password?", "question");
    const id = idOf(sent.location);
    const page = await sam.send(`/help/t/${id}`);
    expect(page.text).toContain("Change it under My account");
    expect(page.text).toContain("This did not help, tell AK");
    expect(page.text).toContain("has not been sent your message");
    expect((await o.get("/help")).text).not.toContain("change my password");
    expect((await o.get(`/help/t/${id}`)).status).toBe(404);
    expect((await o.get("/owner/dashboard.json")).text).not.toContain(id);
    expect((await sam.act(`/help/t/${id}/forward`)).status).toBe(303);
    expect((await o.get("/help")).text).toContain(id);
  });
});

describe("what a company calls the owner", () => {
  it("is AK on every company page, never the old words; the console still says Owner to the owner", async () => {
    const o = await operator();
    const id = idOf((await write(boss, "made-up: the list will not load", "blocked")).sent.location);
    await o.get(`/help/t/${id}`);
    expect((await o.post(`/help/t/${id}/reply`, { text: "made-up reply" })).status).toBeLessThan(400);
    expect((await o.post("/help/outage", { text: "made-up outage" })).status).toBeLessThan(400);
    const user = (await rows("SELECT id FROM wf.ws_users WHERE company = 'acme' AND email = 'boss@acme.test'"))[0].id as string;
    await api.owner("ws_owner_reset_link", "owner", "acme", user, "made-up reason", tokenHash(randomBytes(32).toString("base64url")));
    await db.pool.query("SELECT wf.stop_set('acme', 'made-up stop', 'owner')");
    try {
      let all = "";
      for (const path of ["/", "/account", "/help", `/help/t/${id}`, "/feedback", "/changes", "/stop", "/maker", "/maker/new", "/people", "/guide"]) {
        const text = (await boss.send(path)).text;
        expect(text, path).not.toMatch(/\bthe maker\b|app(&#39;|'|’)s owner|\boperator\b|the owner\b/i);
        all += text;
      }
      const preview = (await boss.act("/help/preview", { text: "made-up words", severity: "question" })).text;
      expect(preview).not.toMatch(/\bthe maker\b|app(&#39;|'|’)s owner|\boperator\b|the owner\b/i);
      for (const said of ["AK stopped them", "From AK: made-up outage", "AK, who runs this app, made a password reset link", "This goes to AK, who runs this app.", "shared with AK, who runs this app."]) expect(all, said).toContain(said);
    } finally {
      await db.pool.query("SELECT wf.stop_lift('acme', 'owner', '', 'owner')");
      await o.post("/help/outage", { text: "" });
    }
  });
});

describe("the owner's \"Needs me\" page", () => {
  it("lists urgent help and new feedback with counts and links, and the menu is short", async () => {
    const o = await operator();
    await db.pool.query(`UPDATE wf.ws_help_threads SET state = 'closed', closed_at = clock_timestamp(), closed_by = 'person' WHERE state = 'open'`);
    await db.pool.query(`UPDATE wf.ws_help_alerts SET closed_at = clock_timestamp(), closed_by = 'owner' WHERE closed_at IS NULL`);
    expect((await o.get("/")).text).not.toContain("Urgent help messages");
    await write(sam, "made-up: nothing works at all", "blocked");
    await sam.act("/feedback/send", { rating: "2", topic: "files", text: "made-up complaint" });
    const page = (await o.get("/")).text;
    expect(page).toMatch(/<a href="\/help">Urgent help messages: 1<\/a>/);
    expect(page).toMatch(/<a href="\/owner">New feedback: 1<\/a>/);
    const menu = /<nav>(.*?)<details><summary>More<\/summary>(.*?)<\/details>/s.exec(page)!;
    const top = [...menu[1]!.matchAll(/<a [^>]*>[\s\S]*?<span class="label">([^<]*)<\/span>/g)].map((m) => m[1]);
    expect(top).toEqual(["Home", "Companies", "Help messages", "Feedback", "Costs", "Stop agents"]);
    expect(menu[2]).toContain('<a href="/runs">Runs</a>');
  });
});

describe("the owner's side and back", () => {
  it("offers a draft without sending, replies, closes and reopens", async () => {
    const id = idOf((await write(sam, "the list is stuck <script>alert(1)</script>", "blocked")).sent.location);
    const o = await operator();
    const before = (await rows("SELECT count(*)::int AS n FROM wf.ws_help_messages"))[0].n;
    const draft = await o.get(`/help/t/${id}?draft=looking`);
    expect(draft.text).toContain("I am looking into it.");
    expect(draft.text).not.toContain("<script>alert");
    expect((await rows("SELECT count(*)::int AS n FROM wf.ws_help_messages"))[0].n).toBe(before);
    expect((await o.post(`/help/t/${id}/reply`, { _csrf: o.csrf, text: "Please try <again> now" })).status).toBe(303);
    expect((await sam.send("/")).text).toContain("Get help (1 new)");
    const seen = await sam.send(`/help/t/${id}`);
    expect(seen.text).toContain("Please try &lt;again&gt; now");
    expect(seen.text).not.toContain("<script>alert");
    expect((await sam.send("/")).text).not.toContain("new)");
    const preview = await sam.act(`/help/t/${id}/preview`, { text: "still broken for ravi@example.com" });
    expect(preview.text).toContain("Nothing has been sent yet");
    expect((await sam.act(`/help/t/${id}/send`, hidden(preview.text))).status).toBe(303);
    const page = await o.get(`/help/t/${id}`);
    expect(page.text).toContain("still broken");
    expect(page.text).not.toContain("ravi@");
    expect((await o.post(`/help/t/${id}/close`, { _csrf: o.csrf })).status).toBe(303);
    expect((await sam.send(`/help/t/${id}`)).text).toContain("Reopen");
    expect((await sam.act(`/help/t/${id}/reopen`)).status).toBe(303);
  });

  it("shows the outage note on every company page, and gives the dashboard its data", async () => {
    const o = await operator();
    const box = await o.get("/help");
    expect(box.text).toContain("URGENT");
    expect((await o.post("/help/outage", { _csrf: o.csrf, text: "Uploads are <down>." })).status).toBe(303);
    for (const who of [sam, betaBoss]) expect((await who.send("/")).text).toContain("Uploads are &lt;down&gt;.");
    const data = JSON.parse((await o.get("/owner/dashboard.json")).text);
    expect(data.help.counts.urgent).toBeGreaterThan(0);
    expect(data.help.events.map((e: any) => e.type)).toEqual(expect.arrayContaining(["helpMessage", "helpAnswered"]));
    expect(data.help.outage.text).toBe("Uploads are <down>.");
    expect(JSON.stringify(data.help)).not.toMatch(/sam@acme|Samsecretname/i);
    expect((await o.post("/help/outage", { _csrf: o.csrf, text: "" })).status).toBe(303);
    expect((await sam.send("/")).text).not.toContain("Uploads are");
    // The box and the data need the operator's sign-in.
    for (const path of ["/help", "/owner/dashboard.json"]) expect((await new ConsoleClient(consoleBase).get(path)).status, path).not.toBe(200);
  });

  it("turns site failures into one alert with the reference, not the content", async () => {
    await db.pool.query("REVOKE EXECUTE ON FUNCTION wf.ws_feedback_mine(text) FROM wf_member");
    try {
      let last = "";
      for (let i = 0; i < 3; i++) {
        const r = await sam.send("/feedback");
        expect(r.status).toBe(500);
        last = /reference ([0-9a-f]{8})/.exec(r.text)![1]!;
        expect(r.text).toContain(`/help?ref=${last}`);
      }
      expect(hidden((await sam.send(`/help?ref=${last}`)).text).ref).toBe(last);
    } finally {
      await db.pool.query("GRANT EXECUTE ON FUNCTION wf.ws_feedback_mine(text) TO wf_member");
    }
    await expect.poll(async () => (await rows("SELECT kind, company FROM wf.ws_help_alerts"))).toEqual([{ kind: "site_errors", company: "acme" }]);
    expect((await (await operator()).get("/help")).text).toContain("Errors on the company site");
  });
});
