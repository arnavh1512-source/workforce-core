import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { PRACTICE } from "../../../src/workspace/practice.ts";
import { DEPARTMENTS, TOUR, TOUR_HELP } from "../../../src/workspace/guide-words.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig } from "../../../test/db/helpers.ts";

/** The tour, "Meet your departments", Try this, practice and "Getting started" over HTTP (ADR-0061). Made-up data only. */
const PW = "a long test password";
let w: RunnerWorld;
let server: WorkspaceServer;
let base: string;
let memberPool: pg.Pool;
beforeAll(async () => {
  w = await runnerWorld();
  memberPool = new pg.Pool({ ...adminConfig(), database: w.db.name, max: 4, options: "-c role=wf_member" });
  memberPool.on("error", () => {});
  server = new WorkspaceServer({ pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await memberPool?.end();
  await w?.close();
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
async function company(id: string) {
  await w.api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await w.api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  const boss = new Browser();
  await boss.accept(`${base}/invite/${token}`);
  await boss.signIn(id, `boss@${id}.test`);
  return boss;
}
async function staff(admin: Browser, id: string, name: string, departments: string[]) {
  const res = await admin.act("/people/invite", [["email", `${name}@${id}.test`], ["name", name], ...departments.map((d) => ["department", d] as [string, string])]);
  const b = new Browser();
  await b.accept(linkIn(res.text));
  await b.signIn(id, `${name}@${id}.test`);
  return b;
}
const card = (text: string) => /<div class="tour".*?<\/div><\/div>/s.exec(text)?.[0] ?? "";
const heading = (text: string) => /<h2>(.*?)<\/h2>/.exec(card(text))?.[1];
const from = (text: string) => /name="from" value="([a-z]+)"/.exec(card(text))![1]!;
const work = async () => {
  while (await w.runner().runOnce());
  for (let i = 0; i < 6; i++) await w.carry();
};

describe("the tour", () => {
  it("walks a new company's first admin over seven real pages and ends at the departments", async () => {
    const boss = await company("walk");
    let path = "/";
    const seen: string[] = [];
    for (let stop = 1; stop <= 7; stop++) {
      const page = await boss.get(path);
      expect(page.status, path).toBe(200);
      expect(card(page.text)).toContain(`Stop ${stop} of 7`);
      expect(card(page.text)).toContain("<svg");
      seen.push(heading(page.text)!);
      const next = await boss.act("/tour/next", [["from", from(page.text)]]);
      expect(next.status).toBe(303);
      path = next.location!;
    }
    expect(seen).toEqual([TOUR.home, TOUR.departments, TOUR.ask, TOUR.outcome, TOUR.people, TOUR.money, TOUR.stop].map((t) => t.title));
    expect(path).toBe("/meet?toured=1");
    expect((await boss.get(path)).text).toContain("That was the tour.");
    expect(card((await boss.get("/")).text)).toBe("");
  });

  it("can be left, picked up again, skipped and repeated, and a button pressed twice moves one stop", async () => {
    const boss = await company("resume");
    await boss.act("/tour/next", [["from", "home"]]);
    await boss.act("/tour/next", [["from", "home"]]);
    const home = (await boss.get("/")).text;
    expect(card(home)).toContain("Your tour is waiting at this stop:");
    expect(card(home)).toContain('href="/meet">Go on</a>');
    expect(card((await boss.get("/changes")).text)).toBe("");
    expect(card((await boss.get("/meet")).text)).toContain("Stop 2 of 7");
    await boss.act("/tour/skip");
    for (const p of ["/", "/meet"]) expect(card((await boss.get(p)).text)).toBe("");
    expect((await boss.get("/guide")).text).toContain("Show me around again");
    expect((await boss.act("/tour/restart")).location).toBe("/");
    expect(card((await boss.get("/")).text)).toContain("Stop 1 of 7");
  });

  it("shows a person only what they may open", async () => {
    const boss = await company("narrow");
    const hana = await staff(boss, "narrow", "hana", ["hr"]);
    let path = "/";
    const stops: string[] = [];
    for (let i = 0; i < 5; i++) {
      stops.push(path);
      const page = await hana.get(path);
      expect(card(page.text)).toContain(`Stop ${i + 1} of 5`);
      if (i === 4) expect(card(page.text)).toContain(TOUR_HELP.title);
      path = (await hana.act("/tour/next", [["from", from(page.text)]])).location!;
    }
    expect(stops).toEqual(["/", "/meet", "/d/hr/ask", "/outcome", "/help"]);
    const meet = (await hana.get("/meet")).text;
    const main = meet.slice(meet.indexOf('<main'), meet.indexOf('</main>'));
    expect([...main.matchAll(/href="\/meet\/([a-z_]+)"/g)].map((m) => m[1])).toEqual(["hr"]);
    for (const d of ["Finance", "Sales", "Invoices"]) expect(main).not.toContain(d);
    for (const slug of ["finance", "sales", "nope", "outcome"]) expect((await hana.get(`/meet/${slug}`)).status, slug).toBe(404);
    for (const p of ["/meet/finance/practice", "/practice/finance/remove"]) expect((await hana.act(p)).status, p).toBe(404);
    // Nothing on her Home is about the company as a whole.
    expect((await hana.get("/")).text).not.toContain("Getting started");
    expect((await hana.act("/checklist/hide")).status).toBe(403);
  });
});

describe("Meet your departments", () => {
  it("says for each department what is true, offers Try this everywhere, and practice where there is a practice task", async () => {
    const boss = await company("meet");
    for (const [slug, d] of Object.entries(DEPARTMENTS)) {
      const text = (await boss.get(`/meet/${slug}`)).text;
      expect(text).toContain(d.does.replaceAll("'", "&#39;").replaceAll('"', "&quot;"));
      for (const h of ["What it does for you", "Ask it anything in your own words", "What it needs", "What comes back, and where", "What it will never do"]) expect(text, `${slug}: ${h}`).toContain(h);
      expect([slug, text.includes(">Try this<"), text.includes("Do the practice task")]).toEqual([slug, true, Object.hasOwn(PRACTICE, slug)]);
      expect(text, slug).not.toMatch(/usual job|Planned|no agent/i);
    }
    // Looking at them is not opening them: nothing is written in Changes.
    expect(await w.rows(`SELECT action FROM wf.ws_changes WHERE company = 'meet' AND action = 'viewed_department'`)).toEqual([]);
  });

  it("Try this fills in Ask for work and sends nothing; only our own examples can be put there", async () => {
    const boss = await company("try");
    const page = (await boss.get("/d/sales/ask?try=1")).text;
    expect(page).toContain(`maxlength="2000">${DEPARTMENTS.sales!.examples[0]!.replaceAll("'", "&#39;")}</textarea>`);
    expect(page).toContain("Nothing has been asked yet.");
    // One box, whatever is in the address.
    const boxes = (text: string) => [...text.matchAll(/<textarea name="question"[^>]*>([^<]*)<\/textarea>/g)].map((m) => m[1]);
    for (const q of ["try=4", "try=0", "try=<b>", "question=hello"]) expect((await boss.get(`/d/sales/ask?${q}`)).text, q).not.toContain("hello");
    for (const q of ["try=4", "try=0", "try=<b>", "question=hello"]) expect(boxes((await boss.get(`/d/sales/ask?${q}`)).text), q).toEqual([""]);
    expect(boxes((await boss.get("/d/hr/ask?try=1")).text)).toEqual([DEPARTMENTS.hr!.examples[0]]);
    expect(await w.rows(`SELECT 1 FROM wf.ws_asks WHERE company = 'try'`)).toEqual([]);
  });

  it("a practice task is seen as a marked result within a round, with no key, and goes with one press", async () => {
    const boss = await company("first");
    const res = await boss.act("/meet/reports/practice");
    expect(res.location).toBe("/d/reports/ask");
    expect((await boss.get("/d/reports/ask")).text).toContain(">Practice</span>");
    expect((await boss.act("/meet/reports/practice")).status).toBe(409);
    await work();
    const list = (await boss.get("/outcome")).text;
    expect(list).toContain(">Practice</span>");
    const id = /\/outcome\/results\/([0-9a-f-]{36})/.exec(list)![1]!;
    const result = (await boss.get(`/outcome/results/${id}`)).text;
    for (const part of ["Practice on made-up data.", "Test result made without real AI", 'action="/practice/reports/remove"', ">Accept</button>"]) expect(result, part).toContain(part);
    for (const part of ["Save to Reports files", "Send with the Courier", "Ask about it"]) expect(result, part).not.toContain(part);
    expect((await boss.act(`/outcome/results/${id}/keep`, [["format", "docx"], ["then", "save"]])).status).toBe(409);
    expect(await w.rows(`SELECT 1 FROM wf.ws_files WHERE company = 'first'`)).toEqual([]);
    expect((await boss.act(`/outcome/results/${id}/ask`, [["question", "why"]])).status).toBe(409);
    expect((await boss.act(`/outcome/results/${id}/accept`)).status).toBe(303);
    expect((await boss.act("/practice/reports/remove")).location).toBe("/meet/reports");
    expect((await boss.get(`/outcome/results/${id}`)).status).toBe(404);
    expect((await boss.get("/outcome")).text).not.toContain("Practice:");
    expect((await boss.act("/practice/reports/remove")).status).toBe(409);
    expect((await boss.get("/meet/reports")).text).toContain("Do the practice task");
  });
});

describe("Getting started", () => {
  it("is on the admin's Home until done or hidden", async () => {
    const boss = await company("list");
    const home = (await boss.get("/")).text;
    for (const item of ["Invite your people", "Add your AI key", "Add your files", "Ask for your first piece of work", "Decide on your first result"]) expect(home).toContain(item);
    expect(home.match(/\(to do\)/g)).toHaveLength(5);
    await staff(boss, "list", "sam", ["sales"]);
    expect((await boss.get("/")).text.match(/\(to do\)/g)).toHaveLength(4);
    expect((await boss.act("/checklist/hide")).location).toBe("/");
    expect((await boss.get("/")).text).not.toContain("Getting started");
  });
});
