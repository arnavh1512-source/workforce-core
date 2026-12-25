import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { REPORT_WORDS } from "../../../src/workspace/report-pages.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** Ambrose's regular report, as a browser meets it (ADR-0076). */
const PW = "a long test password";
const login = `reptest_${randomBytes(3).toString("hex")}`;
let db: TestDb, pool: pg.Pool, server: WorkspaceServer, base: string, dir: string;

beforeAll(async () => {
  db = await freshDb();
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  dir = mkdtempSync(join(tmpdir(), "wf-reports-"));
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
  const ria = await api.person(boss, "ria", ["reports"]);
  await db.pool.query(`UPDATE wf.ws_users SET password_hash = $2 WHERE company = $1`, [id, hash]);
  const b = browser(), r = browser();
  await b.signIn(id, boss.email);
  await r.signIn(id, ria.email);
  return { boss: b, ria: r };
}
const schedules = async (id: string) => (await db.pool.query(`SELECT id, question, every, day, ended_at FROM wf.ws_schedules WHERE company = $1 ORDER BY created_at`, [id])).rows;
const WORDS = REPORT_WORDS;
const escaped = (s: string) => s.replaceAll("'", "&#39;");

describe("switching the report on", () => {
  it("an admin has it under Ambrose's box and on /reports; a member has neither", async () => {
    const { boss, ria } = await company("web-rep");
    const home = (await boss.get("/")).text;
    expect(home).toContain("Send me this regularly");
    expect(home).toContain('action="/reports"');
    expect(home).toContain('href="/reports"');
    expect(home).toContain(escaped(WORDS.day));
    expect(home.indexOf('action="/reports"')).toBeGreaterThan(home.indexOf('action="/ask"'));
    const staff = (await ria.get("/")).text;
    expect(staff).not.toMatch(/Send me this regularly|href="\/reports"/);
    expect((await ria.get("/reports")).status).toBe(403);
    expect((await ria.act("/reports", [["question", "q"], ["when", "day:1"]])).status).toBe(403);
    const page = (await boss.get("/reports")).text;
    expect(page).toContain("No regular report is set");
    expect(page).toContain("your company's AI money");
    expect(page).toContain("cannot say yet what one costs");
    expect(page).not.toMatch(/<script| style=/);
  });

  it("the words follow how often, unless the admin wrote their own", async () => {
    const { boss, ria } = await company("web-rep2");
    for (const when of ["day:1", "week:2", "month:5"]) {
      const res = await boss.act("/reports", [["question", WORDS.day], ["when", when]]);
      expect([res.status, res.location]).toEqual([303, "/reports"]);
    }
    await boss.act("/reports", [["question", "Only the money, please."], ["when", "week:1"]]);
    expect((await schedules("web-rep2")).map((s) => [s.every, s.day, s.question])).toEqual([
      ["day", 1, WORDS.day], ["week", 2, WORDS.week], ["month", 5, WORDS.month], ["week", 1, "Only the money, please."]]);
    const page = (await boss.get("/reports")).text;
    expect(page).toContain("Every day, in the morning");
    expect(page).toContain("Every Tuesday");
    expect(page).toContain("Day 5 of every month");
    expect(page).toContain("Set by <bdi>Boss</bdi>");
    expect(page).toContain("Comes next");
    // Not on the department's page, and a member sees it nowhere.
    expect((await boss.get("/d/reports/ask")).text).not.toContain("Only the money");
    expect((await ria.get("/d/reports/ask")).text).not.toContain("Only the money");
    expect((await ria.get("/outcome")).text).not.toContain("master report");

    const [first] = await schedules("web-rep2");
    expect((await ria.act(`/reports/${first.id}/stop`)).status).toBe(403);
    expect((await boss.act(`/reports/${first.id}/stop`)).location).toBe("/reports");
    expect((await schedules("web-rep2"))[0].ended_at).not.toBeNull();
    expect((await boss.act(`/reports/${first.id}/stop`)).status).toBe(404);
  });

  it("says why it did not set one, and links the last one to its result", async () => {
    const { boss } = await company("web-rep3");
    expect((await boss.act("/reports", [["question", "q"], ["when", "hour:1"]])).status).toBe(400);
    expect((await boss.act("/reports", [["question", " "], ["when", "day:1"]])).status).toBe(400);
    for (let i = 0; i < 10; i++) await boss.act("/reports", [["question", `q${i}`], ["when", "week:1"]]);
    const full = await boss.act("/reports", [["question", "one more"], ["when", "week:1"]]);
    expect(full.status).toBe(409);
    expect(full.text).toContain("Stop one first");

    const [s] = await schedules("web-rep3");
    const { rows: [a] } = await db.pool.query(`INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period, advisor, admins_only, state, work)
      SELECT company, department, made_by, question, id, '2026-W01', true, true, 'done', $2 FROM wf.ws_schedules WHERE id = $1 RETURNING id`,
      [s.id, { kind: "report", title: "Master report", answer: "Sales held.", saving: "None.", nextStep: "Read.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Sales", text: "Held." }], agent: "Ambrose" }]);
    await db.pool.query(`SELECT wf._rs_hand('web-rep3', 'ask', $1, 'reports')`, [`${a.id}/0`]);
    const c = await db.pool.connect();
    try {
      await c.query("SET ROLE wf_carrier");
      const j = (await c.query(`SELECT wf.wc_claim('dash', 60) AS v`)).rows[0].v;
      await c.query(`SELECT wf.wc_deliver($1, $2)`, [j.errand, j.fence]);
    } finally { await c.query("RESET ROLE"); c.release(); }
    const page = (await boss.get("/reports")).text;
    expect(page).toMatch(/href="\/outcome\/results\/[0-9a-f-]{36}">Read the last one/);
  });

  it("tells the other admins that one stopped, with a link to the page", async () => {
    const { boss } = await company("web-rep4");
    const [{ id }] = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = 'web-rep4' AND is_admin`)).rows;
    await db.pool.query(`INSERT INTO wf.ws_notices (company, user_id, kind, body) VALUES ('web-rep4', $1, 'report_ended', 'A regular report from Ambrose has stopped.')`, [id]);
    expect((await boss.get("/news")).text).toContain('href="/reports"');
  });
});
