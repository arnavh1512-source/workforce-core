import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../domains/shopify-bi/src/console/auth.ts";
import { extractMasked } from "../../src/workspace/extract.ts";
import { createKeyFile } from "../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../src/workspace/server.ts";
import { baseConfig, freshDb, type TestDb } from "./helpers.ts";
import { makers } from "./outcome-helpers.ts";
import { calls, sha } from "./workspace-helpers.ts";
import pg from "pg";

/** The Outcome pages and downloads over real HTTP (ADR-0055). */
let db: TestDb;
let api: ReturnType<typeof calls>;
let mk: ReturnType<typeof makers>;
let server: WorkspaceServer;
let pool: pg.Pool;
let base = "";
const dir = mkdtempSync(join(tmpdir(), "wf-outcome-"));
type Who = { token: string; id: string; email: string; company: string };
type Web = { cookie: string; csrf: string };
let boss: Who, sam: Who, fay: Who, hana: Who, olive: Who, beta: Who;
const ids: Record<string, string> = {};
const ACCOUNT = "501001234567";

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  mk = makers(db.pool);
  boss = await api.company("acme");
  beta = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
  fay = await api.person(boss, "fay", ["finance"]);
  hana = await api.person(boss, "hana", ["hr"]);
  olive = await api.person(boss, "olive", ["outcome"]);
  await mk.draft("acme", { business: "Sales Cafe", body: `Pay to account ${ACCOUNT}. <script>x</script>` });
  await mk.diagnosis("acme", { title: "Money check" });
  await mk.diagnosis("acme", { title: "Pay check", domains: ["hr"] });
  await mk.dash.run();
  for (const r of (await db.pool.query(`SELECT id, title FROM wf.ws_results`)).rows) ids[r.title] = r.id;
  const keyFile = join(dir, "master.key");
  createKeyFile(keyFile);
  pool = new pg.Pool({ ...baseConfig(), database: db.name, max: 5, options: "-c role=wf_member" });
  pool.on("error", () => {});
  server = new WorkspaceServer({ pool, masterKeyFile: keyFile, passwords: { hash: hashPassword, verify: verifyPassword } });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});

/** A signed-in browser: a session made as the sign-in page would, with a known form token. */
async function web(who: Who): Promise<Web> {
  const cookie = `wfw_session=${who.email.replace(/[^a-z]/g, "")}${"x".repeat(30)}`;
  const csrf = "c".repeat(43);
  const u = (await api.lookup(who.company, who.email))[0]!;
  await api.member("ws_session_create", u.user_id, u.password_hash, sha(cookie.slice("wfw_session=".length)), csrf);
  return { cookie, csrf };
}
const get = async (w: Web, path: string) => {
  const r = await fetch(base + path, { headers: { cookie: w.cookie }, redirect: "manual" });
  const data = Buffer.from(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, data, text: data.toString("utf8") };
};
const post = async (w: Web, path: string, form: Record<string, string> = {}, headers: Record<string, string> = {}) => {
  const r = await fetch(base + path, { method: "POST", redirect: "manual", headers: { cookie: w.cookie, "content-type": "application/x-www-form-urlencoded", ...headers }, body: new URLSearchParams({ _csrf: w.csrf, ...form }).toString() });
  return { status: r.status, location: r.headers.get("location"), text: await r.text() };
};
const one = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows[0];

let W: Record<"boss" | "sam" | "fay" | "hana" | "olive" | "beta", Web>;
beforeAll(async () => {
  W = { boss: await web(boss), sam: await web(sam), fay: await web(fay), hana: await web(hana), olive: await web(olive), beta: await web(beta) };
});

const pages = (id: string) => ["", "/evidence/0", "/copy", "/pdf", "/docx", "/xlsx"].map((s) => `/outcome/results/${id}${s}`);

describe("who sees what, page by page", () => {
  it("lists only my departments' results, with no title of another anywhere on the page", async () => {
    const all = ["Sales Cafe", "Money check", "Pay check"];
    const mine = { boss: all, sam: ["Sales Cafe"], fay: ["Money check"], hana: [], olive: [], beta: [] } as const;
    for (const [who, titles] of Object.entries(mine)) {
      const p = await get(W[who as keyof typeof W], "/outcome");
      expect(p.status, who).toBe(200);
      for (const t of all) expect(p.text.includes(t), `${who} ${t}`).toBe((titles as readonly string[]).includes(t));
    }
  });

  it("answers Not found on every page, download and button of another's result", async () => {
    for (const [who, mine] of [["sam", ["Draft email for Sales Cafe"]], ["fay", ["Money check"]], ["hana", []], ["olive", []], ["beta", []]] as const) {
      for (const [title, id] of Object.entries(ids)) {
        if ((mine as readonly string[]).includes(title)) continue;
        for (const path of pages(id)) expect((await get(W[who], path)).status, `${who} GET ${path} ${title}`).toBe(404);
        for (const [action, form] of [["accept", {}], ["not-right", { reason: "no" }], ["change", { answer: "x" }], ["ask", { question: "why" }], ["keep", { format: "docx", then: "save" }]] as const) {
          expect((await post(W[who], `/outcome/results/${id}/${action}`, form)).status, `${who} ${action} ${title}`).toBe(404);
        }
      }
    }
    expect((await one(`SELECT count(*)::int AS n FROM wf.ws_result_changes`)).n).toBe(0);
    expect((await one(`SELECT count(*)::int AS n FROM wf.ws_files`)).n).toBe(0);
  });

  it("another department's filter and ask page are not found; the Outcome department is this page", async () => {
    expect((await get(W.sam, "/outcome?department=hr")).status).toBe(404);
    expect((await get(W.sam, "/d/hr/ask")).status).toBe(404);
    expect((await post(W.sam, "/d/hr/ask", { question: "pay" })).status).toBe(404);
    const r = await get(W.olive, "/d/outcome");
    expect([r.status, r.headers.get("location")]).toEqual([303, "/outcome"]);
    expect((await get(W.boss, "/people")).text).not.toContain('value="outcome"');
  });

  it("refuses a form without the token or from another site", async () => {
    const path = `/outcome/results/${ids["Draft email for Sales Cafe"]}/accept`;
    expect((await post(W.sam, path, { _csrf: "wrong" })).status).toBe(403);
    expect((await post(W.sam, path, {}, { origin: "http://evil.example" })).status).toBe(403);
    expect((await one(`SELECT count(*)::int AS n FROM wf.ws_result_changes`)).n).toBe(0);
    expect((await get({ cookie: "", csrf: "" }, "/outcome")).status).toBe(303);
  });
});

describe("the result page and what leaves it", () => {
  const sales = () => `/outcome/results/${ids["Draft email for Sales Cafe"]}`;

  it("shows the parts, escaped and masked, and downloads that real readers open", async () => {
    const p = await get(W.sam, sales());
    for (const part of ["Answer", "What this can save", "Next step", "Evidence", "Accept", "Not right", "Change it", "Ask about it", "Take it with you", "Outreach writer", "Receipt"]) expect(p.text, part).toContain(part);
    expect(p.text).not.toContain(ACCOUNT);
    expect(p.text).not.toContain("<script>x");
    for (const path of ["/copy", "/evidence/0"]) expect((await get(W.sam, sales() + path)).text, path).not.toContain(ACCOUNT);
    const word = await get(W.sam, sales() + "/docx");
    expect(word.headers.get("content-disposition")).toMatch(/^attachment; .*\.docx/);
    expect(extractMasked("docx", word.data).text).toContain("Advice, not yet checked by a person");
    expect((await get(W.sam, sales() + "/pdf")).data.subarray(0, 5).toString()).toBe("%PDF-");
    expect((await get(W.sam, sales() + "/xlsx")).status).toBe(404); // a text has no list
    expect((await get(W.fay, `/outcome/results/${ids["Money check"]}/xlsx`)).status).toBe(200);
  });

  it("accept, change, not right and undo, keeping the original", async () => {
    expect((await post(W.sam, sales() + "/accept")).status).toBe(303);
    expect((await post(W.sam, sales() + "/accept")).status).toBe(409);
    // The form sends every box: only what was altered is an edit.
    const shown = (await one(`SELECT answer, next_step FROM wf.ws_results WHERE id = $1`, [ids["Draft email for Sales Cafe"]])) as { answer: string; next_step: string };
    expect((await post(W.sam, sales() + "/change", { answer: shown.answer, nextStep: "Call first." })).status).toBe(303);
    expect((await one(`SELECT edited FROM wf.ws_results WHERE id = $1`, [ids["Draft email for Sales Cafe"]])).edited).toEqual({ nextStep: "Call first." });
    const p = await get(W.sam, sales());
    expect(p.text).toContain("Call first.");
    expect(p.text).toContain("as the agent wrote it");
    const undo = /\/outcome\/changes\/(\d+)\/undo/.exec(p.text)![0];
    expect((await post(W.fay, undo)).status).toBe(404);
    expect((await post(W.sam, undo)).status).toBe(303);
    expect((await one(`SELECT edited, status FROM wf.ws_results WHERE id = $1`, [ids["Draft email for Sales Cafe"]]))).toEqual({ edited: null, status: "accepted" });
    expect((await post(W.sam, sales() + "/not-right", { reason: "They have a button." })).status).toBe(303);
  });

  it("saves into the department's files, or opens the Courier with it; an admins-only result stays out", async () => {
    const saved = await post(W.sam, sales() + "/keep", { format: "docx", then: "save" });
    expect(saved.status).toBe(303);
    expect((await get(W.sam, saved.location!)).text).toContain(".docx");
    expect((await get(W.fay, saved.location!)).status).toBe(404);
    const sent = await post(W.sam, sales() + "/keep", { format: "pdf", then: "send" });
    expect(sent.location).toMatch(/^\/d\/sales\/courier\/send\?file=/);
    expect((await get(W.sam, sent.location!)).status).toBe(200);
    const pay = `/outcome/results/${ids["Pay check"]}`;
    expect((await get(W.boss, pay)).text).not.toContain("Save to Finance files");
    expect((await post(W.boss, pay + "/keep", { format: "docx", then: "save" })).status).toBe(409);
    await expect(api.member("ws_result_taken", boss.token, ids["Pay check"], "saved")).rejects.toMatchObject({ code: "WF252" });
    expect((await one(`SELECT count(*)::int AS n FROM wf.ws_files`)).n).toBe(2);
  });
});

describe("asking for work", () => {
  it("shows the line from asked to arrived, and an admin sets regular work", async () => {
    expect((await get(W.sam, "/d/sales")).text).toContain('href="/d/sales/ask"');
    expect((await post(W.sam, "/d/sales/ask", { question: "Whom do we call first?" })).status).toBe(303);
    expect((await get(W.sam, "/d/sales/ask")).text).toContain("Asked");
    const job = (await mk.askClaim())!;
    expect((await get(W.sam, "/outcome")).text).toContain("Working");
    await mk.askFinish(job.ask, job.fence, { kind: "text", title: "Call list", answer: "Call Asha first.", saving: "Cannot be said yet.", nextStep: "Call.", sources: [{ label: "Lead list" }], sections: [{ heading: "Note", text: "n" }], agent: "Sales helper", level: "entry" });
    expect((await get(W.sam, "/outcome")).text).toContain("Being carried");
    await mk.dash.run();
    expect((await get(W.sam, "/outcome")).text).toContain("Arrived");

    expect((await post(W.sam, "/d/sales/regular", { question: "weekly", when: "week:1" })).status).toBe(403);
    expect((await post(W.boss, "/d/sales/regular", { question: "Weekly call list", when: "week:1" })).status).toBe(303);
    const page = await get(W.boss, "/d/sales/ask");
    expect(page.text).toContain("Every Monday");
    expect((await post(W.boss, /\/outcome\/regular\/[0-9a-f-]{36}\/end/.exec(page.text)![0], { department: "sales" })).status).toBe(303);
    expect((await get(W.boss, "/d/sales/ask")).text).not.toContain("Every Monday,");
  });
});
