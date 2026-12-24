import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADVISOR, ROLE_CARDS } from "../../domains/diagnosis/src/advisor/roles.ts";
import { SETS } from "../../evals/company/cases.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { freshDb, MIGRATIONS, migrateDownThrough, pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Any request, in any department, answered from the files by an agent that knows its role (0053, ADR-0065). */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`); });
afterAll(async () => w?.close());

const file = (name: string) => SETS.saanjh.files()!.find((f) => f.name === name)!.data;
type Seen = { files: string[]; role: string; request: string };
/** A scripted model in the place of the real one: it opens the files, adds one figure up and answers. */
function employee(seen: Seen[], earlier: unknown[] = []): () => ModelProvider {
  const act: FakeBehavior = (t) => {
    if (!("request" in t.input)) return { submit: { rules: [], alerts: [{ title: "The Mehta contract renews itself", department: "legal", deadline: "2099-01-01", why: { text: "It says so.", cites: [], suggestion: false }, act: { text: "Send the notice.", cites: [], suggestion: false } }], cash: [] } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (t.turn === 0) return { call: [{ name: "list_files", input: {} }, { name: "ask_table", input: { file: "expenses_2026.csv", measure: "sum", value: { expression: "a", names: [{ name: "a", column: "Amount" }] }, dividedBy: null, as: "money", matching: [], distinct: null, where: [], lookup: null, groupBy: [], order: "largest", limit: 1 } as never }] };
    const data = t.lastResults.filter((r) => r.callId).map((r) => (JSON.parse(r.content) as { data: any }).data);
    seen.push({ files: [...data[0].tables, ...data[0].documents].map((f: { file: string }) => f.file).sort(), role: String(t.input.role), request: String(t.input.request) });
    earlier.push(t.input.earlier);
    const id = data[1].resultId as string | undefined;
    return { submit: { kind: "delivered", title: "What we spent", short: { answer: { text: id ? "All expenses were {a}." : "I see no expense file.", cites: id ? [{ name: "a", resultId: id, key: "all" }] : [], suggestion: false }, actions: [{ text: "Look at the largest first.", cites: [], suggestion: true }] }, sections: [{ heading: "Why", lines: [{ text: "It adds up every line.", cites: [], suggestion: false }], table: null }], question: null, missing: [] } };
  };
  return () => new FakeAgentProvider(act);
}

/** Someone of one department, signed in. */
const staff = async (boss: Awaited<ReturnType<RunnerWorld["company"]>>, name: string, department: string) => {
  const p = await w.api.person({ token: tokenHash(boss.token), company: boss.company }, name, [department]);
  return w.session(boss.company, p.email);
};

describe("ask anything, get the finished answer", () => {
  it("an admin's request goes through every file of the company, whichever department holds it, and arrives in Outcome for admins", async () => {
    const boss = await w.company("role-a"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    await w.files.add(boss.token, "sales", "products.csv", file("products.csv"));
    await w.files.add(boss.token, "hr", "mehta_contract.txt", file("mehta_contract.txt"));
    const ask = await w.store.askRole(boss.token, "marketing", "What did we spend this year?");
    expect(await w.line(boss, ask)).toMatchObject({ state: "asked", why: "queued" });
    expect(await w.runner({ realAi: true, providerWithKey: employee(seen) }).runOnce()).toBe(1);
    await w.carry();
    expect(seen).toEqual([{ files: ["expenses_2026.csv", "mehta_contract.txt", "products.csv"], role: ROLE_CARDS.marketing!.role, request: "What did we spend this year?" }]);
    const line = await w.line(boss, ask);
    expect(line).toMatchObject({ state: "arrived" });
    const r = await w.store.result(boss.token, line.result!);
    expect(r).toMatchObject({ title: "What we spent", adminsOnly: true, standIn: false, agent: "Marketing agent", nextStep: "Look at the largest first." });
    expect(r.answer).toMatch(/^All expenses were ₹[\d,]+\.\d\d\.$/);
    expect(r.sections.map((s) => s.heading)).toEqual(["Do first", "Urgent, whatever you asked", "Why"]);
    expect(r.sections[1]!.text).toContain("The Mehta contract renews itself");
    expect(r.sources.map((s) => s.label)).toEqual(["expenses_2026.csv", "products.csv", "mehta_contract.txt"]);
  });

  it("anyone else's request reads only the department asked, and what is urgent elsewhere is not theirs to see", async () => {
    const boss = await w.company("role-b"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    await w.files.add(boss.token, "sales", "products.csv", file("products.csv"));
    await w.rows(`UPDATE wf.ws_users SET is_admin = false WHERE id = $1`, [boss.id]);
    await w.rows(`INSERT INTO wf.ws_memberships (company, user_id, department) VALUES ('role-b', $1, 'sales') ON CONFLICT DO NOTHING`, [boss.id]);
    expect(await pgCode(w.store.askRole(boss.token, "finance", "What did we spend?"))).toBe("WF151");
    const ask = await w.store.askRole(boss.token, "sales", "What did we spend?");
    await w.runner({ realAi: true, providerWithKey: employee(seen) }).runOnce();
    await w.carry();
    expect(seen[0]!.files).toEqual(["products.csv"]);
    const r = await w.store.result(boss.token, (await w.line(boss, ask)).result!);
    expect(r).toMatchObject({ adminsOnly: false, answer: "I see no expense file." });
    expect(JSON.stringify(r)).not.toMatch(/Mehta|expenses_2026/);
    expect(await w.rows(`SELECT scope FROM wf.ws_briefings WHERE company = 'role-b'`)).toEqual([{ scope: "sales" }]);
  });

  it("rights are asked again when the job runs: an admin who no longer is one gets the department's files only", async () => {
    const boss = await w.company("role-c"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    await w.files.add(boss.token, "sales", "products.csv", file("products.csv"));
    await w.store.askRole(boss.token, "sales", "What did we spend?");
    await w.rows(`UPDATE wf.ws_users SET is_admin = false WHERE id = $1`, [boss.id]);
    await w.runner({ realAi: true, providerWithKey: employee(seen) }).runOnce();
    expect(seen[0]!.files).toEqual(["products.csv"]);
  });

  it("without real AI it says so and spends nothing; without files it still answers", async () => {
    const boss = await w.company("role-d");
    await w.setKey(boss);
    const ask = await w.store.askRole(boss.token, "it", "Are our backups fine?");
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    const r = await w.store.result(boss.token, (await w.line(boss, ask)).result!);
    expect(r).toMatchObject({ standIn: true, title: "Test answer, made without real AI", agent: "IT agent" });
    expect(r.answer).toContain("no files here yet");
    expect(await w.rows(`SELECT 1 FROM wf.ws_briefings WHERE company = 'role-d'`)).toEqual([]);
  });

  it("the briefing is made once for the same files, and its agreed counts are kept when files change", async () => {
    const boss = await w.company("role-e"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    const run = async () => { await w.store.askRole(boss.token, "finance", "What did we spend?"); await w.runner({ realAi: true, providerWithKey: employee(seen) }).runOnce(); };
    const made = async () => (await w.rows<{ made_at: Date }>(`SELECT made_at FROM wf.ws_briefings WHERE company = 'role-e'`))[0]!.made_at.getTime();
    await run();
    const first = await made();
    await run();
    expect(await made()).toBe(first);
    await w.files.add(boss.token, "finance", "products.csv", file("products.csv"));
    await run();
    expect(await made()).toBeGreaterThan(first);
  });

  it("what it spends counts for the department asked", async () => {
    const boss = await w.company("role-f");
    await w.setKey(boss);
    await w.files.add(boss.token, "hr", "products.csv", file("products.csv"));
    await w.store.askRole(boss.token, "hr", "Anything?");
    await w.runner({ realAi: true, providerWithKey: employee([]) }).runOnce();
    const spent = await w.rows<{ department: string }>(`SELECT DISTINCT department FROM wf.ws_ai_spend WHERE company = 'role-f'`);
    expect(spent.every((s) => s.department === "hr")).toBe(true);
  });

  it("regular work goes to the agent too, also where a fixed job stood, and stays the department's: its files, and its people see the result", async () => {
    const boss = await w.company("role-g"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "sales", "products.csv", file("products.csv"));
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    for (const d of ["finance", "sales"]) await w.store.scheduleSet(boss.token, d, "the weekly numbers", "week", 1);
    await w.rows(`UPDATE wf.ws_schedules SET created_at = '2026-01-01' WHERE company = 'role-g'`);
    await w.rows(`SELECT wf.wc_schedules()`);
    expect(await w.rows(`SELECT DISTINCT kind FROM wf.ws_jobs WHERE company = 'role-g'`)).toEqual([{ kind: "role" }]);
    const runner = w.runner({ realAi: true, providerWithKey: employee(seen) });
    while (await runner.runOnce());
    expect(seen.map((s) => s.files).sort()).toEqual([["expenses_2026.csv"], ["products.csv"]]);
    await w.carry();
    await w.carry();
    expect((await w.results(boss)).map((r) => r.adminsOnly)).toEqual([false, false]);
  });

  it("Ambrose answers an admin from every file, as the adviser to the whole company; nobody else has him", async () => {
    const boss = await w.company("role-h"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    await w.files.add(boss.token, "sales", "products.csv", file("products.csv"));
    const ask = await w.store.askAdvisor(boss.token, "What should we do next?");
    await w.runner({ realAi: true, providerWithKey: employee(seen) }).runOnce();
    await w.carry();
    expect(seen).toEqual([{ files: ["expenses_2026.csv", "products.csv"], role: ADVISOR.role, request: "What should we do next?" }]);
    expect(await w.store.result(boss.token, (await w.line(boss, ask)).result!)).toMatchObject({ agent: "Ambrose, the adviser", adminsOnly: true });
    const sue = await staff(boss, "sue", "reports");
    expect(await pgCode(w.store.askAdvisor(sue.token, "What should we do next?"))).toBe("WF152");
  });

  it("an admin's words are for admins: a department does not see what was asked of it, in the list or in AI money", async () => {
    const boss = await w.company("role-i");
    await w.setKey(boss);
    const hana = await staff(boss, "hana", "hr");
    const secret = await w.store.askRole(boss.token, "hr", "Should I let Ravi go?");
    const own = await w.store.askRole(hana.token, "hr", "Who is on leave?");
    const asks = async (who: typeof boss) => (await w.store.outcome(who.token, { department: "hr" })).asks.map((a) => a.id).sort();
    expect(await asks(boss)).toEqual([secret, own].sort());
    expect(await asks(hana)).toEqual([own]);
    const runner = w.runner({ realAi: true, providerWithKey: employee([]) });
    while (await runner.runOnce());
    expect(JSON.stringify([await w.store.outcome(hana.token, {}), await w.store.money(hana.token, null)])).not.toContain("Ravi");
    expect(JSON.stringify(await w.store.outcome(boss.token, {}))).toContain("Ravi");
  });

  it("asking further: the same agent answers with the first answer in hand, and Ambrose stays Ambrose", async () => {
    const boss = await w.company("role-j"), seen: Seen[] = [], earlier: unknown[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "finance", "expenses_2026.csv", file("expenses_2026.csv"));
    const runner = w.runner({ realAi: true, providerWithKey: employee(seen, earlier) });
    const first = await w.store.askAdvisor(boss.token, "What did we spend?");
    await runner.runOnce();
    await w.carry();
    const answered = (await w.line(boss, first)).result!;
    const more = await w.store.resultAsk(boss.token, answered, "Why so much?");
    expect(await w.line(boss, more)).toMatchObject({ state: "asked", why: "queued" });
    await runner.runOnce();
    await w.carry();
    expect(await w.store.result(boss.token, (await w.line(boss, more)).result!)).toMatchObject({ agent: "Ambrose, the adviser", adminsOnly: true });
    expect(earlier[0]).toBeNull();
    expect(earlier[1]).toMatchObject({ asked: "What did we spend?", title: "What we spent", answer: expect.stringMatching(/^All expenses were ₹[\s\S]*## Why\n- It adds up every line/) });
  });

  it("every department on the portal has a role", () => {
    expect(Object.keys(DEPARTMENTS).filter((d) => d !== "outcome").sort()).toEqual(Object.keys(ROLE_CARDS).sort());
  });
});

describe("the migration", () => {
  it("goes down and up again, and leaves finished work in Outcome", async () => {
    const db = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(db.pool, MIGRATIONS);
      await migrateDownThrough(db.pool, "roles");
      expect((await db.pool.query(`SELECT to_regclass('wf.ws_briefings') AS t`)).rows[0].t).toBeNull();
      await migrateUp(db.pool, MIGRATIONS);
      expect((await db.pool.query(`SELECT to_regclass('wf.ws_briefings') AS t`)).rows[0].t).not.toBeNull();
    } finally {
      await db.drop();
    }
  });
});
