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

/** Department dashboards and the Courier over real HTTP, on a wf_member login (ADR-0047). */
const PW = "a long test password";
const loginName = `wscourier_${randomBytes(3).toString("hex")}`;
const dir = mkdtempSync(join(tmpdir(), "wf-courier-http-"));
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
let a: Person, b: Person, sam: Person, fay: Person, hana: Person, bSid: Person;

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
  sam = await member(a, "acme", "sam", ["sales"]);
  fay = await member(a, "acme", "fay", ["finance"]);
  hana = await member(a, "acme", "hana", ["hr"]);
  bSid = await member(b, "beta", "sid", ["sales", "finance"]);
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

const fileId = async (name: string) => (await db.pool.query(`SELECT id FROM wf.ws_files WHERE company = 'acme' AND name = $1 ORDER BY added_at DESC LIMIT 1`, [name])).rows[0]?.id as string;
const idIn = (location: string | null) => /^\/parcels\/([0-9a-f-]{36})$/.exec(location ?? "")![1]!;
async function addFile(name: string, data: Buffer | string = "made-up text\n", who = sam, dept = "sales"): Promise<string> {
  expect((await who.browser.upload(dept, name, data)).status).toBe(303);
  return fileId(name);
}
async function sendFile(file: string, note = "", to = "finance"): Promise<string> {
  const r = await sam.browser.act("/d/sales/courier/file", { file, to, note });
  expect(r.status, r.text).toBe(303);
  return idIn(r.location);
}
const ask = async (title: string, note = "") => idIn((await sam.browser.act("/d/sales/courier/request", { title, to: "finance", note })).location);
const steps = async (parcel: string) => (await db.pool.query(`SELECT id, action FROM wf.ws_parcel_changes WHERE parcel_id = $1 ORDER BY id DESC`, [parcel])).rows as Array<{ id: string; action: string }>;
const status = async (parcel: string) => (await db.pool.query(`SELECT status FROM wf.ws_parcels WHERE id = $1`, [parcel])).rows[0].status as string;

describe("the department page", () => {
  it("shows a summary, then the files; nothing of other departments", async () => {
    await addFile("SamList.txt");
    await addFile("HanaSecret.txt", "x\n", hana, "hr");
    const page = (await sam.browser.get("/d/sales")).text;
    expect(page).toContain("Newest activity");
    expect(page).toContain('href="/d/sales/courier"');
    // The files come first, then what waits, then the activity; the permissions are folded at the end.
    const order = ["<h2>Files</h2>", "<bdi>SamList.txt</bdi></a></td>", "<h2>Waiting</h2>", "Newest activity", '<details class="permissions">'].map((s) => page.indexOf(s));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]!)), String(order)).toBe(true);
    expect(page).not.toContain("<details open");
    expect(page).not.toContain("HanaSecret");
    const found = (await sam.browser.get("/d/sales?q=SamL")).text;
    expect([found.includes("SamList.txt"), found.includes("Newest activity")]).toEqual([true, false]);
    expect((await sam.browser.get("/d/hr")).status).toBe(404);
  });
});

describe("a file through the Courier", () => {
  it("is sent from the file page, waits, is accepted and can be taken back", async () => {
    const data = "row,value\nstarter,999\n";
    const file = await addFile("Prices.csv", data);
    expect((await sam.browser.get(`/files/${file}`)).text).toContain(`href="/d/sales/courier/send?file=${file}"`);
    const form = (await sam.browser.get(`/d/sales/courier/send?file=${file}`)).text;
    expect(form).toContain("Prices.csv");
    expect(form).toContain('value="finance"');
    expect(form).not.toContain('value="sales"');
    const parcel = await sendFile(file, "For the books");
    await sam.browser.act(`/files/${file}/rename`, { name: "Renamed.csv" });
    await sam.browser.act(`/files/${file}/remove`);

    expect((await fay.browser.get("/")).text).toContain("1 new in the Courier");
    const inbox = (await fay.browser.get("/d/finance/courier")).text;
    for (const s of ["Prices.csv", "For the books", "Sales", "sam", "New"]) expect(inbox).toContain(s);
    const page = (await fay.browser.get(`/parcels/${parcel}`)).text;
    expect(page).toContain("starter,999");
    expect(page).not.toContain(file);
    expect(page).not.toContain("Renamed");
    const down = await fay.browser.get(`/parcels/${parcel}/download`);
    expect([down.status, down.text, down.headers.get("content-type"), down.headers.get("content-disposition")?.startsWith("attachment")]).toEqual([200, data, "application/octet-stream", true]);
    for (const path of [`/files/${file}`, `/files/${file}/download`, `/files/${file}/history`, "/d/sales", "/d/sales/courier", "/d/sales/courier/send"]) {
      expect((await fay.browser.get(path)).status, path).toBe(404);
    }
    // The sender sees the status, not the content.
    const mine = (await sam.browser.get(`/parcels/${parcel}`)).text;
    expect(mine).toContain("Withdraw");
    expect(mine).not.toContain("starter,999");
    expect((await sam.browser.get(`/parcels/${parcel}/download`)).status).toBe(403);

    expect((await fay.browser.act(`/parcels/${parcel}/accept`)).location).toBe(`/parcels/${parcel}`);
    expect((await fay.browser.get("/d/finance")).text).toContain("Prices.csv");
    expect((await fay.browser.get("/")).text).not.toContain("new in the Courier");
    const sent = (await sam.browser.get("/d/sales/courier?box=sent")).text;
    for (const s of ["Accepted", "fay", "Finance", "Prices.csv"]) expect(sent).toContain(s);
    expect(sent).not.toContain((await fileId("Prices.csv")) === file ? "never" : await fileId("Prices.csv"));
    const copy = /href="\/files\/([0-9a-f-]{36})">The copy/.exec((await fay.browser.get(`/parcels/${parcel}`)).text)![1]!;
    expect((await fay.browser.get(`/files/${copy}/download`)).text).toBe(data);
    expect((await fay.browser.get(`/files/${copy}/history`)).text).toContain("Received from the Courier");
    expect((await sam.browser.get(`/files/${copy}`)).status).toBe(404);
    expect((await sam.browser.get(`/parcels/${parcel}`)).text).not.toContain(copy);

    const step = (await steps(parcel))[0]!.id;
    expect((await fay.browser.act(`/parcels/changes/${step}/undo`, { parcel })).location).toBe(`/parcels/${parcel}`);
    expect(await status(parcel)).toBe("new");
    const back = await fay.browser.act(`/files/changes/${(await db.pool.query(`SELECT max(id) AS id FROM wf.ws_file_changes WHERE file_id = $1`, [copy])).rows[0].id}/undo`);
    expect([back.status, back.text.includes("went back with the Courier")]).toEqual([409, true]);
    const again = await fay.browser.act(`/parcels/changes/${step}/undo`, { parcel: "https://evil.example/" });
    expect([again.status, again.text.includes("Cannot undo")]).toEqual([409, true]);
  });

  it("shows a picture to the receiver, and refuses it to everyone else", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaPj/HwAEhAKAR2nRlQAAAABJRU5ErkJggg==", "base64");
    const parcel = await sendFile(await addFile("Dot.png", png));
    expect((await fay.browser.get(`/parcels/${parcel}`)).text).toContain(`/parcels/${parcel}/image`);
    const img = await fay.browser.get(`/parcels/${parcel}/image`);
    expect([img.status, img.headers.get("content-type"), img.bytes.equals(png)]).toEqual([200, "image/png", true]);
    expect((await hana.browser.get(`/parcels/${parcel}/image`)).status).toBe(404);
    expect((await sam.browser.get(`/parcels/${parcel}/image`)).status).toBe(403);
  });

  it("is offered when a move is refused", async () => {
    const file = await addFile("Move me.txt");
    const r = await sam.browser.act(`/files/${file}/move`, { department: "finance" });
    expect(r.status).toBe(403);
    expect(r.text).toContain(`href="/d/sales/courier/send?file=${file}"`);
  });

  it("is returned with a reason, or withdrawn", async () => {
    const q = await ask("Budget please", "by Monday");
    expect((await fay.browser.act(`/parcels/${q}/return`, { reason: "  " })).status).toBe(400);
    expect((await fay.browser.act(`/parcels/${q}/return`, { reason: "Ask next month" })).status).toBe(303);
    for (const page of [(await sam.browser.get(`/parcels/${q}`)).text, (await sam.browser.get("/d/sales/courier?box=sent")).text]) expect(page).toContain("Ask next month");
    expect((await sam.browser.get("/")).text).toContain("Finance returned a parcel that you sent from Sales.");

    const w = await ask("Never mind");
    expect((await sam.browser.act(`/parcels/${w}/withdraw`)).status).toBe(303);
    expect((await sam.browser.get(`/parcels/${w}`)).text).toContain("Withdrawn");
    expect((await fay.browser.get(`/parcels/${w}`)).status).toBe(404);
    expect((await fay.browser.get("/d/finance/courier")).text).not.toContain("Never mind");
    expect((await fay.browser.get("/d/finance")).text).not.toContain("Never mind");
    const late = await fay.browser.act(`/parcels/${w}/accept`);
    expect([late.status, late.text.includes("withdrew")]).toEqual([409, true]);
    expect((await sam.browser.act(`/parcels/${q}/accept`)).status).toBe(403);
    expect((await fay.browser.act(`/parcels/${q}/withdraw`)).status).toBe(403);
  });

  it("takes an answer to a request", async () => {
    const q = await ask("How many?");
    expect((await fay.browser.act(`/parcels/${q}/accept`, { answer: "Twelve" })).status).toBe(303);
    expect((await sam.browser.get(`/parcels/${q}`)).text).toContain("Twelve");
    // The undo button's redirect takes a parcel id only, never an address from outside.
    const step = (await steps(q))[0]!.id;
    expect((await fay.browser.act(`/parcels/changes/${step}/undo`, { parcel: "https://evil.example/" })).location).toBe("/");
  });
});

describe("hostile text", () => {
  it("is shown as text everywhere: titles, notes, reasons, answers, file names and people's names", async () => {
    const mallory = await member(a, "acme", "mallory", ["sales"]);
    await a.browser.act(`/people/${mallory.id}/rename`, { name: "<script>n</script>" });
    const sent = await mallory.browser.act("/d/sales/courier/request", { title: "<script>t</script>", to: "finance", note: "<img src=x onerror=1>" });
    const q = idIn(sent.location);
    const file = await addFile("<script>f.txt", "<script>body</script>", mallory);
    const p = idIn((await mallory.browser.act("/d/sales/courier/file", { file, to: "finance", note: "</pre><script>" })).location);
    await fay.browser.act(`/parcels/${q}/return`, { reason: "<script>r</script>" });
    const pages = [`/parcels/${q}`, `/parcels/${p}`, "/d/finance/courier", "/d/finance", "/"];
    for (const path of pages) expect((await fay.browser.get(path)).text, path).not.toMatch(/<script|<img src=x/);
    for (const path of [`/parcels/${q}`, "/d/sales/courier?box=sent", "/d/sales", `/d/sales/courier/send?file=${file}`, "/d/sales/courier/send"]) {
      expect((await mallory.browser.get(path)).text, path).not.toMatch(/<script|<img src=x/);
    }
    const down = await fay.browser.get(`/parcels/${p}/download`);
    expect(down.headers.get("content-disposition")).toContain('filename="_script_f.txt"');
  });
});

describe("who may not", () => {
  it("another department, another company and a dead session get nothing, and nothing changes", async () => {
    const file = await addFile("Guarded.txt");
    const parcel = await sendFile(file, "GUARDEDNOTE");
    await fay.browser.act(`/parcels/${(await ask("done"))}/accept`);
    const step = (await db.pool.query(`SELECT max(id) AS id FROM wf.ws_parcel_changes`)).rows[0].id as string;
    const snapshot = async () => JSON.stringify((await db.pool.query(`SELECT (SELECT json_agg(x ORDER BY id) FROM wf.ws_parcels x) AS p, (SELECT count(*) FROM wf.ws_parcel_changes) AS c`)).rows);
    const before = await snapshot();
    const gets = ["/d/sales/courier", "/d/sales/courier?box=sent", "/d/sales/courier/send", `/d/sales/courier/send?file=${file}`, `/parcels/${parcel}`, `/parcels/${parcel}/download`, `/parcels/${parcel}/image`];
    const posts: Array<[string, Record<string, string>]> = [
      ["/d/sales/courier/file", { file, to: "hr", note: "" }], ["/d/sales/courier/request", { title: "t", to: "hr", note: "" }],
      [`/parcels/${parcel}/accept`, {}], [`/parcels/${parcel}/return`, { reason: "r" }], [`/parcels/${parcel}/withdraw`, {}], [`/parcels/changes/${step}/undo`, { parcel }],
    ];
    for (const who of [hana, bSid]) {
      for (const path of gets) {
        // bSid has sales and finance of their own company: their own pages, never acme's things.
        const r = await who.browser.get(path);
        if (who === bSid && !path.includes(file) && !path.includes(parcel)) expect(r.text).not.toContain("GUARDEDNOTE");
        else expect(r.status, `${who.email} ${path}`).toBe(404);
      }
      for (const [path, fields] of posts) {
        if (who === bSid && path.endsWith("/request")) continue;
        expect((await who.browser.act(path, fields)).status, `${who.email} ${path}`).toBe(404);
      }
    }
    // A file of another department cannot be slipped into a department's own send form.
    const hrFile = await addFile("HrOnly.txt", "x\n", hana, "hr");
    expect((await sam.browser.act("/d/sales/courier/file", { file: hrFile, to: "finance", note: "" })).status).toBe(404);
    expect((await a.browser.act("/d/sales/courier/file", { file: hrFile, to: "finance", note: "" })).status).toBe(404);

    const stranger = new Browser();
    for (const path of gets) expect((await stranger.get(path)).location, path).toBe("/login");
    for (const [path, fields] of posts) expect((await stranger.post(path, fields)).status, path).toBe(401);
    await db.pool.query(`UPDATE wf.ws_sessions SET created_at = now() - interval '9 hours' WHERE user_id = $1`, [hana.id]);
    expect((await hana.browser.get("/d/hr/courier")).location).toBe("/login");
    expect(await snapshot()).toBe(before);
  });

  it("no form of the Courier works without the form token, or from another site", async () => {
    const file = await addFile("Csrf.txt");
    const parcel = await sendFile(file);
    const other = await ask("x");
    await fay.browser.act(`/parcels/${other}/accept`);
    const step = (await steps(other))[0]!.id;
    const posts: Array<[Person, string, Record<string, string>]> = [
      [sam, "/d/sales/courier/file", { file, to: "finance", note: "" }], [sam, "/d/sales/courier/request", { title: "t", to: "finance", note: "" }],
      [fay, `/parcels/${parcel}/accept`, {}], [fay, `/parcels/${parcel}/return`, { reason: "r" }], [sam, `/parcels/${parcel}/withdraw`, {}], [fay, `/parcels/changes/${step}/undo`, { parcel: other }],
    ];
    const count = async () => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_parcel_changes`)).rows[0].n;
    const before = await count();
    for (const [who, path, fields] of posts) {
      expect((await who.browser.post(path, fields)).status, path).toBe(403);
      expect((await who.browser.post(path, { _csrf: "x".repeat(43), ...fields })).status, path).toBe(403);
      expect((await who.browser.post(path, { _csrf: await who.browser.csrf(), ...fields }, { origin: "https://evil.example" })).status, path).toBe(403);
    }
    expect(await count()).toBe(before);
    expect(printed.join("\n")).not.toMatch(/GUARDEDNOTE|made-up text/);
  });
});
