import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** Up to 50 files at once into an Inbox, over real HTTP and without scripts (ADR-0051). */
const PW = "a long test password";
const login = `wsmany_m_${randomBytes(3).toString("hex")}`;
const dir = mkdtempSync(join(tmpdir(), "wf-many-"));
const keyFile = join(dir, "master.key");
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let server: WorkspaceServer;
let base: string;

class Browser {
  readonly jar = new Map<string, string>();
  async send(method: string, path: string, body: BodyInit | null, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, { method, redirect: "manual", body, headers: { cookie: this.cookie(), ...headers } });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  get(path: string) {
    return this.send("GET", path, null);
  }
  post(path: string, fields: Record<string, string>) {
    return this.send("POST", path, new URLSearchParams(fields));
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
  }
  async upload(path: string, files: Array<[name: string, data: Buffer | string]>, o: { csrf?: string; tokenLast?: boolean; headers?: Record<string, string> } = {}) {
    const form = new FormData();
    const token = o.csrf ?? (await this.csrf());
    if (!o.tokenLast) form.set("_csrf", token);
    for (const [name, data] of files) form.append("file", new Blob([new Uint8Array(Buffer.from(data))]), name);
    if (o.tokenLast) form.set("_csrf", token);
    return this.send("POST", path, form, o.headers);
  }
}

let boss: Browser, sam: Browser;
async function person(company: string, email: string, token: string): Promise<Browser> {
  const b = new Browser();
  const form = /name="form_token" value="([^"]+)"/.exec((await b.get(`/invite/${token}`)).text)![1]!;
  expect((await b.post(`/invite/${token}`, { form_token: form, password: PW, again: PW })).status).toBe(303);
  const l = /name="form_token" value="([^"]+)"/.exec((await b.get("/login")).text)![1]!;
  expect((await b.post("/login", { form_token: l, company, email, password: PW })).location).toBe("/");
  return b;
}

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(12).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 5 });
  createKeyFile(keyFile);
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: keyFile });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  await api.owner("ws_owner_create_company", "owner", "acme", "Acme");
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", "acme", "boss@acme.test", "Boss", tokenHash(token));
  boss = await person("acme", "boss@acme.test", token);
  const invited = await boss.post("/people/invite", { _csrf: await boss.csrf(), email: "sam@acme.test", name: "Sam", department: "sales" });
  sam = await person("acme", "sam@acme.test", /\/invite\/([A-Za-z0-9_-]{43})/.exec(invited.text)![1]!);
}, 90_000);
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await dropLogin(db.pool, login).catch(() => {});
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const count = async () => (await rows(`SELECT count(*)::int AS n FROM wf.ws_inbox_items`))[0].n as number;
const many = (n: number, prefix = "f"): Array<[string, string]> => Array.from({ length: n }, (_, i) => [`${prefix}${i}.txt`, `file number ${i}\n`]);

describe("many files at once", () => {
  beforeEach(async () => void (await db.pool.query(`TRUNCATE wf.ws_inbox_items CASCADE`)));

  it("the form takes several files and needs no script", async () => {
    for (const path of ["/", "/drop", "/d/sales/inbox"]) {
      const text = (await sam.get(path)).text;
      expect(text, path).toContain('name="file" multiple required');
      expect(text, path).toContain("up to 50 at once");
      expect(text, path).not.toMatch(/<script/i);
    }
  });

  it("each has its own result, and a bad one blocks nothing", async () => {
    const r = await sam.upload("/d/sales/inbox", [
      ["a.txt", "first"], ["run.exe", "MZ"], ["big.txt", Buffer.alloc(20 * 1024 * 1024 + 1, "a")], ["<b>x<i>.txt", "second"], ["empty.txt", ""], ["fake.pdf", "not a pdf"],
      ["whole.txt", Buffer.alloc(20 * 1024 * 1024, "b")], ["last.csv", "a,b\n1,2\n"],
    ]);
    expect(r.status).toBe(200);
    expect(r.text).toContain("<strong>4 added, 4 refused.</strong>");
    expect(r.text).toContain("A file may be 20 MB at most.");
    expect(r.text).toContain("That file is empty.");
    expect(r.text).not.toContain("<b>x<i>");
    expect((await rows(`SELECT name FROM wf.ws_inbox_items`)).map((x) => x.name).sort()).toEqual(["<b>x<i>.txt", "a.txt", "last.csv", "whole.txt"]);
    expect(await count()).toBe(4);
  }, 60_000);

  it("fifty are taken; the fifty-first and after are refused by name", async () => {
    const r = await sam.upload("/drop", many(52));
    expect(r.text).toContain("<strong>50 added, 2 refused.</strong>");
    expect(r.text).toContain("Only 50 files can be added at once");
    expect(r.text).toContain("f51.txt");
    expect(await count()).toBe(50);
  }, 60_000);

  it("limits of space are as before: what does not fit is refused, one by one", async () => {
    await db.pool.query(`ALTER TABLE wf.ws_inbox_items ADD CONSTRAINT full_for_test CHECK (name <> 'no-room.txt') NOT VALID`);
    try {
      const r = await sam.upload("/drop", [["one.txt", "1"], ["no-room.txt", "2"], ["three.txt", "3"]]);
      expect(r.text).toContain("<strong>2 added, 1 refused.</strong>");
      expect(r.text).toMatch(/Something went wrong \(reference [0-9a-f]{8}\)/);
      expect(r.text).not.toContain("full_for_test");
    } finally {
      await db.pool.query(`ALTER TABLE wf.ws_inbox_items DROP CONSTRAINT full_for_test`);
    }
  });

  it("one file alone is answered as before, and nothing chosen is a bad request", async () => {
    expect((await sam.upload("/drop", [["one.txt", "1"]])).location).toBe("/drop");
    expect((await sam.upload("/drop", [["run.exe", "MZ"]])).status).toBe(400);
    expect((await sam.upload("/drop", [])).status).toBe(400);
    expect((await sam.upload("/drop", [["", ""]])).status).toBe(400);
  });

  it("a forged, late or cross-site token adds nothing; another department is not found", async () => {
    for (const o of [{ csrf: "wrong" }, { tokenLast: true }, { headers: { origin: "http://evil.test" } }]) {
      expect((await sam.upload("/drop", many(3), o)).status, JSON.stringify(o)).toBe(403);
    }
    expect((await sam.upload("/drop", [], { csrf: "wrong" })).status).toBe(403);
    expect((await new Browser().upload("/drop", many(2), { csrf: "x" })).status).toBe(401);
    expect((await sam.upload("/d/finance/inbox", many(3))).status).toBe(404);
    expect(await count()).toBe(0);
  });

  it("a request bigger than fifty whole files is refused before it is read", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = request(`${base}/drop`, { method: "POST", headers: { cookie: sam.cookie(), "content-type": "multipart/form-data; boundary=x", "content-length": String(2 * 1024 ** 3) } }, (res) => {
        resolve(res.statusCode!);
        req.destroy();
      });
      req.on("error", reject);
      req.write("--x\r\n");
    });
    expect(status).toBe(413);
  });

  it("works while agents are stopped, and filing many gives one new-file notice per department", async () => {
    await db.pool.query(`SELECT wf.stop_set('acme', 'why', 'olive')`);
    expect((await sam.upload("/d/sales/inbox", many(3, "s"))).text).toContain("3 added, 0 refused");
    for (const { id } of await rows(`SELECT id FROM wf.ws_inbox_items`)) {
      expect((await sam.post(`/inbox/${id}/place`, { _csrf: await sam.csrf(), department: "sales" })).status).toBe(303);
    }
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE kind = 'files_new' AND department = 'sales' AND dismissed_at IS NULL`))[0].n).toBe(1);
    expect((await boss.get("/")).text).toContain("3 new files in Sales.");
    await db.pool.query(`SELECT wf.stop_lift('acme', 'owner', '', 'olive')`);
  });
});
