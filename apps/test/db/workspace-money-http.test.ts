import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig } from "../../../test/db/helpers.ts";

/** The AI money page over HTTP, and the two money lines on other pages (ADR-0059). */
const PW = "a long test password";
let w: RunnerWorld;
let server: WorkspaceServer;
let base: string;
let memberPool: pg.Pool;
beforeAll(async () => {
  w = await runnerWorld();
  await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
  memberPool = new pg.Pool({ ...adminConfig(), database: w.db.name, max: 4, options: "-c role=wf_member" });
  memberPool.on("error", () => {});
  server = new WorkspaceServer({ pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile, realAi: true });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await memberPool?.end();
  await w?.close();
});

/** The parts of an Office file, by name, read from its local headers. */
function zipEntries(data: Buffer): Map<string, string> {
  const out = new Map<string, string>();
  for (let at = 0; data.readUInt32LE(at) === 0x04034b50; ) {
    const [method, size, nameLength, extra] = [data.readUInt16LE(at + 8), data.readUInt32LE(at + 18), data.readUInt16LE(at + 26), data.readUInt16LE(at + 28)];
    const start = at + 30 + nameLength + extra;
    const body = data.subarray(start, start + size);
    out.set(data.subarray(at + 30, at + 30 + nameLength).toString(), (method === 8 ? inflateRawSync(body) : body).toString());
    at = start + size;
  }
  return out;
}

class Browser {
  readonly jar = new Map<string, string>();
  async send(method: string, path: string, body?: string) {
    const res = await fetch(base + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    const data = Buffer.from(await res.arrayBuffer());
    return { status: res.status, text: data.toString(), data, type: res.headers.get("content-type"), location: res.headers.get("location") };
  }
  get = (path: string) => this.send("GET", path);
  async post(path: string, fields: Record<string, string>) {
    const token = /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
    return this.send("POST", path, new URLSearchParams({ _csrf: token, ...fields }).toString());
  }
}
async function signIn(company: string, email: string) {
  const hash = await hashPassword(PW);
  await w.rows(`UPDATE wf.ws_users SET password_hash = $3, status = 'active' WHERE company = $1 AND email = $2`, [company, email, hash]);
  const b = new Browser();
  const token = /name="form_token" value="([^"]+)"/.exec((await b.get("/login")).text)![1]!;
  const res = await b.send("POST", "/login", new URLSearchParams({ form_token: token, company, email, password: PW }).toString());
  expect(res.status).toBe(303);
  return b;
}
const lineUp = async (id: string) => {
  const boss = await w.company(id);
  await w.setKey(boss);
  return boss;
};
const work = { kind: "text", title: "Draft reply to <b>", answer: "A reply.", saving: "Cannot be said.", nextStep: "Read it.", sources: [{ label: "Message" }], sections: [{ heading: "Draft", text: "Hello" }], agent: "Front desk responder", level: "entry" };
/** One real (made-up) job at this cost. */
async function job(who: Awaited<ReturnType<typeof lineUp>>, usd: number, question: string) {
  await w.ask(who, "front_desk", question);
  await w.runner({ realAi: true, providerWithKey: () => ({ id: "x", live: false, generate: async () => { throw new Error("no"); } }), adapters: { role: async (c) => {
    const r = await c.spend.spendReserve({ projectId: c.company, agent: "inbound-responder", model: "claude-haiku-5-5", worstUsd: usd, ttlSeconds: 60 });
    await c.spend.spendSettle({ reservationId: r.id!, projectId: c.company, objectiveId: null, taskId: null, fenceToken: null, agent: "inbound-responder", model: "claude-haiku-5-5", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd: usd, correlationId: "x:1" });
    return { status: "answer", work: { ...work, scope: c.job.scope } };
  } } }).runOnce();
  await w.carry();
}

describe("the AI money page", () => {
  it("an admin sees what was spent, what is left and each job; typed entries are kept and undone", async () => {
    const boss = await lineUp("pages");
    const admin = await signIn("pages", "boss@pages.test");
    let page = (await admin.get("/ai-money")).text;
    expect(page).toContain("Anthropic does not tell an ordinary key how much credit is left");
    expect(page).not.toContain("about $");
    expect(page).not.toContain("₹0");
    await job(boss, 1.5, "where is <script>alert(1)</script> my order");
    page = (await admin.get("/ai-money")).text;
    expect(page).toContain("$1.50");
    expect(page).toContain("Claude Haiku, the small model");
    expect(page).toContain("&lt;script&gt;");
    expect(page).not.toContain("<script>alert");
    expect(page).not.toContain("Not matched");

    expect((await admin.post("/ai-money/set", { what: "credit_loaded", amount: "50", day: "2026-12-01" })).status).toBe(303);
    expect((await admin.post("/ai-money/set", { what: "rate", amount: "83.50", day: "2026-12-20" })).status).toBe(303);
    expect((await admin.post("/ai-money/set", { what: "limit", amount: "20" })).status).toBe(303);
    page = (await admin.get("/ai-money")).text;
    expect(page).toContain("about $48.50");
    expect(page).toContain("₹125.25");
    expect(page).toContain("$18.50");
    expect(page).toContain("7% used");
    expect((await admin.post("/ai-money/undo", { what: "credit" })).status).toBe(303);
    expect((await admin.get("/ai-money")).text).not.toContain("about $48.50");

    for (const bad of ["", "-1", "1.234", "1e3", "abc"]) expect((await admin.post("/ai-money/set", { what: "limit", amount: bad })).status, bad).toBe(400);
    expect((await admin.post("/ai-money/set", { what: "limit", amount: "1000" })).status).toBe(409);
    expect((await admin.post("/ai-money/set", { what: "credit_loaded", amount: "5", day: "2026-02-31" })).status).toBe(400);
    expect((await admin.post("/ai-money/undo", { what: "credit" })).status).toBe(409);
    expect((await admin.get("/ai-money?month=2026-13")).status).toBe(200);
    expect((await admin.get("/changes")).text).toContain("Set the monthly AI limit");
  });

  it("staff see their department's jobs without totals, and another company sees nothing of it", async () => {
    const boss = await lineUp("team");
    await w.rows(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('team', 'a', 'claude-haiku-5-5', 1, 1, 0.25)`);
    await w.store.moneySet(boss.token, "credit_loaded", 50_000_000, "2026-12-01");
    const invite = async (name: string, departments: string[]) => {
      await w.api.person({ token: tokenHash(boss.token), company: "team" }, name, departments);
      return signIn("team", `${name}@team.test`);
    };
    const [fay, sid] = [await invite("fay", ["front_desk"]), await invite("sid", ["sales"])];
    // Asked by one of the department, so its answer is the department's; what an admin asks is for admins.
    await job(await w.session("team", "fay@team.test"), 1.5, "front desk words");
    const page = (await fay.get("/ai-money")).text;
    expect(page).toContain("front desk words");
    expect(page).toContain("$1.50");
    for (const not of ["$1.75", "Monthly limit", "Credit at Anthropic", "Not matched", "about $", 'action="/ai-money/set"']) expect(page, not).not.toContain(not);
    const other = (await sid.get("/ai-money")).text;
    expect(other).not.toContain("front desk words");
    expect(other).toContain("No AI job");
    expect((await fay.post("/ai-money/set", { what: "limit", amount: "1" })).status).toBe(403);
    expect((await fay.post("/ai-money/undo", { what: "credit" })).status).toBe(403);

    const admin = await signIn("team", "boss@team.test");
    const whole = (await admin.get("/ai-money")).text;
    expect(whole).toContain("Not matched to a job: $0.25");
    expect(whole).toContain("$1.75");

    await lineUp("strangers");
    const theirs = await signIn("strangers", "boss@strangers.test");
    for (const path of ["/ai-money", "/ai-money/excel"]) expect((await theirs.get(path)).data.toString()).not.toContain("front desk words");
  });

  it("downloads the same rows for Excel, with only what the person may see", async () => {
    const boss = await lineUp("sheet");
    await job(boss, 0.5, "=HYPERLINK(1)");
    await w.api.person({ token: tokenHash(boss.token), company: "sheet" }, "sid", ["sales"]);
    const admin = await signIn("sheet", "boss@sheet.test");
    const got = await admin.get("/ai-money/excel");
    expect([got.status, got.type]).toEqual([200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"]);
    const sheet = zipEntries(got.data).get("xl/worksheets/sheet1.xml")!;
    expect(sheet).toContain("<v>0.500000</v>");
    expect(sheet).toContain('s="2"><is><t xml:space="preserve">=HYPERLINK(1)');
    expect(sheet).not.toContain("<f>");
    const sid = await signIn("sheet", "sid@sheet.test");
    expect(zipEntries((await sid.get("/ai-money/excel")).data).get("xl/worksheets/sheet1.xml")).not.toContain("HYPERLINK");
  });

  it("says what a job will about cost before asking, and what it cost on the result", async () => {
    const boss = await lineUp("lines");
    const admin = await signIn("lines", "boss@lines.test");
    expect((await admin.get("/d/front_desk/ask")).text).toContain("This is our estimate");
    for (let i = 0; i < 5; i++) await job(boss, 0.2, `message ${i}`);
    const ask = (await admin.get("/d/front_desk/ask")).text;
    expect(ask).toContain("about <strong>$0.20</strong>, the average of your last 5");
    expect(ask).not.toContain("This is our estimate");
    const [r] = await w.results(boss);
    expect((await admin.get(`/outcome/results/${r!.id}`)).text).toContain("AI cost: <strong>$0.20</strong>");
    const hr = (await admin.get("/d/hr/ask")).text;
    expect(hr).toContain("A request costs about $0.25");
    expect(hr).not.toContain("The usual job");
  });
});
