import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { askWorth } from "../../../src/workspace/carrier.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { newToken, tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig } from "../../../test/db/helpers.ts";

/** "What was it worth" over HTTP (ADR-0071). */
const PW = "a long test password";
const HOSTILE = `<script>alert("x")</script>`;

let w: RunnerWorld;
let memberPool: pg.Pool;
let server: WorkspaceServer;
let base: string;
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
  get(path: string) {
    return this.send("GET", path);
  }
  post(path: string, fields: Array<[string, string]>) {
    return this.send("POST", path, new URLSearchParams(fields).toString());
  }
  async act(path: string, fields: Array<[string, string]> = []) {
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
    return this.post(path, [["_csrf", csrf], ...fields]);
  }
}

async function signedIn(company: string, email: string, invite: string) {
  const b = new Browser();
  const form = async (path: string) => /name="form_token" value="([^"]+)"/.exec((await b.get(path)).text)![1]!;
  await b.post(`/invite/${invite}`, [["form_token", await form(`/invite/${invite}`)], ["password", PW], ["again", PW]]);
  await b.post("/login", [["form_token", await form("/login")], ["company", company], ["email", email], ["password", PW]]);
  return b;
}
/** A company with staff in Sales and HR, and a way to make a delivered answer. */
async function world(company: string) {
  await w.api.owner("ws_owner_create_company", "owner", company, "Made-up Company");
  const token = newToken();
  await w.api.owner("ws_owner_invite_admin", "owner", company, `boss@${company}.test`, "Boss", tokenHash(token));
  const boss = await signedIn(company, `boss@${company}.test`, token);
  const join = async (name: string, department: string) => {
    const page = await boss.act("/people/invite", [["email", `${name}@${company}.test`], ["name", name], ["department", department]]);
    return signedIn(company, `${name}@${company}.test`, /\/invite\/([A-Za-z0-9_-]{43})/.exec(page.text)![1]!);
  };
  const sam = await join("sam", "sales");
  const hana = await join("hana", "hr");
  const admin = await w.session(company, `boss@${company}.test`);
  await w.setKey(admin);
  const answer = async (by: "boss" | "sam" = "sam", real = true, title = "How we did") => {
    const who = by === "boss" ? admin : await w.session(company, `sam@${company}.test`);
    const ask = await w.ask(who, "sales", "How are we doing?");
    const j = (await w.pool.query(`SELECT wf.wr_claim('test', 60, true) AS v`)).rows[0].v;
    await w.pool.query(`SELECT wf.wr_finish($1, $2, $3)`, [j.job, j.fence, JSON.stringify({ kind: "report", scope: j.scope, title, answer: "Well.", saving: "None.", nextStep: "Carry on.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Why", text: "x" }], agent: "Sales agent", level: "entry" })]);
    await w.rows(`UPDATE wf.ws_jobs SET stand_in = $2 WHERE ask_id = $1`, [ask, !real]);
    await w.carry();
    const result = (await w.line(who, ask)).result!;
    expect(result, "delivered").toBeTruthy();
    return { result, page: `/outcome/results/${result}` };
  };
  return { company, boss, sam, hana, admin, answer };
}
const say = (b: Browser, page: string, minutes: string, money: { amount?: string; kind?: string; how?: string } = {}) =>
  b.act(`${page}/worth`, [["minutes", minutes], ...(Object.entries(money) as Array<[string, string]>)]);
const rows = (company: string) => w.rows(`SELECT minutes, money_paise::int AS paise, money_kind AS kind, how, confirmed_by IS NOT NULL AS confirmed FROM wf.ws_worth WHERE company = $1 AND ended_at IS NULL ORDER BY at`, [company]);
/** The box on a result's page. */
const box = (text: string) => /<div class="worth" id="worth">[\s\S]*?We never estimate\.<\/p><\/div>/.exec(text)?.[0] ?? "";

describe("on the result's page", () => {
  it("asks after the decision; say, say again, take back", async () => {
    const a = await world("say-co");
    const x = await a.answer();
    const first = (await a.sam.get(x.page)).text;
    expect(first).toContain("What was this worth?");
    expect(first.indexOf('<div class="decide">')).toBeLessThan(first.indexOf("What was this worth?"));
    expect(first.indexOf("What was this worth?")).toBeLessThan(first.indexOf("<h2>Why</h2>"));
    expect(box(first)).toContain("How long would this have taken you or your team?");
    expect(box(first)).toContain("It also saved or brought in money");
    expect(box(first)).toContain("Only what you say counts. We never estimate.");
    expect(box(first).match(/<option /g)).toHaveLength(10);
    const said = await say(a.sam, x.page, "60", { amount: "", how: "" });
    expect([said.status, said.location]).toEqual([303, `${x.page}#worth`]);
    let shown = box((await a.sam.get(x.page)).text);
    expect(shown).toContain("<bdi>sam</bdi> said: 1 hour.");
    expect(shown).toContain("Say it again");
    expect(shown).toContain("Take it back");
    expect((await say(a.sam, x.page, "240")).status).toBe(303);
    expect(await rows(a.company)).toMatchObject([{ minutes: 240, paise: null }]);
    expect(box((await a.boss.get(x.page)).text)).toContain("Take it back");
    expect((await a.sam.act(`${x.page}/worth/remove`)).status).toBe(303);
    expect(await rows(a.company)).toEqual([]);
    shown = box((await a.sam.get(x.page)).text);
    expect(shown).not.toContain("said:");
    expect(shown).toContain("How long would this have taken");
    expect((await a.sam.act(`${x.page}/worth/remove`)).status).toBe(409);
  });

  it("amounts are kept to the paisa, and wrong ones are refused with what was typed kept", async () => {
    const a = await world("amount-co");
    const x = await a.answer();
    for (const [amount, paise] of [["1500", 150_000], ["1500.50", 150_050], ["1,500", 150_000]] as const) {
      expect((await say(a.boss, x.page, "0", { amount, kind: "saved", how: "The bill shows it" })).status, amount).toBe(303);
      expect(await rows(a.company), amount).toMatchObject([{ minutes: 0, paise, kind: "saved", confirmed: true }]);
    }
    const good = { amount: "10", kind: "saved", how: "The bill" };
    for (const bad of [{ amount: "0" }, { amount: "-1" }, { amount: "1,5" }, { amount: "1.005" }, { amount: "lots" }, { kind: "" }, { kind: "guessed" }, { how: "" }, { how: "ab" }, { how: "x".repeat(301) }, { amount: "" }]) {
      const res = await say(a.boss, x.page, "60", { ...good, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
      expect(res.text).toContain("Not saved");
    }
    const none = await say(a.boss, x.page, "", good);
    expect([none.status, none.text.includes("Say how long it would have taken. For money, say the amount and how you know."), none.text.includes('value="The bill"')]).toEqual([400, true, true]);
    expect((await say(a.boss, x.page, "7")).status).toBe(400);
    expect(await rows(a.company)).toMatchObject([{ minutes: 0, paise: 150_000 }]);
  });

  it("nothing is shown or taken for practice and stand-in results", async () => {
    const a = await world("fake-co");
    const stand = await a.answer("sam", false);
    expect((await a.sam.get(stand.page)).text).not.toContain("What was this worth?");
    expect((await say(a.sam, stand.page, "60")).status).toBe(409);
    expect((await a.sam.act("/meet/sales/practice")).status).toBe(303);
    await w.runner({ realAi: false }).runOnce();
    await w.carry();
    const [{ id }] = await w.rows(`SELECT id FROM wf.ws_results WHERE company = $1 AND id <> $2`, [a.company, stand.result]);
    const practice = await a.sam.get(`/outcome/results/${id}`);
    expect([practice.status, practice.text.includes("What was this worth?")]).toEqual([200, false]);
    expect((await say(a.sam, `/outcome/results/${id}`, "60")).status).toBe(409);
    expect(await rows(a.company)).toEqual([]);
  });

  it("another department and another company get not found", async () => {
    const a = await world("wall-co");
    const other = await world("wall-other");
    const x = await a.answer();
    await say(a.sam, x.page, "60");
    for (const who of [a.hana, other.boss, other.sam]) {
      expect((await say(who, x.page, "30")).status).toBe(404);
      expect((await say(who, x.page, "nonsense")).status).toBe(404);
      expect((await who.act(`${x.page}/worth/remove`)).status).toBe(404);
      expect((await who.get("/worth")).text).not.toContain(x.result);
    }
    expect(await rows(a.company)).toMatchObject([{ minutes: 60 }]);
  });

  it("an admin's own answer is not for staff, on the page of sums either", async () => {
    const a = await world("admins-co");
    const x = await a.answer("boss", true, "Secret pay plan");
    await say(a.boss, x.page, "480", { amount: "5000", kind: "earned", how: "A new order" });
    expect((await a.sam.get(x.page)).status).toBe(404);
    const staff = (await a.sam.get("/worth")).text;
    expect(staff).not.toContain("Secret pay plan");
    expect(staff).not.toContain("₹5,000");
    expect(staff).toContain("Nobody has said anything yet. Open a finished answer in");
    expect((await a.boss.get("/worth")).text).toContain("Secret pay plan");
  });
});

describe("the page of sums", () => {
  it("adds up what was said; staff's money waits until an admin confirms or takes it out", async () => {
    const a = await world("sum-co");
    const x = await a.answer(), y = await a.answer(), z = await a.answer();
    await a.answer();
    await say(a.sam, x.page, "2400", { amount: "1,500.50", kind: "saved", how: "The courier paid it back" });
    await say(a.sam, y.page, "60", { amount: "900", kind: "earned", how: "I think so" });
    await say(a.boss, z.page, "30", { amount: "100", kind: "earned", how: "A new order" });
    expect(box((await a.sam.get(x.page)).text)).toContain("₹1,500.50 saved (waiting for a company admin).");
    let page = (await a.boss.get("/worth")).text;
    expect(page).toContain('<span class="key-face">41 hours 30 minutes</span><br>about 5 working days');
    expect(page).toContain('<span class="key-face">₹0</span><br>saved');
    expect(page).toContain('<span class="key-face">₹100</span><br>brought in');
    expect(page).toContain("Said for 3 of 4 answers.");
    expect(page).toContain("Money that waits for a company admin is not counted.");
    expect(page).toContain("What it cost");
    expect(page).toContain("AI cost since the start");
    expect(page).toContain('data-label="AI cost"');
    expect(page.match(/Yes, that is right/g)).toHaveLength(2);

    const staff = (await a.sam.get("/worth")).text;
    expect(staff).toContain("Said for 3 of 4 answers.");
    expect(staff).not.toMatch(/What it cost|AI cost|Yes, that is right|take the money out|may see|Stop sharing|\/worth\/share/);

    const id = async (result: string) => (await w.rows(`SELECT id FROM wf.ws_worth WHERE result_id = $1 AND ended_at IS NULL`, [result]))[0].id as string;
    const first = await id(x.result), second = await id(y.result);
    expect((await a.sam.act(`/worth/${first}/confirm`, [["answer", "yes"]])).status).toBe(403);
    const other = await world("sum-other");
    expect((await other.boss.act(`/worth/${first}/confirm`, [["answer", "yes"]])).status).toBe(404);
    expect((await a.boss.act(`/worth/${first}/confirm`, [["answer", "maybe"]])).status).toBe(400);
    const yes = await a.boss.act(`/worth/${first}/confirm`, [["answer", "yes"]]);
    expect([yes.status, yes.location]).toEqual([303, "/worth"]);
    expect((await a.boss.act(`/worth/${second}/confirm`, [["answer", "no"]])).status).toBe(303);
    expect((await a.boss.act(`/worth/${first}/confirm`, [["answer", "yes"]])).status).toBe(409);
    page = (await a.boss.get("/worth")).text;
    expect(page).toContain('<span class="key-face">₹1,500.50</span><br>saved');
    expect(page).toContain('<span class="key-face">₹100</span><br>brought in');
    expect(page).toContain('<span class="key-face">41 hours 30 minutes</span>');
    expect(page).not.toMatch(/Yes, that is right|Money that waits|₹900/);
    expect(page).toContain(`href="${x.page}"`);
    expect(page).toContain("How they know: <bdi>The courier paid it back</bdi>");
  });

  it("escapes what people typed and hides long numbers", async () => {
    const a = await world("evil-co");
    const x = await a.answer("sam", true, HOSTILE);
    await say(a.boss, x.page, "15", { amount: "1", kind: "saved", how: `${HOSTILE} call 9876543210` });
    const page = (await a.boss.get("/worth")).text;
    expect(page).not.toContain("<script>alert");
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toContain("9876543210");
  });

  it("is in everyone's menu, on the AI money page, and in the monthly question", async () => {
    const a = await world("ask-co");
    for (let i = 0; i < 3; i++) await a.answer();
    expect((await a.sam.get("/")).text).toContain('<a href="/worth">What it was worth</a>');
    expect((await a.sam.get("/ai-money")).text).toContain('<a href="/worth">What it was worth</a></p>');
    const now = new Date(Date.now() + 330 * 60_000);
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
    await askWorth(w.carrier, new Date(`${month}-02T09:30:00+05:30`));
    expect((await a.boss.get("/")).text).toContain('<a href="/worth">Tell us</a>');
  });
});

describe("sharing with the owner", () => {
  it("shows exactly what will be saved, masked, and stops at once", async () => {
    const a = await world("share-co");
    const x = await a.answer();
    await say(a.boss, x.page, "120");
    const stored = () => w.rows(`SELECT totals, may_name, quote FROM wf.ws_worth_sharing WHERE company = $1`, [a.company]);
    expect((await a.boss.get("/worth")).text).toContain("Nothing is shared with AK now.");
    const typed = "  It helps <b>us</b>. Write to me@shop.test or 9876543210.  ";
    const preview = await a.boss.act("/worth/share/preview", [["totals", "yes"], ["name", "yes"], ["text", typed]]);
    expect(preview.status).toBe(200);
    expect(preview.text).toContain("Nothing has been saved yet.");
    expect(preview.text).toContain("They may name your company");
    expect(preview.text).toContain("Never what was asked, the answers, the files or who said it.");
    expect(preview.text).toContain("masked or removed");
    expect(preview.text).not.toMatch(/me@shop\.test|9876543210|<b>us/);
    expect(await stored()).toEqual([]);
    const shown = /<pre><bdi>([\s\S]*?)<\/bdi><\/pre>/.exec(preview.text)![1]!;
    const hidden = /name="text" value="([^"]*)"/.exec(preview.text)![1]!;
    expect(hidden).toBe(shown);
    const plain = (s: string) => s.replace(/&(lt|gt|quot|amp|#(\d+));/g, (_, name: string, n?: string) => (n ? String.fromCharCode(Number(n)) : ({ lt: "<", gt: ">", quot: '"', amp: "&" } as Record<string, string>)[name]!));

    // What was not shown is not saved: it is shown first.
    const again = await a.boss.act("/worth/share", [["totals", "yes"], ["text", typed]]);
    expect([again.status, again.text.includes("Nothing has been saved yet.")]).toEqual([200, true]);
    expect(await stored()).toEqual([]);

    const done = await a.boss.act("/worth/share", [["totals", "yes"], ["name", "yes"], ["text", plain(hidden)]]);
    expect([done.status, done.location]).toEqual([303, "/worth#sharing"]);
    expect(await stored()).toEqual([{ totals: true, may_name: true, quote: plain(shown) }]);
    const page = (await a.boss.get("/worth")).text;
    expect(page).toContain("AK can see this now:");
    expect(page).toContain(`<pre><bdi>${shown}</bdi></pre>`);
    expect(page).toContain("it is gone from their page at once. What they already showed to somebody cannot be called back.");

    const stop = await a.boss.act("/worth/share/stop");
    expect([stop.status, stop.location]).toEqual([303, "/worth#sharing"]);
    expect(await stored()).toEqual([{ totals: false, may_name: false, quote: null }]);
    expect((await a.boss.get("/worth")).text).toContain("Nothing is shared with AK now.");
    const history = (await a.boss.get("/changes")).text;
    expect(history).toContain("Changed what is shared about the worth");
    expect(history).toContain("totals shared; may name the company; with a sentence");
    expect(history).toContain("nothing shared");
    expect(history).not.toContain("named true");
  });

  it("needs the totals and a sentence of the right length, and only an admin may", async () => {
    const a = await world("share-no-co");
    for (const fields of [[["name", "yes"]], [["totals", "yes"], ["text", "ab"]], [["totals", "yes"], ["text", "x".repeat(301)]]] as Array<Array<[string, string]>>)
      for (const path of ["/worth/share/preview", "/worth/share"]) expect((await a.boss.act(path, fields)).status, `${path} ${JSON.stringify(fields)}`).toBe(400);
    for (const path of ["/worth/share/preview", "/worth/share", "/worth/share/stop"]) expect((await a.sam.act(path, [["totals", "yes"]])).status, path).toBe(403);
    expect(await w.rows(`SELECT 1 FROM wf.ws_worth_sharing WHERE company = $1`, [a.company])).toEqual([]);
  });
});
