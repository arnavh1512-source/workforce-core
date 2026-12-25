import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import type { ModelProvider } from "../../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../../src/testing/fake-agents.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, tcpTarget } from "../../../test/db/helpers.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";

/** "How we do it" and "What we told the agents", as a browser meets them (ADR-0077). */
const PW = "a long test password";
const login = `memtest_${randomBytes(3).toString("hex")}`;
let w: RunnerWorld, pool: pg.Pool, server: WorkspaceServer, base: string;

beforeAll(async () => {
  w = await runnerWorld();
  await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(w.db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: w.db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await w?.close();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
});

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
  const hash = await hashPassword(PW);
  const who = await w.company(id);
  await w.setKey(who);
  const sam = await w.api.person({ token: tokenHash(who.token), company: id }, "sam", ["sales"]);
  await w.rows(`UPDATE wf.ws_users SET password_hash = $2 WHERE company = $1`, [id, hash]);
  const b = browser(), s = browser();
  await b.signIn(id, `boss@${id}.test`);
  await s.signIn(id, sam.email);
  return { boss: b, sam: s, who, samWho: await w.session(id, sam.email) };
}
const work = async (model: FakeBehavior) => {
  while (await w.runner({ realAi: true, providerWithKey: (): ModelProvider => new FakeAgentProvider(model) }).runOnce()) await w.carry();
  await w.carry();
};
const asksBack: FakeBehavior = (t) => ("files" in t.input ? { submit: { size: "normal", why: "x y z" } } : !("request" in t.input) ? { submit: { rules: [], alerts: [], cash: [] } }
  : { submit: { kind: "question", title: "One thing first", short: { answer: { text: "I need one thing.", cites: [], suggestion: false }, actions: [] }, sections: [], question: "Which month does your year start?", missing: [] } });

describe("how we do it", () => {
  it("is linked from the department's page; the admin writes, approves, goes back and stops; a member only reads", async () => {
    const { boss, sam } = await company("web-how");
    expect((await sam.get("/d/sales")).text).toContain('href="/d/sales/how"');
    const empty = (await boss.get("/d/sales/how")).text;
    expect(empty).toContain("How we do it");
    expect(empty).toContain('action="/d/sales/how/draft"');
    expect((await boss.act("/d/sales/how", [["body", "Steps\n1. <script>alert(1)</script> Call first."], ["do", "save"]])).location).toBe("/d/sales/how");
    const draft = (await boss.get("/d/sales/how")).text;
    expect(draft).toContain("Not used yet");
    expect(draft).toContain("&lt;script&gt;");
    expect(draft).not.toContain("<script>alert");
    expect((await sam.get("/d/sales/how")).text).not.toContain("Call first.");
    expect((await boss.act("/d/sales/how", [["body", "Call first, always."], ["do", "use"]])).status).toBe(303);
    const seen = (await sam.get("/d/sales/how")).text;
    expect(seen).toContain("Call first, always.");
    expect(seen).not.toContain('action="/d/sales/how');
    expect((await sam.act("/d/sales/how", [["body", "mine"], ["do", "use"]])).status).toBe(403);
    await boss.act("/d/sales/how", [["body", "Second."], ["do", "use"]]);
    await boss.act("/d/sales/how/back");
    expect((await sam.get("/d/sales/how")).text).toContain("Call first, always.");
    await boss.act("/d/sales/how/stop");
    expect((await sam.get("/d/sales/how")).text).not.toContain("Call first, always.");
    expect((await boss.get("/changes")).text).toContain("Stopped using a department&#39;s way of working");
    expect((await boss.act("/d/sales/how", [["body", " "], ["do", "use"]])).status).toBe(400);
    expect((await boss.act("/d/sales/how/draft")).status).toBe(303);
    expect((await boss.get("/d/sales/how")).text).toContain("is reading the files");
  });
});

describe("what we told the agents", () => {
  it("is said on the result's page, listed under the note, and can be changed or dropped", async () => {
    const { boss, sam, samWho } = await company("web-told");
    await w.ask(samWho, "sales", "Make the yearly plan");
    await work(asksBack);
    const result = (await w.results(samWho))[0]!.id;
    const at = `/outcome/results/${result}`;
    expect((await sam.get(at)).text).not.toContain("Kept, so that");
    expect((await sam.act(`${at}/ask`, [["question", "April, <b>always</b>."]])).location).toBe(at);
    const page = (await sam.get(at)).text;
    expect(page).toContain("Kept, so that the agent need not ask again");
    expect(page).toContain("Do not keep it");
    expect(page).toContain("April, &lt;b&gt;always&lt;/b&gt;.");
    const id = /action="\/answers\/([0-9a-f-]{36})\/delete"/.exec(page)![1]!;
    const list = (await sam.get("/d/sales/how")).text;
    expect(list).toContain("Which month does your year start?");
    expect(list).not.toContain(`/answers/${id}/edit`);
    expect((await boss.get("/d/sales/how")).text).toContain(`/answers/${id}/edit`);
    expect((await sam.act(`/answers/${id}/edit`, [["reply", "x"]])).status).toBe(403);
    expect((await boss.act(`/answers/${id}/edit`, [["reply", "The first of April."]])).status).toBe(303);
    expect((await sam.get("/d/sales/how")).text).toContain("The first of April.");
    // "Do not keep it", back to the result it was pressed on.
    expect((await sam.act(`/answers/${id}/delete`, [["back", at]])).location).toBe(at);
    expect((await sam.get(at)).text).not.toContain("Kept, so that");
    expect((await sam.act(`/answers/${id}/delete`, [["back", "https://evil.example/"]])).status).toBe(404);
  });
});

it("hostile words are only words, wherever others read them", async () => {
  const { boss, sam } = await company("web-evil");
  const EVIL = (n: string) => `<img src=x onerror=alert(1)>${n}</bdi></strong>"'`;
  const goal = (await boss.act("/goals", [["words", EVIL("goal")], ["how", "hand"]])).location!;
  expect((await boss.act(`${goal}/give`, [["department", "sales"], ["task", EVIL("task")]])).status).toBe(303);
  const part = /action="\/goal-parts\/([0-9a-f-]{36})\/stuck"/.exec((await sam.get("/d/sales")).text)![1]!;
  expect((await sam.act(`/goal-parts/${part}/stuck`, [["note", EVIL("stuck")]])).status).toBe(303);
  expect((await sam.act("/d/sales/wanted", [["to", "hr"], ["what", EVIL("wanted")]])).status).toBe(303);
  expect((await boss.act("/reports", [["question", EVIL("report")], ["when", "week:1"]])).status).toBe(303);
  expect((await boss.act("/d/sales/how", [["body", EVIL("how")], ["do", "use"]])).status).toBe(303);
  const seen: Array<[string, string]> = [["/goals", "goal"], [goal, "stuck"], ["/d/sales", "task"], ["/d/hr", "wanted"], ["/d/sales/courier", "wanted"], ["/reports", "report"], ["/d/sales/how", "how"], ["/changes", ""], ["/news", ""], ["/", ""], ["/outcome", ""]];
  for (const [path, word] of seen) {
    const page = path.endsWith("courier") ? await sam.get(path) : await boss.get(path);
    expect([path, page.status, /<img src=x/.test(page.text), page.text.includes(`onerror&#61;alert(1)&gt;${word}`) || word === ""]).toEqual([path, 200, false, true]);
  }
});
