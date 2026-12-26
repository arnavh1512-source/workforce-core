import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { BUSINESS_KINDS } from "../../../src/workspace/business-kinds.ts";
import { DEPARTMENTS } from "../../../src/workspace/guide-words.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig } from "../../../test/db/helpers.ts";

/** The easy start over HTTP (ADR-0094): one step at a time, questions from the files, what to ask next. Made-up data only. */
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
  /** A file dropped in the first upload form of a page. */
  async upload(path: string, name: string, data: string) {
    const form = new FormData();
    form.set("_csrf", await this.csrf());
    form.set("file", new Blob([data]), name);
    const res = await fetch(this.base + path, { method: "POST", redirect: "manual", body: form, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    return { status: res.status, location: res.headers.get("location") };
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
/** A kind every version of the list has. */
const KIND = BUSINESS_KINDS.other!;
const work = async () => {
  while (await w.runner().runOnce());
  for (let i = 0; i < 6; i++) await w.carry();
};
const step = (text: string) => /<section class="panel first-day".*?<\/section>/s.exec(text)?.[0] ?? "";
const rail = (text: string) => /<header class="rail">.*?<\/header>/s.exec(text)![0];
const front = (text: string) => [...rail(text).split("<details")[0]!.matchAll(/href="\/d\/([a-z_]+)"/g)].map((m) => m[1]);
const ORDERS = `Date,Order,Customer,Product,Amount\n${["2026-09", "2026-10", "2026-11"].flatMap((m) => ["01", "15", "30"].map((d, i) => `${m}-${d},${m}${d},Ravi ${i},Tea ${i},${100 + i}`)).join("\n")}\n`;

describe("a company's first day", () => {
  it("goes one step at a time: the business, one file, one question, the answer", async () => {
    const boss = await company("day");
    let home = (await boss.get("/")).text;
    expect(step(home)).toContain("Step 1 of 3");
    expect(front(home)).toEqual([]);
    expect(rail(home)).toContain("All departments");
    // The first step stands alone: the rest of the desk is folded away.
    expect(home.indexOf("Everything else on your desk")).toBeLessThan(home.indexOf("Ask Ambrose anything"));

    expect((await boss.act("/business", [["kind", "other"], ["then", "start"]])).location).toBe("/");
    home = (await boss.get("/")).text;
    expect(step(home)).toContain(`Add one file: ${KIND.files[0].name}`);
    expect(front(home).sort()).toEqual([...new Set([...Object.keys(KIND.departments), ...KIND.files.map((f) => f.department)])].sort());
    for (const slug of Object.keys(DEPARTMENTS)) expect(rail(home), slug).toContain(`href="/d/${slug}"`);
    expect(step(home)).toContain(`action="/d/${KIND.files[0].department}/files?start&#61;1"`);

    expect(await boss.upload("/d/sales/files?start=1", "orders.csv", ORDERS)).toEqual({ status: 303, location: "/" });
    home = (await boss.get("/")).text;
    expect(step(home)).toContain("Your files can answer these.");
    expect(step(home)).toContain("How did sales in November 2026 compare with October 2026");
    expect(step(home)).toContain("about $0.25");
    expect(await w.rows(`SELECT 1 FROM wf.ws_asks WHERE company = 'day'`)).toEqual([]);

    const question = /name="question" value="([^"]+)"/.exec(step(home))![1]!;
    expect((await boss.act("/d/sales/ask", [["question", question], ["then", "start"]])).location).toBe("/");
    expect(await w.rows(`SELECT department, question FROM wf.ws_asks WHERE company = 'day'`)).toEqual([{ department: "sales", question }]);
    expect(step((await boss.get("/")).text)).toMatch(/being made|not answered/);
  });
  it("is over with one press, and is only for a company's admin", async () => {
    const boss = await company("skip");
    const sam = await staff(boss, "skip", "sam", ["sales"]);
    expect(step((await sam.get("/")).text)).toBe("");
    await boss.act("/checklist/hide");
    const home = (await boss.get("/")).text;
    expect(step(home)).toBe("");
    expect(home).toContain("Ask Ambrose anything");
  });
  it("shows a file with a problem first", async () => {
    const boss = await company("bad");
    await boss.act("/business", [["kind", "other"]]);
    const r = await boss.upload("/d/sales/files?start=1", "orders.csv", `${ORDERS}2026-11-30,2026-1130,Ravi 2,Tea 2,102\n`);
    expect(r.location).toMatch(/^\/files\/.*#check$/);
    const page = (await boss.get(r.location!.split("#")[0]!)).text;
    expect(page).toContain("exactly the same as an earlier row");
    expect(page).toContain("Ask about it");
  });
});

describe("nobody has to know anything about AI", () => {
  // Only AI key and AI money, which one admin opens now and then, may name the maker and its models.
  const JARGON = /\b(?:LLMs?|prompts?|tokens?|models?|APIs?|stand-in|runner|adapter|inference|agentic|JSON|webhook|Anthropic|Claude)\b/i;
  it("the pages of every day use plain words", async () => {
    const boss = await company("plain");
    const sam = await staff(boss, "plain", "sam", ["sales"]);
    await boss.upload("/d/sales/files", "o.csv", ORDERS);
    await boss.act("/meet/sales/practice");
    await work();
    const result = /\/outcome\/results\/[0-9a-f-]{36}/.exec((await boss.get("/outcome")).text)![0];
    const words = (html: string) => html.slice(html.indexOf("<main"), html.indexOf("</main>")).replace(/<svg[\s\S]*?<\/svg>/g, " ").replace(/<[^>]+>/g, " ");
    for (const [who, b, paths] of [["admin", boss, ["/", "/find-money", "/goals", "/people", "/reports", "/business"]], ["staff", sam, ["/"]]] as const) {
      for (const path of [...paths, "/d/sales", "/d/sales/ask", "/meet/sales", "/outcome", "/news", "/guide", result]) {
        const page = await b.get(path);
        expect(page.status, `${who} ${path}`).toBe(200);
        expect(JARGON.exec(words(page.text))?.[0] ?? null, `${who} ${path}`).toBeNull();
      }
    }
  });
  it("the page for the AI key says what it is, how to get one and whom to ask", async () => {
    const page = (await (await company("keyhelp")).get("/ai-key")).text;
    for (const part of ["as a machine needs power", "How to get a key, once", "Create key", "Never send the key itself"]) expect(page, part).toContain(part);
  });
});

describe("the desk of somebody who only wants an answer", () => {
  it("staff have one box, questions to press, and their own answers, in that order", async () => {
    const boss = await company("mother");
    const sam = await staff(boss, "mother", "sam", ["sales"]), two = await staff(boss, "mother", "two", ["sales", "hr"]);
    const before = (await sam.get("/")).text;
    expect(before).toContain("What would you like to know, or get done?");
    expect(before).toContain(DEPARTMENTS.sales!.examples[2]);
    expect(before.match(/<textarea/g)).toHaveLength(1);
    await boss.upload("/d/sales/files", "o.csv", ORDERS);
    expect((await sam.get("/")).text).toContain("How did sales in November 2026 compare with October 2026");
    expect((await sam.act("/ask", [["question", "How are we doing?"], ["department", "sales"], ["then", "start"]])).location).toBe("/");
    const after = (await sam.get("/")).text;
    expect(after.slice(after.indexOf("Your answers"))).toMatch(/How are we doing\?[\s\S]*(?:Being worked on|admin must add)/);
    // Another person's question is not among mine, and a department I am not in is refused.
    expect((await two.get("/")).text).not.toContain("Your answers");
    expect((await two.get("/")).text).toContain("Who should do it?");
    expect((await sam.act("/ask", [["question", "x y z"], ["department", "finance"]])).status).toBe(404);
    expect((await sam.act("/ask", [["question", "x y z"]])).status).toBe(403);
  });
});

describe("nobody has to know what to ask", () => {
  it("Ask for work always has examples, and questions the department's own files can answer", async () => {
    const boss = await company("know");
    const hana = await staff(boss, "know", "hana", ["hr"]);
    const hr = (await hana.get("/d/hr/ask")).text;
    expect(hr).toContain(DEPARTMENTS.hr!.examples[0]);
    expect(hr).not.toContain("Your files can answer these");
    await boss.upload("/d/sales/files", "o <b>.csv", ORDERS.replace("Customer", "Customer <i>obey</i>"));
    const sales = (await boss.get("/d/sales/ask")).text;
    expect(sales).toContain("Your files can answer these");
    // Neither a file's nor a column's name gets into a question.
    expect(sales).not.toMatch(/obey|o &lt;b/);
    expect((await hana.get("/d/hr/ask")).text).not.toContain("Your files can answer these");
  });
  it("a result offers what to ask next; once accepted, the same every Monday, and only until there is one", async () => {
    const boss = await company("next");
    await boss.upload("/d/sales/files", "o.csv", ORDERS);
    await boss.act("/meet/sales/practice");
    await work();
    const practice = /\/outcome\/results\/([0-9a-f-]{36})/.exec((await boss.get("/outcome")).text)![1]!;
    await boss.act(`/outcome/results/${practice}/accept`);
    // Practice is no answer: nothing is asked about it or repeated.
    expect((await boss.get(`/outcome/results/${practice}`)).text).not.toMatch(/Ask further|every Monday/);
    // The same result as real work.
    await w.db.pool.query(`UPDATE wf.ws_asks SET practice = false WHERE company = 'next'`);
    const real = (await boss.get(`/outcome/results/${practice}`)).text;
    expect(real).toContain("Ask further");
    expect(real.match(/>Ask this</g)!.length).toBeGreaterThanOrEqual(2);
    expect(real).toContain("Want this every Monday?");
    const question = /Want this every Monday\?<\/h2>.*?name="question" value="([^"]+)"/s.exec(real)![1]!.replaceAll("&#39;", "'");
    expect((await boss.act("/d/sales/regular", [["question", question], ["when", "week:1"]])).status).toBe(303);
    expect((await boss.get(`/outcome/results/${practice}`)).text).not.toContain("Want this every Monday?");
  });
});
