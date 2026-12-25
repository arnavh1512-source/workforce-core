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

/** The Goals pages and a department's tasks, as a browser meets them (ADR-0073). */
const PW = "a long test password";
const login = `goaltest_${randomBytes(3).toString("hex")}`;
let db: TestDb, pool: pg.Pool, server: WorkspaceServer, base: string, dir: string;

beforeAll(async () => {
  db = await freshDb();
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  dir = mkdtempSync(join(tmpdir(), "wf-goals-"));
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
  return { get, act, signIn };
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
const parts = async (id: string) => (await db.pool.query(`SELECT id, department FROM wf.ws_goal_parts WHERE company = $1 ORDER BY added_at, id`, [id])).rows as Array<{ id: string; department: string }>;

describe("from one goal to done", () => {
  it("the admin writes it on Home, changes the split, gives it out; the department sees and finishes its task", async () => {
    const { boss, sam } = await company("web-goal");
    const home = (await boss.get("/")).text;
    expect(home).toContain('action="/goals"');
    expect(home).toContain('href="/goals"');
    const staffHome = (await sam.get("/")).text;
    expect(staffHome).not.toContain('action="/goals"');
    expect(staffHome).not.toContain('href="/goals"');
    expect((await sam.get("/goals")).status).toBe(403);

    const made = await boss.act("/goals", [["words", "Sell <more> before Diwali"], ["due", "2030-01-01"], ["how", "hand"]]);
    expect(made.status).toBe(303);
    const at = made.location!;
    const draft = (await boss.get(at)).text;
    expect(draft).toContain("Sell &lt;more&gt; before Diwali");
    expect(draft).toContain("AI is not set up");
    expect(draft).toContain("Give out the work");
    expect(draft.match(/name="task"/g)).toHaveLength(4);

    // More rows, and a refusal, keep what was typed.
    const typed: Array<[string, string]> = [["department", "sales"], ["task", "Plan the push."], ["department", "finance"], ["task", "Say what we can spend."], ["department", ""], ["task", ""]];
    const more = await boss.act(`${at}/give`, [...typed, ["do", "more"]]);
    expect(more.status).toBe(200);
    expect(more.text).toContain("Plan the push.");
    expect(more.text.match(/name="task"/g)).toHaveLength(6);
    const bad = await boss.act(`${at}/give`, [["department", ""], ["task", "No department here."], ["do", "give"]]);
    expect(bad.status).toBe(404);
    expect(await parts("web-goal")).toEqual([]);
    await boss.act("/stop", [["reason", "made-up"]]);
    const stopped = await boss.act(`${at}/give`, [...typed, ["do", "give"]]);
    expect(stopped.status).toBe(409);
    expect(stopped.text).toContain("Agents are stopped, so nothing was given out");
    expect(stopped.text).toContain("Say what we can spend.");
    await boss.act("/stop/start", [["confirm", "yes"]]);

    expect((await boss.act(`${at}/give`, [...typed, ["do", "give"]])).status).toBe(303);
    let page = (await boss.get(at)).text;
    expect(page).toContain("0 of 2 done");
    expect(page).toContain("Waiting for its agent");

    const mine = (await sam.get("/d/sales")).text;
    expect(mine).toContain("Tasks from your admin");
    expect(mine).toContain("Plan the push.");
    expect(mine).toContain("Sell &lt;more&gt; before Diwali");
    expect(mine).not.toContain("Say what we can spend.");
    expect(mine.indexOf("Tasks from your admin")).toBeLessThan(mine.indexOf("<h2>Files</h2>"));

    const sales = (await parts("web-goal")).find((p) => p.department === "sales")!.id;
    expect((await sam.act(`/goal-parts/${sales}/stuck`, [["note", "No price list."]])).location).toBe("/d/sales#tasks");
    expect((await sam.get("/d/sales")).text).toContain("No price list.");
    page = (await boss.get(at)).text;
    expect(page).toContain("No price list.");
    expect(page).toContain("Send again");
    expect((await boss.get("/")).text).toContain("Sales is stuck on a goal.");
    await sam.act(`/goal-parts/${sales}/done`, [["note", "Sent it."]]);
    expect((await boss.get(at)).text).toContain("1 of 2 done");
    expect((await boss.act(`/goal-parts/${sales}/undo`, [["back", at]])).location).toBe(at);
    expect((await boss.get(at)).text).toContain("0 of 2 done");
    expect((await boss.act(`/goal-parts/${sales}/undo`, [["back", "https://evil.example/"]])).status).toBe(409);

    await boss.act(`${at}/close`);
    expect((await sam.get("/d/sales")).text).not.toContain("Tasks from your admin");
    expect((await boss.get(at)).text).toContain("Reopen the goal");
  });

  it("another company's goal and another department's task are not found, and a day that does not exist is refused", async () => {
    const a = await company("web-a"), b = await company("web-b");
    const at = (await a.boss.act("/goals", [["words", "made up"], ["how", "hand"]])).location!;
    await a.boss.act(`${at}/give`, [["department", "finance"], ["task", "Secret sum."], ["do", "give"]]);
    const part = (await parts("web-a"))[0]!.id;
    for (const res of [await b.boss.get(at), await b.boss.act(`${at}/close`), await b.boss.act(`/goal-parts/${part}/take-back`), await a.sam.act(`/goal-parts/${part}/done`)]) {
      expect(res.status).toBe(404);
      expect(res.text).not.toContain("Secret sum");
    }
    const bad = await a.boss.act("/goals", [["words", "keep these words"], ["due", "2027-02-30"], ["how", "hand"]]);
    expect(bad.status).toBe(400);
    expect(bad.text).toContain("keep these words");
  });
});
