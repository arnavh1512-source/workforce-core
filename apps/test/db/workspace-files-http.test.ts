import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile, readKeyRing, sealBlob, unwrapDataKey } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** Company files over real HTTP, on a wf_member login, with real encryption (ADR-0043). */
const PW = "a long test password";
const loginName = `wsfiles_${randomBytes(3).toString("hex")}`;
const dir = mkdtempSync(join(tmpdir(), "wf-files-http-"));
const keyFile = join(dir, "master.key");
const printed: string[] = [];
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let server: WorkspaceServer;
let base: string;

class Browser {
  readonly jar = new Map<string, string>();
  private async send(method: string, path: string, body: BodyInit | null, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, { method, redirect: "manual", body, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers } });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    const bytes = Buffer.from(await res.arrayBuffer());
    return { status: res.status, bytes, text: bytes.toString("utf8"), headers: res.headers, location: res.headers.get("location") };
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
  async upload(dept: string, name: string, data: Buffer | string, o: { csrf?: string | null; headers?: Record<string, string> } = {}) {
    const form = new FormData();
    const csrf = o.csrf === undefined ? await this.csrf() : o.csrf;
    if (csrf !== null) form.set("_csrf", csrf);
    form.set("file", new Blob([new Uint8Array(Buffer.from(data))]), name);
    return this.send("POST", `/d/${dept}/files`, form, o.headers);
  }
  async accept(token: string) {
    const page = await this.get(`/invite/${token}`);
    const form = /name="form_token" value="([^"]+)"/.exec(page.text)![1]!;
    expect((await this.post(`/invite/${token}`, { form_token: form, password: PW, again: PW })).status).toBe(303);
  }
  async signIn(company: string, email: string) {
    const form = /name="form_token" value="([^"]+)"/.exec((await this.get("/login")).text)![1]!;
    expect((await this.post("/login", { form_token: form, company, email, password: PW })).location).toBe("/");
  }
}

type Person = { browser: Browser; id: string; email: string };
async function person(company: string, email: string, token: string): Promise<Person> {
  const browser = new Browser();
  await browser.accept(token);
  await browser.signIn(company, email);
  return { browser, email, id: (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = $1 AND email = $2`, [company, email])).rows[0].id };
}
async function company(id: string): Promise<Person> {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  return person(id, `boss@${id}.test`, token);
}
async function member(admin: Person, co: string, name: string, departments: string[]): Promise<Person> {
  const params = new URLSearchParams([["_csrf", await admin.browser.csrf()], ["email", `${name}@${co}.test`], ["name", name], ...departments.map((d) => ["department", d])]);
  const res = await fetch(`${base}/people/invite`, { method: "POST", body: params, headers: { cookie: [...admin.browser.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
  const link = /\/invite\/([A-Za-z0-9_-]{43})/.exec(await res.text())![1]!;
  return person(co, `${name}@${co}.test`, link);
}
const fileId = async (name: string, co = "acme") => (await db.pool.query(`SELECT id FROM wf.ws_files WHERE company = $1 AND name = $2 ORDER BY added_at DESC LIMIT 1`, [co, name])).rows[0]?.id as string;
const count = async (table: string) => Number((await db.pool.query(`SELECT count(*) AS n FROM wf.${table}`)).rows[0].n);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 1]);

let a: Person, b: Person, sam: Person, hana: Person, bSid: Person;
beforeAll(async () => {
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...args) => void printed.push(args.join(" ")));
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: loginName, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: loginName, password, max: 6 });
  pool.on("error", () => {});
  createKeyFile(keyFile);
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: keyFile });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  a = await company("acme");
  b = await company("beta");
  sam = await member(a, "acme", "sam", ["sales", "legal"]);
  hana = await member(a, "acme", "hana", ["hr"]);
  bSid = await member(b, "beta", "sid", ["sales"]);
});
afterAll(async () => {
  vi.restoreAllMocks();
  await server?.close();
  await pool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, loginName);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
});

describe("adding, listing, opening and downloading", () => {
  it("adds a text file, keeps it encrypted, lists it and shows it escaped", async () => {
    const body = "<script>alert('x')</script>\nsecret-marker-1234";
    const res = await sam.browser.upload("sales", "notes.txt", body);
    expect([res.status, res.location]).toEqual([303, "/d/sales"]);
    const stored = (await db.pool.query(`SELECT content FROM wf.ws_blobs`)).rows;
    expect(stored.some((r) => (r.content as Buffer).includes("secret-marker"))).toBe(false);
    const list = (await sam.browser.get("/d/sales")).text;
    expect(list).toContain("Original files are kept encrypted.");
    expect(list).toContain(`<a href="/files/${await fileId("notes.txt")}"><bdi>notes.txt</bdi></a>`);
    expect(list).toContain('enctype="multipart/form-data"');
    const page = await sam.browser.get(`/files/${await fileId("notes.txt")}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain("&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;");
    expect(page.text).not.toContain("<script");
    expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
  });

  it("downloads exactly what was added, as an attachment that no browser renders", async () => {
    const data = Buffer.concat([Buffer.from("%PDF-1.7\n"), randomBytes(5000)]);
    expect((await sam.browser.upload("sales", "Q3 report (final).pdf", data)).status).toBe(303);
    const id = await fileId("Q3 report (final).pdf");
    const res = await sam.browser.get(`/files/${id}/download`);
    expect(res.status).toBe(200);
    expect(res.bytes.equals(data)).toBe(true);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename="Q3 report _final_.pdf"; filename*=UTF-8''Q3%20report%20%28final%29.pdf`);
    expect((await sam.browser.get(`/files/${id}`)).text).toContain("Download it to open it");
  });

  it("tells the person who adds a file what is wrong with it, before anybody relies on it (ADR-0093)", async () => {
    const bills = "Date,Bill,Customer,Amount\n2026-11-01,A1,Ravi,1000\n2026-11-02,A2,Meena,2000\n2026-11-03,A3,Asha,3000\n";
    const twice = await sam.browser.upload("sales", "bills.csv", `${bills}2026-11-03,A3,Asha,3000\n,,Total,9000\n`);
    const id = await fileId("bills.csv");
    expect([twice.status, twice.location]).toEqual([303, `/files/${id}#check`]);
    const page = (await sam.browser.get(`/files/${id}`)).text;
    expect(page).toContain("Row 5 is exactly the same as an earlier row");
    expect(page).toContain("Row 6 is a total");
    expect((await sam.browser.get("/d/sales")).text).toContain(`href="/files/${id}#check"`);
    // The same rows again, under another name; and a good file, which goes straight to the list.
    await sam.browser.upload("sales", "bills final.csv", bills);
    expect((await sam.browser.get(`/files/${await fileId("bills final.csv")}`)).text).toMatch(/<bdi>bills\.csv<\/bdi>/);
    const good = await sam.browser.upload("sales", "other.csv", "Bill,Amount\nX1,1\nX2,2\n");
    expect(good.location).toBe("/d/sales");
    expect((await sam.browser.get(`/files/${await fileId("other.csv")}`)).text).toContain("No problem found");
    // One from before the check, or from a connected tool, is checked when its page is opened.
    await db.pool.query(`DELETE FROM wf.ws_file_checks`);
    expect((await a.browser.get(`/files/${id}`)).text).toContain("Not checked yet");
    expect((await sam.browser.get(`/files/${id}`)).text).toContain("Row 5 is exactly the same");
    expect(await count("ws_file_checks")).toBe(1);
  });

  it("shows a long text file only in part, saying so", async () => {
    await sam.browser.upload("sales", "long.csv", `a,b\n${"x".repeat(200 * 1024)}END-OF-FILE`);
    const page = (await sam.browser.get(`/files/${await fileId("long.csv")}`)).text;
    expect(page).toContain("Only the first 200 KB are shown");
    expect(page).not.toContain("END-OF-FILE");
  });

  it("shows a picture only after checking its own first bytes", async () => {
    await sam.browser.upload("sales", "logo.png", PNG);
    const id = await fileId("logo.png");
    expect((await sam.browser.get(`/files/${id}`)).text).toContain(`<img src="/files/${id}/image"`);
    const img = await sam.browser.get(`/files/${id}/image`);
    expect([img.status, img.headers.get("content-type"), img.bytes.equals(PNG)]).toEqual([200, "image/png", true]);
    expect(img.headers.get("x-content-type-options")).toBe("nosniff");
    // Nothing that is not a picture is ever served as one.
    for (const other of ["notes.txt", "Q3 report (final).pdf"]) expect((await sam.browser.get(`/files/${await fileId(other)}/image`)).status).toBe(404);
  });

  it("does not serve as a picture a stored 'png' that is not one", async () => {
    // Put in past the app's check, as a bug elsewhere might.
    const session = tokenHash(sam.browser.jar.get("wfw_session")!);
    const k = (await pool.query(`SELECT * FROM wf.ws_file_key($1)`, [session])).rows[0];
    const blob = "00000000-0000-4000-8000-000000000001";
    const s = sealBlob(unwrapDataKey(readKeyRing(keyFile), "acme", k.wrapped, k.master_version), "acme", blob, 1, Buffer.from("<svg onload=alert(1)>"));
    const id = (await pool.query(`SELECT wf.ws_file_add($1, 'sales', 'fake.png', 'png', $2, 1, $3, $4) AS v`, [session, blob, s.nonce, s.content])).rows[0].v;
    expect((await sam.browser.get(`/files/${id}/image`)).status).toBe(404);
  });

  it("refuses content that does not match its name, with a clear message, and stores nothing", async () => {
    const before = await count("ws_blobs");
    for (const [name, data] of [["a.pdf", "not a pdf"], ["a.png", "GIF89a"], ["a.html", "<p>"], ["a.svg", "<svg/>"], ["a.txt", "%PDF-1.7"], ["empty.txt", ""]] as const) {
      const res = await sam.browser.upload("sales", name, data);
      expect([name, res.status]).toEqual([name, 400]);
      expect(res.text).toContain("Not done");
    }
    expect((await sam.browser.upload("sales", "a.pdf", "nope")).text).toContain("does not look like a pdf file");
    expect(await count("ws_blobs")).toBe(before);
  });

  it("keeps hostile names as text: quotes, markup, right-to-left letters; refuses line breaks, separators and very long ones", async () => {
    const evil = `"><img src=x onerror=alert(1)> 'q' & \u05d3\u200f.txt`;
    expect((await sam.browser.upload("sales", evil, "x")).status).toBe(303);
    const id = await fileId(evil);
    expect(id).toBeTruthy();
    for (const path of ["/d/sales", `/files/${id}`, `/files/${id}/history`]) {
      const t = (await sam.browser.get(path)).text;
      expect(t).not.toContain("<img src=x");
      expect(t).toContain("&quot;&gt;&lt;img src&#61;x");
    }
    const down = await sam.browser.get(`/files/${id}/download`);
    expect(down.headers.get("content-disposition")).toMatch(/^attachment; filename="[A-Za-z0-9 ._-]+"; filename\*=UTF-8''[A-Za-z0-9%._~!-]+$/);
    const before = await count("ws_files");
    for (const bad of ["a\nb.txt", "a\rb.txt", "../../etc.txt", "a\\b.txt", "txt.\u202egpj.txt", `${"n".repeat(197)}.txt`, `${"n".repeat(300)}.txt`]) {
      const res = await sam.browser.upload("sales", bad, "x");
      expect([JSON.stringify(bad).slice(0, 20), res.status]).toEqual([JSON.stringify(bad).slice(0, 20), 400]);
    }
    expect(await count("ws_files")).toBe(before);
  });

  it("refuses more than 20 MB", async () => {
    const before = await count("ws_blobs");
    expect((await sam.browser.upload("sales", "big.txt", Buffer.alloc(20 * 1024 * 1024 + 1, 0x61))).status).toBe(413);
    // Over the body limit too, told from the declared length alone.
    const status = await new Promise<number>((done, failed) => {
      const req = request(`${base}/d/sales/files`, { method: "POST", headers: { cookie: `wfw_session=${sam.browser.jar.get("wfw_session")}`, "content-type": "multipart/form-data; boundary=x", "content-length": String(2 * 1024 * 1024 * 1024) } }, (res) => done(res.statusCode!));
      req.on("error", failed);
      req.write("--x\r\n");
    });
    expect(status).toBe(413);
    expect(await count("ws_blobs")).toBe(before);
    expect((await sam.browser.upload("sales", "just.txt", Buffer.alloc(20 * 1024 * 1024, 0x61))).status).toBe(303);
  });

  it("a department's page takes the same drop as Home, several files at once", async () => {
    const page = (await sam.browser.get("/d/sales")).text;
    expect(page).toContain('<form class="drop" method="post" action="/d/sales/files"');
    expect(page).toContain('<input type="file" name="file" multiple required>');
    const form = new FormData();
    form.set("_csrf", await sam.browser.csrf());
    for (const n of ["two-a.txt", "two-b.txt"]) form.append("file", new Blob([new Uint8Array(Buffer.from("x"))]), n);
    const res = await fetch(`${base}/d/sales/files`, { method: "POST", body: form, headers: { cookie: `wfw_session=${sam.browser.jar.get("wfw_session")}` } });
    expect(await res.text()).toContain("2 added, 0 refused.");
    for (const n of ["two-a.txt", "two-b.txt"]) expect(await fileId(n)).toBeTruthy();
  });

  it("the search stays in the department", async () => {
    await hana.browser.upload("hr", "notes about pay.txt", "x");
    const t = (await sam.browser.get("/d/sales?q=notes")).text;
    expect(t).toContain("notes.txt");
    expect(t).not.toContain("about pay");
    expect(t).not.toContain("logo.png");
  });
});

describe("forgery and strangers", () => {
  it("an upload needs the form token and the same origin", async () => {
    const before = await count("ws_blobs");
    expect((await sam.browser.upload("sales", "c.txt", "x", { csrf: null })).status).toBe(403);
    expect((await sam.browser.upload("sales", "c.txt", "x", { csrf: await hana.browser.csrf() })).status).toBe(403);
    expect((await sam.browser.upload("sales", "c.txt", "x", { headers: { origin: "http://evil.example" } })).status).toBe(403);
    expect((await new Browser().upload("sales", "c.txt", "x", { csrf: "x" })).status).toBe(401);
    expect(await count("ws_blobs")).toBe(before);
  });

  it("every action needs the form token", async () => {
    const id = await fileId("notes.txt");
    const change = (await db.pool.query(`SELECT max(id) AS c FROM wf.ws_file_changes WHERE file_id = $1`, [id])).rows[0].c;
    const state = async () => JSON.stringify((await db.pool.query(`SELECT name, department, state, (SELECT count(*) FROM wf.ws_files) AS n FROM wf.ws_files WHERE id = $1`, [id])).rows);
    const before = await state();
    for (const path of [`/files/${id}/rename`, `/files/${id}/move`, `/files/${id}/duplicate`, `/files/${id}/remove`, `/files/changes/${change}/undo`]) {
      expect([path, (await sam.browser.post(path, { name: "z.txt", department: "legal" })).status]).toEqual([path, 403]);
    }
    expect(await state()).toBe(before);
  });

  it("another company, another department, a signed-out person: every file address is not found or sign-in", async () => {
    const id = await fileId("notes.txt");
    await sam.browser.upload("sales", "pic.png", PNG);
    const pic = await fileId("pic.png");
    const missing = await sam.browser.get("/files/00000000-0000-4000-8000-00000000ffff");
    expect(missing.status).toBe(404);
    for (const who of [b, bSid, hana]) {
      for (const path of [`/files/${id}`, `/files/${id}/download`, `/files/${pic}/image`, `/files/${id}/history`]) {
        const res = await who.browser.get(path);
        expect([path, res.status]).toEqual([path, 404]);
        expect(res.text).not.toContain("secret-marker");
        expect(res.text).not.toContain("notes.txt");
      }
      for (const [path, fields] of [[`/files/${id}/rename`, { name: "stolen.txt" }], [`/files/${id}/move`, { department: "sales" }], [`/files/${id}/duplicate`, {}], [`/files/${id}/remove`, {}]] as const) {
        expect([path, (await who.browser.act(path, fields)).status]).toEqual([path, 404]);
      }
    }
    for (const path of ["/d/sales", "/d/sales/bin"]) expect((await hana.browser.get(path)).status).toBe(404);
    expect((await hana.browser.upload("sales", "x.txt", "x")).status).toBe(404);
    for (const path of [`/files/${id}`, `/files/${id}/download`, "/d/sales"]) expect((await new Browser().get(path)).location).toBe("/login");
    const stale = new Browser();
    stale.jar.set("wfw_session", "guessed");
    expect((await stale.get(`/files/${id}/download`)).location).toBe("/login");
  });
});

describe("changing files", () => {
  it("rename, duplicate, move, remove, the bin and undo, each from the pages", async () => {
    const s = sam.browser;
    await s.upload("sales", "deal.txt", "terms");
    const id = await fileId("deal.txt");
    expect((await s.act(`/files/${id}/rename`, { name: "deal v2.txt" })).location).toBe(`/files/${id}`);
    expect((await s.act(`/files/${id}/rename`, { name: "deal.exe" })).text).toContain("must keep the ending");
    const copy = (await s.act(`/files/${id}/duplicate`)).location!;
    expect((await s.get(copy)).text).toContain("Copy of deal v2.txt");
    const page = (await s.get(`/files/${id}`)).text;
    expect(page).toContain(`<option value="legal">Legal/Compliance</option>`);
    expect(page).not.toContain(`<option value="hr">`);
    const refused = await s.act(`/files/${id}/move`, { department: "hr" });
    expect([refused.status, refused.text.includes("comes with the Courier")]).toEqual([403, true]);
    expect((await s.act(`/files/${id}/move`, { department: "legal" })).location).toBe("/d/sales");
    expect((await s.get("/d/legal")).text).toContain("deal v2.txt");
    expect((await s.act(`/files/${id}/remove`)).location).toBe("/d/legal");
    expect((await s.get("/d/legal")).text).not.toContain("deal v2.txt");
    expect((await s.get(`/files/${id}`)).text).toContain("This file is in the bin");
    expect((await s.get(`/files/${id}/download`)).status).toBe(404);
    const bin = (await s.get("/d/legal/bin")).text;
    expect(bin).toContain("deal v2.txt");
    const putBack = /action="(\/files\/changes\/\d+\/undo)"/.exec(bin)![1]!;
    expect((await s.act(putBack, { from: "/d/legal/bin" })).location).toBe("/d/legal/bin");
    expect((await s.get("/d/legal")).text).toContain("deal v2.txt");

    const history = (await s.get(`/files/${id}/history`)).text;
    for (const word of ["Added", "Renamed", "Moved", "Removed to the bin", "Undid a change", "Legal/Compliance", "Sales", "sam"]) expect(history).toContain(word);
    const oldRename = [...history.matchAll(/<td[^>]*>(\d+)<\/td><td[^>]*>(?:<time[^>]*>[^<]*<\/time>|[^<]*)<\/td><td[^>]*>sam<\/td><td[^>]*>Renamed/g)][0]![1]!;
    // It was moved since, but the name is as the rename left it: that can still be undone.
    expect((await s.act(`/files/changes/${oldRename}/undo`, { from: "https://evil.example/" })).location).toBe("/");
    expect((await s.get("/d/legal")).text).toContain("deal.txt");
    const again = await s.act(`/files/changes/${oldRename}/undo`);
    expect([again.status, again.text.includes("Cannot undo")]).toEqual([409, true]);
    expect((await hana.browser.act(`/files/changes/${oldRename}/undo`)).status).toBe(404);
  });
});

describe("an admin from outside the department", () => {
  it("sees it, and the opening is in Changes", async () => {
    const id = await fileId("notes.txt");
    expect((await a.browser.get("/d/sales")).status).toBe(200);
    expect((await a.browser.get(`/files/${id}/download`)).status).toBe(200);
    const changes = (await a.browser.get("/changes")).text;
    expect(changes).toContain("Opened a department they are not in");
    expect(changes).toContain("Opened a file in a department they are not in");
    expect(changes).toContain(`file ${id}`);
    const n = await count("ws_changes");
    await sam.browser.get(`/files/${id}/download`);
    expect(await count("ws_changes")).toBe(n);
  });
});

describe("damage and what is written down", () => {
  it("content that was altered or swapped does not open, and nothing of it is shown or logged", async () => {
    await sam.browser.upload("sales", "one-SECRETNAME.txt", "CONTENT-ONE-SECRET");
    await sam.browser.upload("sales", "two-SECRETNAME.txt", "CONTENT-TWO-SECRET");
    const one = await fileId("one-SECRETNAME.txt");
    const two = await fileId("two-SECRETNAME.txt");
    const blob = async (id: string) => (await db.pool.query(`SELECT b.* FROM wf.ws_blobs b JOIN wf.ws_files f ON f.blob_id = b.id WHERE f.id = $1`, [id])).rows[0];
    const b1 = await blob(one), b2 = await blob(two);
    const overwrite = async (id: string, nonce: Buffer, content: Buffer) => {
      await db.pool.query(`ALTER TABLE wf.ws_blobs DISABLE TRIGGER workspace_blobs_guard`);
      await db.pool.query(`UPDATE wf.ws_blobs SET nonce = $2, content = $3 WHERE id = $1`, [id, nonce, content]);
      await db.pool.query(`ALTER TABLE wf.ws_blobs ENABLE TRIGGER workspace_blobs_guard`);
    };
    const broken = async () => {
      const res = await sam.browser.get(`/files/${one}/download`);
      expect(res.status).toBe(500);
      expect(res.text).not.toMatch(/SECRET|authenticate|stack|aes/i);
    };
    const flipped = Buffer.from(b1.content);
    flipped[0]! ^= 1;
    await overwrite(b1.id, b1.nonce, flipped);
    await broken();
    // Another blob's bytes and nonce, correctly encrypted with the same company's key.
    await overwrite(b2.id, randomBytes(12), b2.content);
    await overwrite(b1.id, b2.nonce, b2.content);
    await broken();
    expect((await sam.browser.get(`/files/${one}`)).status).toBe(500);
    await overwrite(b1.id, b1.nonce, b1.content);
    expect((await sam.browser.get(`/files/${one}/download`)).text).toBe("CONTENT-ONE-SECRET");

    // A wrong master key: nothing opens, nothing is added.
    const other = join(dir, "other.key");
    createKeyFile(other);
    const wrong = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: other });
    const port = await wrong.listen(0, "127.0.0.1");
    const res = await fetch(`http://127.0.0.1:${port}/files/${one}/download`, { headers: { cookie: `wfw_session=${sam.browser.jar.get("wfw_session")}` } });
    expect(res.status).toBe(500);
    expect(await res.text()).not.toContain("SECRET");
    await wrong.close();

    const log = JSON.stringify((await db.pool.query(`SELECT * FROM wf.audit_log`)).rows);
    expect(printed.join("\n")).toContain("workspace error");
    for (const text of [log, printed.join("\n")]) expect(text).not.toMatch(/SECRETNAME|CONTENT-|secret-marker|notes\.txt|about pay/);
  });
});

describe("slow requests", () => {
  it("one that trickles in is cut off, signed in or not; only a signed-in person's upload may take longer", async () => {
    const quick = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: keyFile, arrivalMs: 400 });
    const port = await quick.listen(0);
    const cookie = `wfw_session=${sam.browser.jar.get("wfw_session")}`;
    /** Send the head and one byte, then nothing. How long until the server ends it (or 1.5 s)? */
    const held = (path: string, headers: Record<string, string>) =>
      new Promise<number>((done) => {
        const t0 = Date.now();
        const req = request({ host: "127.0.0.1", port, path, method: "POST", headers: { "content-length": "5000", ...headers } });
        const end = () => { clearTimeout(limit); done(Date.now() - t0); };
        const limit = setTimeout(() => { req.off("close", end); req.destroy(); done(1500); }, 1500);
        req.on("error", () => {});
        req.on("close", end);
        req.write("-");
      });
    try {
      const form = { "content-type": "application/x-www-form-urlencoded" };
      const [login, account, upload, strangerUpload, wrongHost] = await Promise.all([
        held("/login", form),
        held("/account/password", { ...form, cookie }),
        held("/d/sales/files", { "content-type": "multipart/form-data; boundary=x", cookie }),
        held("/d/sales/files", { "content-type": "multipart/form-data; boundary=x", cookie: "wfw_session=made-up" }),
        held("/login", { ...form, host: "elsewhere.example" }),
      ]);
      expect(login).toBeLessThan(1200);
      expect(account).toBeLessThan(1200);
      expect(strangerUpload).toBeLessThan(1200);
      expect(wrongHost).toBeLessThan(1200);
      expect(upload).toBe(1500);
    } finally {
      await quick.close();
    }
  });
});
