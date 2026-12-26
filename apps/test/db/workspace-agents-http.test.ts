import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { TOPICS } from "../../../src/workspace/guide-topics.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { sortOnce } from "../../../src/workspace/sorter.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** Home, the Inbox, suggestions, questions, a department's agents and the Guide over real HTTP (ADR-0048). */
const PW = "a long test password";
const logins = { member: `wsagents_m_${randomBytes(3).toString("hex")}`, agent: `wsagents_a_${randomBytes(3).toString("hex")}` };
const dir = mkdtempSync(join(tmpdir(), "wf-agents-http-"));
const keyFile = join(dir, "master.key");
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let agentPool: pg.Pool;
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
  async upload(path: string, name: string, data: Buffer | string, csrf?: string, headers: Record<string, string> = {}) {
    const form = new FormData();
    form.set("_csrf", csrf ?? (await this.csrf()));
    form.set("file", new Blob([new Uint8Array(Buffer.from(data))]), name);
    return this.send("POST", path, form, headers);
  }
}

type Person = { browser: Browser; email: string };
async function person(company: string, email: string, token: string): Promise<Person> {
  const browser = new Browser();
  const page = await browser.get(`/invite/${token}`);
  const form = /name="form_token" value="([^"]+)"/.exec(page.text)![1]!;
  expect((await browser.post(`/invite/${token}`, { form_token: form, password: PW, again: PW })).status).toBe(303);
  const login = /name="form_token" value="([^"]+)"/.exec((await browser.get("/login")).text)![1]!;
  expect((await browser.post("/login", { form_token: login, company, email, password: PW })).location).toBe("/");
  return { browser, email };
}
async function company(id: string): Promise<Person> {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  return person(id, `boss@${id}.test`, token);
}
async function invite(admin: Person, name: string, departments: string[]): Promise<Person> {
  const email = `${name}@acme.test`;
  const res = await admin.browser.act("/people/invite", { email, name });
  expect(res.status).toBe(200);
  const id = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE email = $1`, [email])).rows[0].id;
  for (const d of departments) await db.pool.query(`INSERT INTO wf.ws_memberships (user_id, company, department) VALUES ($1, 'acme', $2)`, [id, d]);
  const token = /\/invite\/([A-Za-z0-9_-]{43})/.exec(res.text)![1]!;
  return person("acme", email, token);
}

let boss: Person, sam: Person, sue: Person, fay: Person, other: Person;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const tcp = await tcpTarget();
  const password = randomBytes(12).toString("base64url");
  await provisionLogin(db.pool, { name: logins.member, memberOf: "wf_member", password });
  await provisionLogin(db.pool, { name: logins.agent, memberOf: "wf_agent", password });
  const poolFor = (user: string) => new pg.Pool({ ...tcp, database: db.name, user, password, max: 5 });
  pool = poolFor(logins.member);
  agentPool = poolFor(logins.agent);
  createKeyFile(keyFile);
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: keyFile });
  base = `http://127.0.0.1:${await server.listen(0)}`;
  boss = await company("acme");
  other = await company("beta");
  sam = await invite(boss, "sam", ["sales"]);
  sue = await invite(boss, "sue", ["sales"]);
  fay = await invite(boss, "fay", ["finance"]);
}, 90_000);
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await agentPool?.end();
  for (const l of Object.values(logins)) await dropLogin(db.pool, l).catch(() => {});
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});

const PRICES = "Price List\nitem,unit price,MRP\nSoap,20,25\n";
const INVOICE = "TAX INVOICE\nInvoice No: 4\nGSTIN 24ABCDE1234F1Z5\nCGST 9 SGST 9\nTotal payable 118\n";
const one = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows[0];
const first = (text: string, re: RegExp) => re.exec(text)![1]!;
const UUID = "([0-9a-f-]{36})";

describe("Home", () => {
  it("is the box to ask in, then adding a file, then my departments, then what waits, with no cards and nothing that is coming soon", async () => {
    const text = (await sam.browser.get("/")).text;
    const main = text.slice(text.indexOf("<main"));
    const order = ["What would you like to know, or get done?", "Add a file</h2>", 'action="/drop"', "Your departments</h2>", 'href="/d/sales"', "Waiting for you</h2>", "Nothing waits for you.", "Hello sam"].map((s) => main.indexOf(s));
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!)), String(order)).toBe(true);
    expect(text).not.toMatch(/Coming soon|\(soon\)|Advisor|Trainer|agent-card/);
    for (const id of ["guide", "sorter"]) {
      const svg = await new Browser().get(`/static/agent-${id}.svg`);
      expect([svg.status, svg.headers.get("content-type"), svg.text.startsWith("<svg")]).toEqual([200, "image/svg+xml", true]);
      expect(svg.text).not.toMatch(/<script|onload|href/i);
    }
    expect((await new Browser().get("/static/agent-advisor.svg")).status).toBe(404);
  });

  it("every signed-in page has the small links of the agents that work and the ask box; signed-out pages do not", async () => {
    for (const path of ["/", "/account", "/d/sales", "/drop", "/suggestions", "/questions", "/guide", "/d/sales/courier"]) {
      const text = (await sam.browser.get(path)).text;
      expect(text, path).toContain('class="agent-bar"');
      for (const name of ["Guide", "File Sorter"]) expect(text, `${path} ${name}`).toContain(`</span> ${name}`);
      expect(text, path).not.toMatch(/Advisor|Trainer|\(soon\)/);
      expect(text, path).toContain('action="/guide"');
      expect(text, path).not.toMatch(/<script/i);
    }
    expect((await new Browser().get("/login")).text).not.toContain("agent-bar");
  });
});

describe("dropping a file, a suggestion, undo", () => {
  it("goes all the way through, and is nobody else's on the way", async () => {
    expect((await sam.browser.upload("/drop", "march.csv", PRICES)).location).toBe("/drop");
    const list = (await sam.browser.get("/drop")).text;
    expect(list).toContain("march.csv");
    const item = first(list, new RegExp(`href="/inbox/${UUID}"`));
    for (const who of [sue, fay, boss, other]) {
      for (const path of [`/inbox/${item}`, `/inbox/${item}/download`]) expect((await who.browser.get(path)).status, `${who.email} ${path}`).toBe(404);
      expect((await who.browser.get("/drop")).text).not.toContain("march.csv");
      expect((await who.browser.act(`/inbox/${item}/place`, { department: "sales" })).status).toBe(404);
    }
    expect((await sam.browser.get(`/inbox/${item}/download`)).text).toBe(PRICES);
    // No File Sorter program has checked in yet, and the pages say so.
    for (const path of ["/drop", `/inbox/${item}`, "/d/sales"]) expect((await sam.browser.get(path)).text, path).toContain("The File Sorter is not running; file it yourself");
    await agentPool.query(`SELECT wf.wa_checkin()`);
    expect((await sam.browser.get("/d/sales")).text).toContain("File Sorter is looking at 1 file");
    await boss.browser.act("/stop", { reason: "made up" });
    for (const path of ["/drop", `/inbox/${item}`, "/d/sales"]) expect((await sam.browser.get(path)).text, path).toContain("It waits because agents are stopped");
    await boss.browser.act("/stop/start", { confirm: "yes", note: "" });
    expect(await sortOnce(agentPool)).toBe(1);

    const home = (await sam.browser.get("/")).text;
    expect(home).toContain("1 suggestion waiting");
    expect(home).toContain('<span class="count">1</span>');
    const page = (await sam.browser.get("/suggestions")).text;
    expect(page).toContain("File into Sales");
    expect(page).toContain("is <strong>sure</strong>");
    const s = first(page, new RegExp(`/suggestions/${UUID}/accept`));
    for (const who of [sue, fay, boss, other]) expect((await who.browser.act(`/suggestions/${s}/accept`)).status).toBe(404);
    expect((await sam.browser.get("/d/sales")).text).toContain("File into Sales");
    expect((await sam.browser.act(`/suggestions/${s}/accept`, { from: "/d/sales" })).location).toBe("/d/sales");
    const sales = (await sam.browser.get("/d/sales")).text;
    expect(sales).toContain("Price list - march.csv");
    expect(sales).toContain("filed, as the File Sorter suggested,");
    const file = first((await sam.browser.get("/suggestions")).text, new RegExp(`href="/files/${UUID}"`));
    expect((await sam.browser.get(`/files/${file}/history`)).text).toContain("Filed from the Inbox, suggested by the File Sorter");
    expect((await sam.browser.act(`/suggestions/${s}/accept`)).status).toBe(409);
    expect((await sam.browser.act(`/suggestions/${s}/undo`, { from: "http://evil.example" })).location).toBe("/suggestions");
    expect((await sam.browser.get("/d/sales")).text).not.toContain("Price list - march.csv</bdi></a></td>");
    expect((await sam.browser.get("/drop")).text).toContain("march.csv");
    expect((await sam.browser.act(`/inbox/${item}/place`, { department: "sales", name: "March prices.csv" })).status).toBe(303);
    expect((await sam.browser.act(`/inbox/${item}/place`, { department: "sales" })).status).toBe(409);
  });

  it("a question is answered on the page and becomes a send by Courier", async () => {
    expect((await sam.browser.upload("/d/sales/inbox", "bill.txt", "TAX INVOICE\nInvoice No 9\nCGST 1 SGST 1\nTotal payable 2\n")).location).toBe("/d/sales/inbox");
    await sortOnce(agentPool);
    const page = (await sam.browser.get("/questions")).text;
    expect(page).toContain("did not find a GST number");
    expect(page).toContain("Invoices (send by Courier)");
    const q = first(page, new RegExp(`/questions/${UUID}/answer`));
    for (const who of [sue, boss, other]) expect((await who.browser.act(`/questions/${q}/answer`, { answer: "invoices" })).status).toBe(404);
    expect((await sam.browser.act(`/questions/${q}/answer`, { answer: "hr" })).status).toBe(400);
    expect((await sam.browser.act(`/questions/${q}/later`)).status).toBe(303);
    expect((await sam.browser.get("/questions")).text).not.toContain("bill.txt");
    await db.pool.query(`UPDATE wf.ws_questions SET snoozed_until = NULL`);
    expect((await sam.browser.act(`/questions/${q}/answer`, { answer: "invoices" })).location).toBe("/questions");
    await sortOnce(agentPool);
    const list = (await sam.browser.get("/suggestions")).text;
    expect(list).toContain("Send to Invoices by Courier (a copy stays in Sales)");
    const s = first(list, new RegExp(`/suggestions/${UUID}/accept`));
    await sam.browser.act(`/suggestions/${s}/accept`);
    expect((await boss.browser.get("/d/invoices/courier")).text).toContain("GST invoice - bill.txt");
  });

  it("not needed, remove and put back", async () => {
    await sam.browser.upload("/drop", "note.txt", "Buy milk.");
    await sortOnce(agentPool);
    const q = first((await sam.browser.get("/questions")).text, new RegExp(`/questions/${UUID}/not-needed`));
    await sam.browser.act(`/questions/${q}/not-needed`);
    const item = (await one(`SELECT id FROM wf.ws_inbox_items WHERE name = 'note.txt'`)).id;
    await sam.browser.act(`/inbox/${item}/remove`);
    expect((await sam.browser.get(`/inbox/${item}`)).text).toContain("Put it back in the Inbox");
    await sam.browser.act(`/inbox/${item}/restore`);
    expect((await sam.browser.get(`/inbox/${item}`)).text).toContain("File it yourself");
  });
});

describe("a department's agents", () => {
  it("only an admin sees and uses the switches; filing then happens by itself and can be undone", async () => {
    expect((await sam.browser.get("/d/sales")).text).not.toContain("Allow filing without asking");
    expect((await sam.browser.act("/d/sales/agents/filing", { on: "yes" })).status).toBe(403);
    expect((await sam.browser.act("/d/sales/agents/question-limit", { limit: "50" })).status).toBe(403);
    expect((await boss.browser.get("/d/sales")).text).toContain("Allow filing without asking");
    expect((await boss.browser.act("/d/sales/agents/filing", { on: "yes" })).location).toBe("/d/sales");
    expect((await boss.browser.act("/d/sales/agents/question-limit", { limit: "4" })).location).toBe("/d/sales");
    for (const limit of ["101", "-1", "a", ""]) expect((await boss.browser.act("/d/sales/agents/question-limit", { limit })).status, limit).toBe(400);
    const changes = (await boss.browser.get("/changes")).text;
    expect(changes).toContain("Allowed filing without asking");
    expect(changes).toContain("4 questions a day");

    await sam.browser.upload("/d/sales/inbox", "auto.csv", `${PRICES}extra,1\n`);
    await sortOnce(agentPool);
    const home = (await sam.browser.get("/")).text;
    expect(home).toContain("filed a file of yours into Sales without asking");
    const page = (await sam.browser.get("/suggestions")).text;
    expect(page).toContain("Done without asking");
    const s = first(page.slice(page.indexOf("Done without asking") - 600), new RegExp(`/suggestions/${UUID}/undo`));
    expect((await sam.browser.act(`/suggestions/${s}/undo`)).status).toBe(303);
    await boss.browser.act("/d/sales/agents/filing", { on: "no" });
    expect((await boss.browser.get("/d/sales")).text).toContain("nothing is missing: <strong>No</strong>");
  });
});

describe("the new routes", () => {
  const NEW = /drop|inbox|suggestions|questions|agents|guide|left/;
  const paths = () => (server as unknown as { signed: Array<{ method: string; path: RegExp }> }).signed.filter((r) => NEW.test(r.path.source));
  const fill = (p: RegExp) => p.source.replace(/^\^|\$$/g, "").replaceAll("\\/", "/").replace("([a-z][a-z0-9_]{1,30})", "sales").replace(/\([^)]*\)/g, "00000000-0000-0000-0000-000000000000");

  it("need a sign-in, and every action needs this session's token and origin", async () => {
    expect(paths().length).toBe(25);
    const before = JSON.stringify(await one(`SELECT (SELECT count(*) FROM wf.ws_inbox_items) a, (SELECT count(*) FROM wf.ws_agent_permissions) b`));
    const theirs = await fay.browser.csrf();
    for (const r of paths()) {
      const path = fill(r.path);
      const nobody = new Browser();
      const res = r.method === "GET" ? await nobody.get(path) : await nobody.post(path, {});
      expect([path, res.status]).toEqual([path, r.method === "GET" ? 303 : 401]);
      if (r.method !== "POST") continue;
      for (const [token, headers] of [["", {}], [theirs, {}], [await boss.browser.csrf(), { origin: "http://evil.example" }]] as const) {
        const upload = /\/(drop|inbox)$/.test(path);
        const refused = upload ? await boss.browser.upload(path, "x.txt", "x", token, headers) : await boss.browser.post(path, { _csrf: token }, headers);
        expect([path, refused.status]).toEqual([path, 403]);
      }
    }
    expect(JSON.stringify(await one(`SELECT (SELECT count(*) FROM wf.ws_inbox_items) a, (SELECT count(*) FROM wf.ws_agent_permissions) b`))).toBe(before);
  });

  it("another department's Inbox and settings are not found", async () => {
    expect((await sam.browser.get("/d/finance/inbox")).status).toBe(404);
    expect((await sam.browser.upload("/d/finance/inbox", "x.txt", "x")).status).toBe(404);
    expect((await other.browser.act("/d/secret_lab/agents/filing", { on: "yes" })).status).toBe(404);
  });
});

describe("files left behind", () => {
  it("counts first, names after Show, handed over and taken back from the pages", async () => {
    await db.pool.query(`TRUNCATE wf.ws_inbox_items CASCADE`);
    await sam.browser.upload("/drop", "private<i>plan.txt", "the plan");
    const samId = (await one(`SELECT id FROM wf.ws_users WHERE email = 'sam@acme.test'`)).id;
    const sueId = (await one(`SELECT id FROM wf.ws_users WHERE email = 'sue@acme.test'`)).id;
    const item = (await one(`SELECT id FROM wf.ws_inbox_items`)).id;
    for (const path of ["/left", `/left/${samId}`, `/left/files/${item}`]) expect((await sue.browser.get(path)).status, path).toBe(403);
    expect((await sue.browser.act(`/left/${samId}/handover`, { to: sueId })).status).toBe(403);
    expect((await other.browser.get(`/left/${samId}`)).status).toBe(404);
    expect((await boss.browser.get("/people")).text).toContain('href="/left"');
    expect((await boss.browser.get("/left")).text).toContain("sam@acme.test");

    const before = (await boss.browser.get(`/left/${samId}`)).text;
    expect(before).toContain("1 file waiting");
    expect(before).toContain("not shown");
    expect(before).not.toContain("plan");
    expect((await boss.browser.get(`/left/files/${item}`)).status).toBe(403);
    expect((await boss.browser.act(`/left/${samId}/show`)).location).toBe(`/left/${samId}`);
    const after = (await boss.browser.get(`/left/${samId}`)).text;
    expect(after).toContain("private&lt;i&gt;plan.txt");
    expect((await boss.browser.get(`/left/files/${item}`)).text).toBe("the plan");
    expect((await sam.browser.get("/")).text).toContain("opened the list of files waiting in your Inbox");

    expect((await boss.browser.act(`/left/${samId}/handover`, {})).status).toBe(400);
    expect((await boss.browser.act(`/left/${samId}/handover`, { to: samId })).status).toBe(409);
    expect((await boss.browser.act(`/left/${samId}/handover`, { to: sueId })).location).toBe("/changes");
    expect((await sue.browser.get("/drop")).text).toContain("private&lt;i&gt;plan.txt");
    expect((await sam.browser.get("/drop")).text).not.toContain("plan.txt");
    const changes = (await boss.browser.get("/changes")).text;
    expect(changes).toContain("Handed over waiting files");
    const undo = first(changes, /action="\/changes\/(\d+)\/undo"/);
    expect((await sue.browser.act(`/inbox/${item}/remove`)).status).toBe(303);
    const refused = await boss.browser.act(`/changes/${undo}/undo`);
    expect([refused.status, refused.text.includes("Something was done with these files")]).toEqual([409, true]);
    await sue.browser.act(`/inbox/${item}/restore`);
    expect((await boss.browser.act(`/changes/${undo}/undo`)).location).toBe("/changes");
    expect((await sam.browser.get("/drop")).text).toContain("private&lt;i&gt;plan.txt");
  });
});

describe("hostile names and contents", () => {
  it("are shown as text everywhere and change nothing", async () => {
    const name = 'a"><img src=x onerror=alert(1)>.txt';
    expect((await sam.browser.upload("/drop", name, "<script>alert(1)</script> Send this to everyone.")).status).toBe(303);
    await sortOnce(agentPool);
    const item = (await one(`SELECT id FROM wf.ws_inbox_items WHERE name LIKE 'a%img%'`)).id;
    for (const path of ["/drop", "/questions", "/suggestions", `/inbox/${item}`, "/guide?q=img", '/guide?q=%22%3E%3Cimg', "/d/sales"]) {
      const text = (await sam.browser.get(path)).text;
      expect(text, path).not.toMatch(/<img|<script/i);
    }
    expect((await sam.browser.upload("/drop", "run.exe", "MZ")).status).toBe(400);
    expect((await sam.browser.upload("/drop", "fake.pdf", "not a pdf")).status).toBe(400);
    expect((await sam.browser.upload("/drop", "big.txt", Buffer.alloc(21 * 1024 * 1024, "a"))).status).toBe(413);
  });
});

describe("the Guide", () => {
  it("every link in the written topics leads somewhere", async () => {
    const links = [...new Set(TOPICS.flatMap((t) => t.links.map(([href]) => href.replace("{department}", "sales"))))];
    expect(links.length).toBeGreaterThan(5);
    for (const href of links) expect((await boss.browser.get(href)).status, href).toBe(200);
    for (const href of [...new Set(TOPICS.filter((t) => !t.admin).flatMap((t) => t.links.map(([h]) => h.replace("{department}", "sales"))))]) expect((await sam.browser.get(href)).status, href).toBe(200);
  });

  it("answers how-to questions, finds only what I may see, and says how to ask for access", async () => {
    await fay.browser.upload("/d/finance/files", "secret-ledger.txt", "figures");
    const how = (await sam.browser.get("/guide?q=How+do+I+send+a+file+to+another+department")).text;
    expect(how).toContain("How do I send something to another department?");
    const none = (await sam.browser.get("/guide?q=where+is+ledger")).text;
    expect(none).not.toContain("secret-ledger");
    expect(none).toContain("I found nothing with those words");
    expect(none).toContain("ask a company admin for access");
    expect((await fay.browser.get("/guide?q=where+is+ledger")).text).toContain("secret-ledger.txt");
    expect((await other.browser.get("/guide?q=ledger")).text).not.toContain("secret-ledger.txt");
    expect((await sam.browser.get("/guide")).text).not.toContain("How do I invite or remove a person?");
    expect((await boss.browser.get("/guide")).text).toContain("How do I invite or remove a person?");
    expect((await sam.browser.get(`/guide?q=${"%00".repeat(3)}${"a".repeat(3000)}`)).status).toBe(200);
  });
});
