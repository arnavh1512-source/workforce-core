import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { mochiPage } from "../../../src/workspace/look/mochi.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { makers } from "../../../test/db/outcome-helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** Seasons, festivals and small fun over HTTP (ADR-0082). Made-up data only; the clock is the test's own. */
const PW = "a long test password";
const clock = { at: new Date("2027-01-05T10:00:00+05:30") };
const on = (time: string) => (clock.at = new Date(`${time}+05:30`));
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
  dir = await mkdtemp(join(tmpdir(), "wf-look-"));
  createKeyFile(join(dir, "master.key"));
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key"), now: () => clock.at });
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
    return { status: res.status, text: await res.text(), location: res.headers.get("location"), type: res.headers.get("content-type") };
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
async function world(id: string) {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const hash = await hashPassword(PW);
  const invite = tokenHash(`boss-${id}`);
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Meera Shah", invite);
  await api.member("ws_invite_accept", invite, hash);
  const token = await api.signIn(id, `boss@${id}.test`);
  const theirs = tokenHash(`sam-${id}`);
  await api.member("ws_invite_user", token, `sam@${id}.test`, "Sam", ["sales"], false, theirs);
  await api.member("ws_invite_accept", theirs, hash);
  const boss = new Browser(), sam = new Browser();
  await boss.signIn(id, `boss@${id}.test`);
  await sam.signIn(id, `sam@${id}.test`);
  return { boss, sam, token };
}
/** Everything that only a dressed page holds. */
const PLAYFUL = /season-[a-z]+\.css|season-art|class="mochi"|class="fold break"|class="greeting"|class="done-moment"|class="app (fun|quiet)/;
const bodyClass = (text: string) => /<body class="([^"]*)"/.exec(text)![1]!;

describe("Home", () => {
  it("has the season's street, one greeting a day, and the break folded away", async () => {
    const w = await world("home");
    on("2027-01-05T10:00:00");
    const first = (await w.sam.get("/")).text;
    expect(bodyClass(first)).toBe("app fun");
    expect(first).toContain('<link rel="stylesheet" href="/static/season-winter.css">');
    expect(first).toContain('data-theme="winter"');
    expect(first).toContain("A cold morning. Here is what waits for you.");
    expect(first).toContain('<details class="fold break"><summary>Take a break');
    expect(first).not.toContain('data-night="yes"');
    expect((await w.sam.get("/")).text).not.toContain('class="greeting"');
    on("2027-01-06T20:00:00");
    const next = (await w.sam.get("/")).text;
    expect(next).toContain('class="greeting"');
    expect(next).toContain('data-night="yes"');
    on("2027-10-29T10:00:00");
    const diwali = (await w.boss.get("/")).text;
    expect(diwali).toContain("Happy Diwali, Meera.");
    expect(diwali).toContain("season-diwali.css");
  });

  it("serves each theme's stylesheet and pictures, to anybody", async () => {
    const who = new Browser();
    for (const [path, type] of [["/static/season-holi.css", "text/css"], ["/static/scene-holi.svg", "image/svg+xml"], ["/static/mark-holi.svg", "image/svg+xml"]]) {
      const res = await who.get(path!);
      expect([res.status, res.type?.startsWith(type!)], path).toEqual([200, true]);
    }
    expect((await who.get("/static/season-nothing.css")).status).toBe(404);
  });

  it("takes the date only from the server: nothing in the address changes it", async () => {
    const w = await world("address");
    on("2027-01-05T10:00:00");
    const res = (await w.sam.get("/?now=2027-10-29&date=2027-10-29&theme=diwali")).text;
    expect(res).toContain("season-winter.css");
    expect(res).not.toContain("diwali");
  });

  it("leaves the sign-in page undressed, and a refused sign-in too", async () => {
    on("2027-03-22T10:00:00");
    const who = new Browser();
    const page = (await who.get("/login")).text;
    // since the public site's look reached the door (ADR-0086), the sign-in page wears no season, festival day or not
    expect(page).not.toMatch(PLAYFUL);
    const token = /name="form_token" value="([^"]+)"/.exec(page)![1]!;
    const wrong = await (who as unknown as { send(m: string, p: string, b: string): Promise<{ status: number; text: string }> }).send("POST", "/login", new URLSearchParams({ form_token: token, company: "home", email: "x@y.test", password: PW }).toString());
    expect(wrong.status).toBe(401);
    expect(wrong.text).not.toMatch(PLAYFUL);
  });
});

describe("where nothing playful shows", () => {
  it("pages of security, money, stopping and help, errors and unknown pages", async () => {
    const w = await world("plain");
    on("2027-10-29T10:00:00"); // a festival: the most there could be
    for (const path of ["/account", "/stop", "/help", "/ai-money", "/ai-key", "/worth", "/devices", "/sign-in-rules", "/people", "/left", "/changes", "/maker", "/d/sales/tools", "/d/sales/free-tools", "/no-such-page", "/d/nope", "/outcome/results/00000000-0000-4000-8000-000000000000"]) {
      expect((await w.boss.get(path)).text, path).not.toMatch(PLAYFUL);
    }
  });

  it("none at all while agents are stopped, or beside a warning about the account", async () => {
    const w = await world("stopped");
    on("2027-10-29T10:00:00");
    await api.member("ws_stop", w.token, "made-up reason");
    for (const path of ["/", "/outcome", "/news"]) expect((await w.boss.get(path)).text, path).not.toMatch(PLAYFUL);
    const x = await world("warned");
    const id = (await api.member("ws_me", await api.signIn("warned", "sam@warned.test"))).userId;
    await db.pool.query(`SELECT wf._ws_notify($1, 'password_reset', 'made-up warning', true)`, [id]);
    expect((await x.sam.get("/")).text).not.toMatch(PLAYFUL);
  });
});

describe("the calm switch", () => {
  it("per person, from the company's starting choice", async () => {
    const w = await world("calm");
    on("2027-10-29T10:00:00");
    expect((await w.sam.get("/account")).text).toContain("Seasons and small fun");
    expect((await w.sam.get("/account")).text).not.toContain("Starting choice for the company");
    expect((await w.sam.act("/look/company", [["choice", "off"]])).status).toBe(403);
    expect((await w.boss.act("/look/company", [["choice", "quiet"]])).location).toBe("/account?saved=1");
    const quiet = (await w.sam.get("/")).text;
    expect(bodyClass(quiet)).toBe("app quiet");
    expect(quiet).toContain('class="town-strip season-art"');
    expect(quiet).not.toMatch(/class="mochi"|class="fold break"|class="greeting"/);
    expect((await w.sam.act("/look", [["choice", "off"]])).location).toBe("/account?saved=1");
    expect((await w.sam.get("/")).text).not.toMatch(PLAYFUL);
    expect((await w.boss.get("/")).text).toMatch(PLAYFUL);
    expect((await w.sam.act("/look", [["choice", "on"]])).status).toBe(303);
    expect((await w.sam.get("/")).text).toContain('class="fold break"');
    expect((await w.sam.act("/look", [["choice", "loud"]])).status).toBe(400);
  });
});

describe("small things", () => {
  it("Mochi is on the day's one page and no other", async () => {
    const w = await world("mochi");
    const pages = ["/", "/outcome", "/news", "/guide", "/meet", "/drop", "/suggestions", "/questions", "/feedback"];
    for (const date of ["2027-01-05", "2027-01-06", "2027-01-09"]) {
      on(`${date}T10:00:00`);
      const found: string[] = [];
      for (const p of pages) if ((await w.sam.get(p)).text.includes('class="mochi"')) found.push(p);
      expect(found, date).toEqual([mochiPage(date)]);
    }
  });

  it("says done once after accepting, and lights the lamp while an agent works", async () => {
    const w = await world("done");
    on("2027-10-29T10:00:00");
    const out = makers(db.pool);
    await out.draft("done");
    await out.dash.run();
    const result = (await db.pool.query(`SELECT id FROM wf.ws_results WHERE company = 'done' LIMIT 1`)).rows[0].id;
    const at = `/outcome/results/${result}`;
    expect((await w.boss.get(at)).text).not.toContain('class="done-moment"');
    expect((await w.boss.act(`${at}/accept`)).location).toBe(at);
    const seen = (await w.boss.get(at)).text;
    expect(seen).toContain('<div class="done-moment" role="status">');
    expect(seen).toContain("/static/mark-diwali.svg");
    expect((await w.boss.get(at)).text).not.toContain('class="done-moment"');

    expect((await w.sam.get("/d/sales")).text).not.toContain('class="at-work"');
    await db.pool.query(`INSERT INTO wf.ws_asks (company, department, asked_by, question, state, lease_until)
      SELECT company, 'sales', id, 'made-up', 'working', clock_timestamp() + interval '1 hour' FROM wf.ws_users WHERE email = 'sam@done.test'`);
    const page = (await w.sam.get("/d/sales")).text;
    expect(bodyClass(page)).toContain("lamp-sales");
    expect(page).toContain("Your Sales agent is working.");
  });
});
