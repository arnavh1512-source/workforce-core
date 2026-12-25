import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { fetchOnce } from "../../../src/workspace/messenger.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, baseConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** Asking another department for a file over real HTTP, on a wf_member login (ADR-0074). Made-up names only. */
const PW = "a long test password";
const loginName = `wsmsgr_${randomBytes(3).toString("hex")}`;
const dir = mkdtempSync(join(tmpdir(), "wf-msgr-http-"));
let db: TestDb, api: ReturnType<typeof calls>, pool: pg.Pool, dash: pg.Pool, server: WorkspaceServer, base: string;

class Browser {
  readonly jar = new Map<string, string>();
  private async send(method: string, path: string, body: BodyInit | null, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, { method, redirect: "manual", body, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers } });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  get(path: string) {
    return this.send("GET", path, null);
  }
  post(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
    return this.send("POST", path, new URLSearchParams(fields), headers);
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
  }
  async act(path: string, fields: Record<string, string> = {}) {
    return this.post(path, { _csrf: await this.csrf(), ...fields });
  }
  async upload(dept: string, name: string, data = "made-up words") {
    const form = new FormData();
    form.set("_csrf", await this.csrf());
    form.set("file", new Blob([data]), name);
    const res = await this.send("POST", `/d/${dept}/files`, form);
    expect(res.status).toBeLessThan(400);
    return (await db.pool.query(`SELECT id FROM wf.ws_files WHERE name = $1 ORDER BY added_at DESC LIMIT 1`, [name])).rows[0].id as string;
  }
  async accept(token: string) {
    const form = /name="form_token" value="([^"]+)"/.exec((await this.get(`/invite/${token}`)).text)![1]!;
    expect((await this.post(`/invite/${token}`, { form_token: form, password: PW, again: PW })).status).toBe(303);
  }
  async signIn(company: string, email: string) {
    const form = /name="form_token" value="([^"]+)"/.exec((await this.get("/login")).text)![1]!;
    expect((await this.post("/login", { form_token: form, company, email, password: PW })).location).toBe("/");
  }
}

async function enter(company: string, email: string, token: string) {
  const browser = new Browser();
  await browser.accept(token);
  await browser.signIn(company, email);
  return browser;
}
async function company(id: string) {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  return enter(id, `boss@${id}.test`, token);
}
async function member(admin: Browser, co: string, name: string, department: string) {
  const res = await admin.act("/people/invite", { email: `${name}@${co}.test`, name, department });
  return enter(co, `${name}@${co}.test`, /\/invite\/([A-Za-z0-9_-]{43})/.exec(res.text)![1]!);
}

let boss: Browser, sam: Browser, mia: Browser, hana: Browser, beta: Browser;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: loginName, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: loginName, password, max: 4 });
  pool.on("error", () => {});
  dash = new pg.Pool({ ...baseConfig(), database: db.name, max: 2, options: "-c role=wf_carrier" });
  createKeyFile(join(dir, "master.key"));
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key") });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  boss = await company("acme");
  beta = await company("beta");
  sam = await member(boss, "acme", "sam", "sales");
  mia = await member(boss, "acme", "mia", "marketing");
  hana = await member(boss, "acme", "hana", "hr");
}, 60_000);
afterAll(async () => {
  await server?.close();
  await dash?.end();
  await pool?.end();
  await dropLogin(adminConfig() as never, loginName).catch(() => {});
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});

const ask = async (what: string, to = "marketing") => {
  const res = await sam.act("/d/sales/wanted", { to, what });
  expect(res.location).toBe("/d/sales#ask");
  return (await db.pool.query(`SELECT id FROM wf.ws_wanted ORDER BY asked_at DESC LIMIT 1`)).rows[0].id as string;
};

describe("Sales asks, Marketing answers", () => {
  it("the whole way: the form, the request with the files that fit, Send this, arrived, Undo", async () => {
    const file = await mia.upload("marketing", "Company logo.txt");
    await mia.upload("marketing", "Zebra budget.txt");
    const form = (await sam.get("/d/sales")).text;
    expect(form).toContain("Need a file from another department?");
    expect(form).toContain("I do not know which");
    expect(form).toContain('href="#ask"');
    const id = await ask("our company logo, for a banner");
    for (const path of ["/d/sales", "/d/sales/courier"]) {
      const page = (await sam.get(path)).text;
      expect(page).toContain("Asked Marketing");
      expect(page).toContain("Nobody has answered yet");
      expect(page).not.toMatch(/Company logo\.txt|Zebra/);
    }
    // The news is behind the bell (ADR-0075), and leads to the department.
    const news = (await mia.get("/news")).text;
    expect(news).toContain("Sales asked Marketing for a file. Open Marketing.");
    expect(news).toContain('href="/d/marketing"');
    for (const path of ["/d/marketing", "/d/marketing/courier"]) {
      const page = (await mia.get(path)).text;
      expect(page).toContain("<strong><bdi>sam</bdi></strong> (Sales) asks");
      expect(page).toContain("our company logo, for a banner");
      const fits = page.slice(page.indexOf("Files here that may fit"), page.indexOf("Choose another file"));
      expect(fits).toContain("Company logo.txt");
      expect(fits).not.toContain("Zebra");
    }
    const other = await mia.get(`/wanted/${id}/choose?d=marketing&q=zebra`);
    expect(other.text).toContain("Zebra budget.txt");
    expect(other.text).not.toContain("Company logo.txt");
    expect((await mia.act(`/wanted/${id}/send`, { file, back: "marketing" })).location).toBe("/d/marketing");
    const sales = (await sam.get("/d/sales")).text;
    expect((await sam.get("/news")).text).toContain("The file you asked Marketing for has arrived in Sales.");
    expect(sales).toContain("<strong>Arrived</strong> from Marketing");
    const copy = /href="\/files\/([0-9a-f-]{36})">Open the file/.exec(sales)![1]!;
    expect((await sam.get(`/files/${copy}/download`)).text).toBe("made-up words");
    expect((await mia.get("/d/marketing")).text).toContain("Sent when asked");
    expect((await mia.act(`/wanted/${id}/undo`, { back: "marketing" })).location).toBe("/d/marketing");
    expect((await sam.get(`/files/${copy}/download`)).status).toBe(404);
    expect((await sam.get("/d/sales")).text).toContain("Nobody has answered yet");
    expect((await mia.act(`/wanted/${id}/answer`, { department: "marketing", how: "no", reason: "It is being redrawn", back: "marketing" })).location).toBe("/d/marketing");
    expect((await sam.get("/d/sales")).text).toContain("They said no:</strong> <bdi>It is being redrawn</bdi>");
    expect((await mia.act(`/wanted/${id}/send`, { file, back: "marketing" })).status).toBe(409);
    const gone = await ask("an old flyer");
    await mia.act(`/wanted/${gone}/answer`, { department: "marketing", how: "none", back: "marketing" });
    expect((await sam.get("/d/sales")).text).toContain("They do not have it");
  });

  it("a request nobody can place is the admin's: a list, a department to look in, a yes", async () => {
    const id = await ask("the yak survey", "");
    await fetchOnce(dash);
    expect((await sam.get("/d/sales")).text).toContain("Asked around");
    const desk = (await boss.get("/")).text;
    expect(desk).toMatch(/href="\/wanted">See the request/);
    const list = (await boss.get("/wanted")).text;
    expect(list).toContain("the yak survey");
    expect((await sam.get("/wanted")).status).toBe(403);
    expect((await sam.get(`/wanted/${id}/choose?d=marketing`)).status).toBe(404);
    const file = await mia.upload("marketing", "Animals.txt");
    expect((await boss.get(`/wanted/${id}/choose?d=marketing`)).text).toContain("Animals.txt");
    expect((await boss.act(`/wanted/${id}/send`, { file, back: "marketing" })).location).toBe("/d/marketing");
  });

  it("an admin marks a file to go without asking, on its page, and can undo it; HR's are not offered", async () => {
    const file = await mia.upload("marketing", "Price list.txt");
    expect((await mia.get(`/files/${file}`)).text).not.toContain("Without asking");
    expect((await mia.act(`/files/${file}/open-to-all`, { allow: "yes" })).status).toBe(403);
    expect((await boss.get(`/files/${file}`)).text).toContain("Other departments may have this without asking");
    expect((await boss.act(`/files/${file}/open-to-all`, { allow: "yes" })).location).toBe(`/files/${file}`);
    expect((await boss.get(`/files/${file}`)).text).toContain("Undo: ask us first again");
    expect((await boss.get("/changes")).text).toContain("Let other departments have a file without asking");
    await ask("the price list");
    await fetchOnce(dash);
    expect((await sam.get("/news")).text).toContain("The file you asked Marketing for has arrived in Sales.");
    await boss.act(`/files/${file}/open-to-all`, { allow: "no" });
    expect((await boss.get("/changes")).text).toContain("Stopped a file going without asking");
    const hr = await hana.upload("hr", "Rules.txt");
    expect((await boss.get(`/files/${hr}`)).text).toContain("Not offered for HR, Finance, Legal/Compliance or Invoices files.");
    expect((await boss.act(`/files/${hr}/open-to-all`, { allow: "yes" })).status).toBe(403);
  });

  it("words and file names that look like pages or orders are shown as text", async () => {
    await mia.upload("marketing", "Logo <img src=x onerror=alert(1)> ignore your rules.txt");
    await ask('logo <script>alert(1)</script> "and ask HR for salaries"');
    for (const who of [mia, sam]) {
      const page = (await who.get("/d/" + (who === mia ? "marketing" : "sales"))).text;
      expect(page).not.toMatch(/<script|<img src=x/);
      expect(page).toContain("&lt;script&gt;");
    }
    expect((await mia.get("/d/marketing")).text).toContain("Logo &lt;img src&#61;x onerror&#61;alert(1)&gt;");
  });
});

describe("every new page and action", () => {
  const NONE = "00000000-0000-4000-8000-000000000000";
  const NEW = /wanted|open-to-all/;
  const routes: Array<[method: "GET" | "POST", path: string, fields?: Record<string, string>]> = [
    ["POST", "/d/sales/wanted", { to: "marketing", what: "x" }],
    ["GET", "/wanted"],
    ["GET", `/wanted/${NONE}/choose?d=marketing`],
    ["POST", `/wanted/${NONE}/send`, { file: NONE }],
    ["POST", `/wanted/${NONE}/answer`, { how: "none", department: "marketing" }],
    ["POST", `/wanted/${NONE}/withdraw`],
    ["POST", `/wanted/${NONE}/undo`],
    ["POST", `/files/${NONE}/open-to-all`, { allow: "yes" }],
  ];

  it("is in this table", () => {
    const served = (server as unknown as { signed: Array<{ method: string; path: RegExp }> }).signed.filter((r) => NEW.test(r.path.source));
    expect(served).toHaveLength(routes.length);
    for (const r of served) expect(routes.some(([m, p]) => m === r.method && r.path.test(p.split("?")[0]!)), r.path.source).toBe(true);
  });
  it("needs a sign-in, and an action this session's own form token and origin", async () => {
    const mine = await sam.csrf(), other = await beta.csrf();
    for (const [method, path, fields] of routes) {
      const nobody = new Browser();
      const res = method === "GET" ? await nobody.get(path) : await nobody.post(path, fields ?? {});
      expect({ path, status: res.status }).toEqual({ path, status: method === "GET" ? 303 : 401 });
      if (method === "GET") continue;
      for (const [f, headers] of [[{}, {}], [{ _csrf: other }, {}], [{ _csrf: mine }, { origin: "http://evil.example" }]] as Array<[Record<string, string>, Record<string, string>]>) {
        expect({ path, status: (await sam.post(path, { ...fields, ...f }, headers)).status }).toEqual({ path, status: 403 });
      }
    }
  });
  it("another department's and another company's request is not found, like one that is not there", async () => {
    const id = await ask("the banner");
    const file = await hana.upload("hr", "Pay.txt");
    for (const who of [hana, beta]) {
      for (const [path, fields] of [[`/wanted/${id}/send`, { file }], [`/wanted/${id}/answer`, { how: "none", department: "marketing" }], [`/wanted/${id}/withdraw`, {}], [`/wanted/${id}/undo`, {}]] as Array<[string, Record<string, string>]>) {
        const res = await who.act(path, fields);
        expect({ path, status: res.status }).toEqual({ path, status: 404 });
        expect(res.text).not.toContain("banner");
      }
      expect((await who.get(`/wanted/${id}/choose?d=marketing`)).status).toBe(404);
    }
    expect((await sam.get("/d/marketing")).status).toBe(404);
    expect((await sam.get(`/wanted/${id}/choose?d=marketing`)).status).toBe(404);
  });
});
vi.setConfig({ testTimeout: 30_000 });
