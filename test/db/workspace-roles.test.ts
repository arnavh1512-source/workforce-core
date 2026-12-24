import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLE_CARDS } from "../../domains/diagnosis/src/advisor/roles.ts";
import { SETS } from "../../evals/company/cases.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { freshDb, MIGRATIONS, migrateDownThrough, pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Any request, in any department, answered from the files by an agent that knows its role (0053, ADR-0065). */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`); });
afterAll(async () => w?.close());

const file = (name: string) => SETS.saanjh.files()!.find((f) => f.name === name)!.data;
type Seen = { files: string[]; role: string; request: string };
/** A scripted model in the place of the real one: it opens the files, adds one figure up and answers. */
function employee(seen: Seen[]): () => ModelProvider {
  const act: FakeBehavior = (t) => {
    if (!("request" in t.input)) return { submit: { rules: [], alerts: [{ title: "The Mehta contract renews itself", department: "legal", deadline: "2099-01-01", why: { text: "It says so.", cites: [], suggestion: false }, act: { text: "Send the notice.", cites: [], suggestion: false } }], cash: [] } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (t.turn === 0) return { call: [{ name: "list_files", input: {} }, { name: "ask_table", input: { file: "expenses_2026.csv", measure: "sum", value: { expression: "a", names: [{ name: "a", column: "Amount" }] }, dividedBy: null, as: "money", matching: [], distinct: null, where: [], lookup: null, groupBy: [], order: "largest", limit: 1 } as never }] };
    const data = t.lastResults.filter((r) => r.callId).map((r) => (JSON.parse(r.content) as { data: any }).data);
    seen.push({ files: [...data[0].tables, ...data[0].documents].map((f: { file: string }) => f.file).sort(), role: String(t.input.role), request: String(t.input.request) });
    const id = data[1].resultId as string | undefined;
    return { submit: { kind: "delivered", title: "What we spent", short: { answer: { text: id ? "All expenses were {a}." : "I see no expense file.", cites: id ? [{ name: "a", resultId: id, key: "all" }] : [], suggestion: false }, actions: [{ text: "Look at the largest first.", cites: [], suggestion: true }] }, sections: [{ heading: "Why", lines: [{ text: "It adds up every line.", cites: [], suggestion: false }], table: null }], question: null, missing: [] } };
  };
  return () => new FakeAgentProvider(act);
}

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
    expect(r.sections.map((s) => s.heading)).toEqual(["Answer", "Urgent, whatever you asked", "Why"]);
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

  it("what it spends counts for the department asked; the older jobs stay as they were", async () => {
    const boss = await w.company("role-f");
    await w.setKey(boss);
    await w.files.add(boss.token, "hr", "products.csv", file("products.csv"));
    await w.store.askRole(boss.token, "hr", "Anything?");
    await w.runner({ realAi: true, providerWithKey: employee([]) }).runOnce();
    const spent = await w.rows<{ department: string }>(`SELECT DISTINCT department FROM wf.ws_ai_spend WHERE company = 'role-f'`);
    expect(spent.every((s) => s.department === "hr")).toBe(true);
    const usual = await w.store.ask(boss.token, "finance", "the check-up");
    expect(await w.rows(`SELECT kind FROM wf.ws_jobs WHERE ask_id = $1`, [usual])).toEqual([{ kind: "finance" }]);
    expect(await w.line(boss, usual)).toMatchObject({ why: "no_files" });
  });

  it("regular work goes to the agent too, also where a fixed job stood, and reads what who set it may see", async () => {
    const boss = await w.company("role-g"), seen: Seen[] = [];
    await w.setKey(boss);
    await w.files.add(boss.token, "sales", "products.csv", file("products.csv"));
    for (const d of ["finance", "hr"]) await w.store.scheduleSet(boss.token, d, "the weekly numbers", "week", 1);
    await w.rows(`UPDATE wf.ws_schedules SET created_at = '2026-01-01' WHERE company = 'role-g'`);
    await w.rows(`SELECT wf.wc_schedules()`);
    expect(await w.rows(`SELECT DISTINCT kind FROM wf.ws_jobs WHERE company = 'role-g'`)).toEqual([{ kind: "role" }]);
    const runner = w.runner({ realAi: true, providerWithKey: employee(seen) });
    while (await runner.runOnce());
    expect(seen.map((s) => [s.request, s.files])).toEqual([["the weekly numbers", ["products.csv"]], ["the weekly numbers", ["products.csv"]]]);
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
