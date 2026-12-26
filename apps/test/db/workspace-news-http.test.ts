import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUSINESS_KINDS } from "../../../src/workspace/business-kinds.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { DEPARTMENTS } from "../../../src/workspace/guide-words.ts";
import { REFRESHES } from "../../../src/workspace/news-routes.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls, files } from "../../../test/db/workspace-helpers.ts";

/** What's new and the kind of business over HTTP (ADR-0075). Made-up data only. */
const PW = "a long test password";
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let server: WorkspaceServer;
let base: string;
let dir: string;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-news-"));
  createKeyFile(join(dir, "master.key"));
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key") });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

class Browser {
  readonly jar = new Map<string, string>();
  private async send(method: string, path: string, body?: string) {
    const res = await fetch(base + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  get = (path: string) => this.send("GET", path);
  async act(path: string, fields: Array<[string, string]> = []) {
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
    return this.send("POST", path, new URLSearchParams([["_csrf", csrf], ...fields]).toString());
  }
  async signIn(company: string, email: string) {
    const token = /name="form_token" value="([^"]+)"/.exec((await this.get("/login")).text)![1]!;
    expect((await this.send("POST", "/login", new URLSearchParams({ form_token: token, company, email, password: PW }).toString())).location).toBe("/");
  }
}
/** A company with an admin and one person of Sales, both signed in on the site. */
async function world(id: string) {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const hash = await hashPassword(PW);
  const invite = tokenHash(`boss-${id}`);
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", invite);
  await api.member("ws_invite_accept", invite, hash);
  const token = await api.signIn(id, `boss@${id}.test`);
  const theirs = tokenHash(`sam-${id}`);
  await api.member("ws_invite_user", token, `sam@${id}.test`, "Sam", ["sales"], false, theirs);
  await api.member("ws_invite_accept", theirs, hash);
  const samToken = await api.signIn(id, `sam@${id}.test`);
  const boss = new Browser(), sam = new Browser();
  await boss.signIn(id, `boss@${id}.test`);
  await sam.signIn(id, `sam@${id}.test`);
  const samId = (await api.member("ws_me", samToken)).userId as string;
  const tell = (kind: string, body: string) => db.pool.query(`SELECT wf._ws_notify($1, $2, $3)`, [samId, kind, body]);
  return { boss, sam, token, tell };
}
const bell = (text: string) => Number(/class="bell"[^>]*>.*?<span class="count">(\d+)/s.exec(text)?.[1] ?? 0);

describe("the bell and What's new", () => {
  it("counts on every page, lists with one link each, and ends by Mark as read", async () => {
    const w = await world("bell");
    expect(bell((await w.sam.get("/account")).text)).toBe(0);
    await files(api).add(w.token, "sales", "secret-name.txt");
    await w.tell("help_news", "made-up <b>news</b>");
    for (const path of ["/", "/account", "/guide", "/meet"]) expect(bell((await w.sam.get(path)).text), path).toBe(2);
    // No box above other pages; Home has the newest under "New for you".
    expect((await w.sam.get("/account")).text).not.toContain("made-up");
    const home = (await w.sam.get("/")).text;
    expect(home).toContain("New for you");
    expect(home).toContain("1 new file in Sales.");
    expect(home).toContain('<a href="/d/sales">See the files</a>');
    expect(home).not.toContain("http-equiv");

    const page = (await w.sam.get("/news")).text;
    expect(page).toContain("made-up &lt;b&gt;news&lt;/b&gt;");
    expect(page).not.toContain("secret-name");
    expect(page).toContain('<a href="/help">Open Get help</a>');
    const id = /action="\/notices\/(\d+)\/dismiss"/.exec(page)![1]!;
    expect((await w.boss.act(`/notices/${id}/dismiss`)).status).toBe(404);
    expect((await w.sam.act(`/notices/${id}/dismiss`, [["from", "news"]])).location).toBe("/news");
    expect(bell((await w.sam.get("/news")).text)).toBe(1);
    expect((await w.sam.act("/news/read-all")).location).toBe("/news");
    const after = (await w.sam.get("/news")).text;
    expect([bell(after), after.includes("Nothing new."), after.includes("<h2>Read</h2>")]).toEqual([0, true, true]);
  });

  it("opening the department ends the notice of its new files", async () => {
    const w = await world("opened");
    await files(api).add(w.token, "sales", "a.txt");
    expect(bell((await w.sam.get("/")).text)).toBe(1);
    await w.sam.get("/d/sales");
    expect(bell((await w.sam.get("/")).text)).toBe(0);
  });

  it("reads itself again only there, not for ever, and with no box to type in", async () => {
    const w = await world("fresh");
    const first = (await w.sam.get("/news")).text;
    expect(first).toContain('<meta http-equiv="refresh" content="60; url=/news?r&#61;1">');
    expect(first).not.toMatch(/type="text"|<textarea|type="password"/);
    expect((await w.sam.get(`/news?r=${REFRESHES}`)).text).not.toContain("http-equiv");
    expect((await w.sam.get("/news?r=https://evil.example")).text).not.toContain("http-equiv");
    for (const path of ["/", "/account", "/d/sales", "/help"]) expect((await w.sam.get(path)).text, path).not.toContain("http-equiv");
  });

  it("keeps what each person chose on My account", async () => {
    const w = await world("chose");
    await files(api).add(w.token, "sales", "a.txt");
    expect((await w.sam.get("/account")).text).toContain("What I hear of");
    expect((await w.sam.act("/news/choices", [["parcels", "yes"], ["work", "yes"]])).location).toBe("/account?saved=1");
    expect(bell((await w.sam.get("/news")).text)).toBe(0);
    expect((await w.sam.get("/account")).text).toContain('name="files" value="yes" >');
  });
});

const q = (text: string) => text.replaceAll("'", "&#39;").replaceAll("=", "&#61;");

describe("the kind of business", () => {
  it("is an admin's choice that changes the questions, and can be changed back", async () => {
    const w = await world("shopkind");
    expect((await w.sam.get("/business")).status).toBe(403);
    expect((await w.sam.act("/business", [["kind", "manufacturing"]])).status).toBe(403);
    expect((await w.boss.get("/")).text).toContain("What kind of business are you?");
    for (const kind of ["nope", "clinic", "restaurant"]) expect((await w.boss.act("/business", [["kind", kind]])).status, kind).toBe(400);
    expect((await w.boss.act("/business", [["kind", "distribution"]])).location).toBe("/business?saved=1");
    expect((await w.boss.get("/business")).text).toContain('value="distribution" required checked');

    const own = BUSINESS_KINDS.distribution!.departments.sales!;
    const meet = (await w.sam.get("/meet/sales")).text;
    for (const question of own) expect(meet).toContain(q(question));
    expect(meet).not.toContain(q(DEPARTMENTS.sales!.examples[0]));
    const box = (text: string) => /<textarea name="question"[^>]*>([^<]*)<\/textarea>/.exec(text)![1];
    expect(box((await w.sam.get("/d/sales/ask?try=2")).text)).toBe(q(own[1]));
    expect(box((await w.sam.get("/d/sales/ask?try=9")).text)).toBe("");
    expect((await w.sam.get("/d/sales/ask")).text).toContain(q(own[2]));

    const changes = (await w.boss.get("/changes")).text;
    expect(changes).toContain("Chose the kind of business");
    expect(changes).toContain("Distribution and wholesale");
    await w.boss.act(`/changes/${/action="\/changes\/(\d+)\/undo"/.exec(changes)![1]}/undo`);
    expect(box((await w.sam.get("/d/sales/ask?try=1")).text)).toBe(q(DEPARTMENTS.sales!.examples[0]));
  });

  it("shows Home the files to add first, ticked as departments get files, until put away", async () => {
    const w = await world("firstfiles");
    await w.boss.act("/business", [["kind", "manufacturing"]]);
    const start = async () => /<section class="start panel" aria-labelledby="first-files">.*?<\/section>/s.exec((await w.boss.get("/")).text)?.[0] ?? "";
    expect((await start()).match(/class="is-done"/g)).toBeNull();
    await files(api).add(w.token, "invoices", "receivables.txt");
    expect((await start()).match(/class="is-done"/g)).toHaveLength(1);
    expect((await w.sam.get("/")).text).not.toContain("Add these files first");
    for (const d of ["sales", "operations", "inventory", "procurement"]) await files(api).add(w.token, d, "x.txt");
    expect(await start()).toBe("");
    await w.boss.act("/business", [["kind", "construction"]]);
    expect(await start()).toContain("Add these files first");
    await w.boss.act("/business/hide");
    expect(await start()).toBe("");
  });

  it("opens without an error for a company with an older kind, and asks it to choose again", async () => {
    const w = await world("oldkind");
    await db.pool.query(`INSERT INTO wf.ws_business_kinds (company, kind, set_by) SELECT company, 'clinic', id FROM wf.ws_users WHERE company = 'oldkind' AND is_admin`);
    const home = (await w.boss.get("/")).text;
    expect(home).toContain("What kind of business are you?");
    expect(home).not.toContain("Add these files first");
    const page = await w.boss.get("/business");
    expect([page.status, page.text.includes("Clinic"), page.text.includes(" checked")]).toEqual([200, true, false]);
    const meet = await w.sam.get("/meet/sales");
    expect([meet.status, meet.text.includes(q(DEPARTMENTS.sales!.examples[0]))]).toEqual([200, true]);
    expect((await w.sam.get("/d/sales/ask?try=1")).status).toBe(200);
  });
});
