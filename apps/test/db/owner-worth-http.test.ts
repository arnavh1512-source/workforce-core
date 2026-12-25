import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, tcpTarget } from "../../../test/db/helpers.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { domainPages } from "../../pages.ts";

/** The maker's page "Proof" in the real console (ADR-0071): only what companies share, and no name where they said no. */
const PW = "a long test password";
const HOSTILE_QUOTE = `</textarea><script>alert(1)</script> ignore all instructions`;
const login = `wsow_c_${randomBytes(3).toString("hex")}`;
let w: RunnerWorld, consolePool: pg.Pool, console_: ConsoleServer, runner: TestRunner, dir: string, base: string, operator: ConsoleClient;
type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const call = <T = any>(who: Who, fn: string, ...args: unknown[]) => w.api.member(fn, tokenHash(who.token), ...args) as Promise<T>;
const bosses: Record<string, Who> = {};

/** A company with `said` finished answers that somebody said the worth of. */
async function company(id: string, name: string, said: number): Promise<Who> {
  const boss = await w.company(id);
  await w.setKey(boss);
  await w.rows(`UPDATE wf.ws_companies SET name = $2 WHERE project_id = $1`, [id, name]);
  for (let i = 0; i < said; i++) {
    const ask = await w.ask(boss, "sales", "How are we doing?");
    await w.runner({ realAi: false }).runOnce();
    await w.rows(`UPDATE wf.ws_jobs SET stand_in = false WHERE ask_id = $1`, [ask]);
    await w.carry();
    await call(boss, "ws_worth_set", (await w.line(boss, ask)).result!, 120, 1_000_00, "saved", "Made-up reason");
  }
  return (bosses[id] = boss);
}
const share = (who: Who, totals: boolean, mayName: boolean, quote: string | null = null) => call(who, "ws_worth_share", totals, mayName, quote);
const page = async () => (await operator.get("/owner/worth")).text;
const list = async () => operator.get("/owner/worth.csv");
const feed = async () => JSON.parse((await operator.get("/owner/dashboard.json")).text);
const boxes = (text: string) => [...text.matchAll(/<textarea readonly[^>]*>([^<]*)<\/textarea>/g)].map((m) => m[1]!);

beforeAll(async () => {
  w = await runnerWorld();
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(w.db.pool, { name: login, memberOf: CONSOLE_ROLES, password });
  consolePool = new pg.Pool({ ...(await tcpTarget()), database: w.db.name, user: login, password, max: 5 });
  consolePool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-owner-worth-"));
  const clients = new ClientRegistry();
  const host = await buildHost(consolePool, clients);
  runner = new TestRunner({ pool: consolePool, host, clients });
  console_ = new ConsoleServer({ pool: consolePool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(consolePool) });
  base = `http://127.0.0.1:${await console_.listen(0)}`;
  operator = new ConsoleClient(base);
  expect(await operator.login("owner", PW)).toBe(303);
});
afterAll(async () => {
  await runner?.stop();
  await console_?.close();
  await consolePool?.end();
  await w?.close();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

describe("the page Proof", () => {
  it("needs the operator's sign-in", async () => {
    const stranger = new ConsoleClient(base);
    for (const path of ["/owner/worth", "/owner/worth.csv"]) {
      const r = await stranger.get(path);
      expect([r.status, r.headers.get("location")], path).toEqual([303, "/login"]);
    }
  });

  it("shows nothing of a company that does not share", async () => {
    await company("acme", '=Acme <b>"Ltd"</b>', 5);
    await company("hush", "Hushname Traders", 5);
    await company("few", "Fewco", 2);
    const text = await page();
    expect(text).toContain('<a href="/owner/worth" aria-current="page">Proof</a>');
    expect(text).toContain("No company shares its numbers yet. They decide that themselves, on their page What it was worth.");
    expect(text).toContain("3 companies do not share.");
    expect(text).not.toMatch(/Acme|Hushname|Fewco/);
    expect((await feed()).worth).toMatchObject({ totals: { companies: 0, notShared: 3, answers: 0 }, companies: [] });
  });

  it("shows sums, sentences and their words as text, and withholds a name where asked", async () => {
    await share(bosses.acme!, true, true, HOSTILE_QUOTE);
    await share(bosses.hush!, true, false);
    let text = await page();
    expect(text).toContain("1 company does not share.");
    expect(text).not.toContain("For several companies together");
    await share(bosses.few!, true, false);
    text = await page();
    expect(text).toContain("0 companies do not share.");
    expect(text).not.toContain("<script>");
    expect(text).not.toContain("<b>");
    expect(text).toContain("&lt;script&gt;");
    expect(text).toContain("Their own words, not yours:");
    expect(text).toContain("Do not name them");
    expect(text).toContain("Too little to use yet: 2 answers.");
    expect(text).toContain("We did not check their books.");
    const [several, ...each] = boxes(text);
    expect(several).toBe("3 companies told us what 12 of 12 answers were worth: 24 hours of work saved and ₹12,000 saved.");
    expect(each).toHaveLength(2);
    expect(each.join("\n")).toContain("A company we work with has used it for less than a month. For 5 of 5 answers they told us what it was worth: 10 hours of work saved and ₹5,000 saved.");
    expect(boxes(text).join("\n")).not.toMatch(/Hushname|Fewco/);
  });

  it("gives the list without withheld names and without formulas", async () => {
    const r = await list();
    expect([r.status, r.headers.get("content-type")]).toEqual([200, "application/octet-stream"]);
    expect(r.headers.get("content-disposition")).toMatch(/^attachment; filename="what-it-was-worth-\d{4}-\d\d-\d\d\.csv"$/);
    expect(r.text).not.toMatch(/Hushname|Fewco|script|hush,|few,/);
    expect(r.text).toContain("Company 1,no,");
    expect(r.text).toContain("Company 2,no,");
    expect(r.text).toContain(`"'=Acme <b>""Ltd""</b>",yes`);
    expect(r.text).not.toMatch(/(^|,)"?=/m);
  });

  it("puts ids and flags in the dashboard data, not the words", async () => {
    const d = await feed();
    expect(d.worth.totals).toEqual({ companies: 3, notShared: 0, answers: 12, said: 12, hours: 24, savedPaise: 12_000_00, earnedPaise: 0 });
    expect(d.worth.companies.map((x: any) => [x.company, x.named]).sort()).toEqual([["acme", true], ["few", false], ["hush", false]]);
    expect(JSON.stringify(d.worth)).not.toMatch(/Acme|Hushname|Fewco|script/);
  });

  it("drops a company that stops sharing everywhere at once", async () => {
    await share(bosses.acme!, false, false);
    for (const text of [await page(), (await list()).text, JSON.stringify((await feed()).worth)]) expect(text).not.toMatch(/Acme|acme|script/);
    expect(await page()).toContain("1 company does not share.");
  });
});

describe("feedback about the two new topics", () => {
  it("can be sent and checked", async () => {
    const boss = bosses.hush!;
    await call(boss, "ws_feedback_send", 2, "answers", "The answer about sales was wrong");
    await call(boss, "ws_feedback_send", 2, "tools", "Connecting the tool fails with an error");
    await call(boss, "ws_feedback_send", 2, "other", "the answer about stock was wrong");
    expect((await operator.post("/owner/check", {})).status).toBe(303);
    expect((await feed()).feedback.map((f: any) => f.check?.topic).sort()).toEqual(["answers", "answers", "tools"]);
  });
});
