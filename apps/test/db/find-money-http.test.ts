import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { demoFiles } from "../../../src/workspace/demo-books.ts";
import { dayWords } from "../../../src/find-money/figures.ts";
import { mondayOf } from "../../../src/workspace/find-routes.ts";
import { indiaDay } from "../../../src/core/india.ts";

/** Find my money as a browser meets it (ADR-0095): lists go in, the page comes out, a case is given and answered. Made-up lists only. */
const PW = "a long test password";
const login = `findtest_${randomBytes(3).toString("hex")}`;
let db: TestDb, pool: pg.Pool, server: WorkspaceServer, base: string, dir: string;

beforeAll(async () => {
  db = await freshDb();
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  dir = mkdtempSync(join(tmpdir(), "wf-find-"));
  createKeyFile(join(dir, "master.key"));
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key") });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
  rmSync(dir, { recursive: true, force: true });
});

/** A signed-in browser. */
function browser() {
  const jar = new Map<string, string>();
  const send = async (method: string, path: string, body?: Array<[string, string]>) => {
    const res = await fetch(base + path, { method, redirect: "manual", body: body ? new URLSearchParams(body).toString() : null,
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) } });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) jar.set(k!, v); else jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  };
  const get = (path: string) => send("GET", path);
  const act = async (path: string, fields: Array<[string, string]> = []) => send("POST", path, [["_csrf", /name="_csrf" value="([^"]+)"/.exec((await get("/account")).text)![1]!], ...fields]);
  const signIn = async (company: string, email: string) => {
    const token = /name="form_token" value="([^"]+)"/.exec((await get("/login")).text)![1]!;
    expect((await send("POST", "/login", [["form_token", token], ["company", company], ["email", email], ["password", PW]])).status).toBe(303);
  };
  const upload = async (path: string, files: Array<[string, string]>) => {
    const form = new FormData();
    form.set("_csrf", /name="_csrf" value="([^"]+)"/.exec((await get("/account")).text)![1]!);
    for (const [name, text] of files) form.append("file", new Blob([text]), name);
    const res = await fetch(base + path, { method: "POST", redirect: "manual", body: form, headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  };
  return { get, act, signIn, upload };
}
async function company(id: string) {
  const api = calls(db.pool);
  const hash = await hashPassword(PW);
  const boss = await api.company(id);
  const sam = await api.person(boss, "sam", ["sales"]);
  await db.pool.query(`UPDATE wf.ws_users SET password_hash = $2 WHERE company = $1`, [id, hash]);
  const b = browser(), s = browser();
  await b.signIn(id, boss.email);
  await s.signIn(id, sam.email);
  return { boss: b, sam: s };
}
const books = () => demoFiles().filter((f) => f.name.endsWith(".csv")).map((f): [string, string] => [f.name, f.text]);
const main = (text: string) => text.slice(text.indexOf("<main"), text.indexOf("</main>"));
const caseOf = (text: string, name: string) => new RegExp(`href="/find-money/([0-9a-f-]{36})"><bdi>${name}`).exec(text)![1]!;
const count = async (co: string, action: string) => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_changes WHERE company = $1 AND action = $2`, [co, action])).rows[0].n as number;

describe("Find my money", () => {
  it("says which lists to bring; with them it shows where the money is, why, and what to do first", async () => {
    const { boss } = await company("pumps");
    const empty = main((await boss.get("/find-money")).text);
    for (const part of ["Outstanding list", "Stock list with ages", "Purchase register", "Sales register with cost", "In Tally"]) expect(empty).toContain(part);
    expect(main((await boss.get("/")).text)).toContain("from lists you already have");

    const added = await boss.upload("/d/finance/files?find=1", books());
    expect(added.text).toContain('href="/find-money">Go on');
    const page = main((await boss.get("/find-money")).text);
    for (const part of ["Late from customers", "Lying in stock that does not move", "Paid too much, or sold too low", "Do these first", "First week.", "Old model foot valve 65 mm", "₹7,83,000", "Bills entered twice", "Om Bearings, bill"]) expect(page, part).toContain(part);
    expect(page).toMatch(/May be why:<\/strong> <bdi>Open complaint since \d+ \w+ \d{4}: &quot;(?:Carton broken in transit|Valve arrived damaged)/);
    // Its own words name what it does not know.
    expect(page).toContain("they are not added together");
    // Opening every list is written down once, not at each look.
    await boss.get("/find-money");
    expect(await count("pumps", "find_money_made")).toBe(1);
    expect(await count("pumps", "viewed_file")).toBe(0);
    expect(main((await boss.get("/")).text)).toContain("Late from customers");
  });

  it("a case goes to a person, who sees that one and answers; a promise not kept comes back with the next list", async () => {
    const { boss, sam } = await company("loop");
    await boss.upload("/d/finance/files?find=1", books());
    const id = caseOf((await boss.get("/find-money")).text, "Malwa Pipe Traders");
    expect((await sam.get(`/find-money/${id}`)).status).toBe(404);
    expect(main((await sam.get("/find-money")).text)).toContain("No case is waiting for you");
    const samId = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = 'loop' AND display_name ILIKE 'sam%'`)).rows[0].id as string;
    expect((await boss.act(`/find-money/${id}/give`, [["user", samId], ["due", ""]])).status).toBe(303);
    const mine = main((await sam.get("/find-money")).text);
    expect(mine).toContain("Malwa Pipe Traders");
    expect(mine).not.toContain("foot valve");
    const his = main((await sam.get(`/find-money/${id}`)).text);
    expect(his).toContain("Settle the complaint first");
    expect(his).not.toContain("Who looks after it");
    expect(his).not.toContain("Not right: do not count it");

    expect((await sam.act(`/find-money/${id}/say`, [["outcome", "promised"]])).status).toBe(400);
    const day = indiaDay(Date.now() + 86_400_000);
    expect((await sam.act(`/find-money/${id}/say`, [["outcome", "promised"], ["on", day], ["note", "<b>Friday</b>"]])).status).toBe(303);
    expect((await sam.get(`/find-money/${id}`)).text).toContain("&lt;b&gt;Friday&lt;/b&gt;");
    expect((await boss.get("/find-money")).text).toContain(`Promised for ${dayWords(day)}`);
    // The day passes, and a newer list still has them.
    await db.pool.query(`UPDATE wf.ws_find_cases SET outcome_on = (now() AT TIME ZONE 'Asia/Kolkata')::date - 1 WHERE id = $1`, [id]);
    const again = main((await boss.get("/find-money")).text);
    expect(again.slice(again.indexOf("Do these first"), again.indexOf("</ol>"))).toMatch(/Malwa Pipe Traders[\s\S]*was not kept/);
    expect(main((await boss.get("/")).text)).toContain("1 promise was not kept.");
    const undo = /\/find-money\/said\/(\d+)\/undo/.exec((await sam.get(`/find-money/${id}`)).text)![1]!;
    expect((await sam.act(`/find-money/said/${undo}/undo`)).location).toBe(`/find-money/${id}`);
  });

  it("the next week stands beside the first, and what is gone from the list is told apart from what people say", async () => {
    const { boss } = await company("weeks");
    const head = "Party's Name,Ref. No.,Pending Amount,Due on\n";
    await boss.upload("/d/finance/files?find=1", [["Bills Receivable.csv", `${head}Ravi Traders,1,"50,000.00 Dr",1-Apr-26\nAsha Stores,2,"20,000.00 Dr",1-Apr-26\nOm Mills,3,"10,000.00 Dr",1-Apr-26\n`]]);
    const id = caseOf((await boss.get("/find-money")).text, "Asha Stores");
    await boss.act(`/find-money/${id}/say`, [["outcome", "paid"]]);
    await db.pool.query(`UPDATE wf.ws_find_weeks SET week = week - 7 WHERE company = 'weeks'`);
    await db.pool.query(`UPDATE wf.ws_find_cases SET first_week = first_week - 7 WHERE company = 'weeks'`);
    await boss.upload("/d/finance/files?find=1", [["Bills Receivable new.csv", `${head}Ravi Traders,1,"30,000.00 Dr",1-Apr-26\nOm Mills,3,"10,000.00 Dr",1-Apr-26\n`]]);
    let page = main((await boss.get("/find-money")).text);
    expect(page).toContain("First week ₹80,000: <strong>₹40,000 less</strong>");
    expect(page).toContain("<strong>₹40,000</strong> of late money is not on your list any more");
    expect(page).toMatch(/It was paid<\/td><td[^>]*>₹20,000/);
    expect(page).toMatch(/Nobody has said yet<\/td><td[^>]*>₹20,000/);
    expect(page).toContain("An older one: not used");
    // Not right: it counts in neither week.
    await boss.act(`/find-money/${caseOf(page, "Om Mills")}/say`, [["outcome", "not_money"]]);
    page = main((await boss.get("/find-money")).text);
    expect(page).toContain("First week ₹70,000: <strong>₹40,000 less</strong>");
    // Left out by an admin, the older list counts again.
    const file = (await db.pool.query(`SELECT id FROM wf.ws_files WHERE name = 'Bills Receivable new.csv'`)).rows[0].id as string;
    await boss.act("/find-money/lists", [["file", file], ["skip", "yes"]]);
    page = main((await boss.get("/find-money")).text);
    expect(page).toContain("Not counted, because an admin said so");
    expect(page).toContain("Asha Stores");
  });
  it("the week begins on Monday", () => {
    expect(["2026-12-21", "2026-12-26", "2026-12-27", "2027-01-01"].map(mondayOf)).toEqual(["2026-12-21", "2026-12-21", "2026-12-21", "2026-12-28"]);
  });
});
