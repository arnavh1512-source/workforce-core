import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/db/migrate.ts";
import { ProviderError, type ModelProvider } from "../../src/providers/types.ts";
import { Crash, type Adapter, type RunnerOptions } from "../../src/workspace/runner.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { asRole, freshDb, MIGRATIONS, migrateDownThrough, pgCode } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** The AI money page's numbers (ADR-0059), with real AI switched on and a provider that is never called. */
let w: RunnerWorld;
beforeAll(async () => {
  w = await runnerWorld();
  await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
});
afterAll(async () => w?.close());

type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const code = (p: Promise<unknown>) => pgCode(p);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = (): ModelProvider => ({ id: "never", live: false, generate: async () => { throw new Error("not called"); } });
const work = (title = "Draft reply") => ({
  kind: "text", title, answer: "A reply is drafted.", saving: "Cannot be said yet.", nextStep: "Read it.",
  sources: [{ label: "The message you gave" }], sections: [{ heading: "Draft", text: "Hello" }], agent: "Front desk responder", level: "entry",
});
const call = async (c: Parameters<Adapter>[0], usd: number, how: "settle" | "release" | "lose" | "unknown" = "settle", model = "claude-sonnet-5-6") => {
  const r = await c.spend.spendReserve({ projectId: c.company, agent: "made-up-agent", model, worstUsd: usd * 2, ttlSeconds: 60 });
  if (!r.allowed) return false;
  const s = { reservationId: r.id!, projectId: c.company, objectiveId: null, taskId: null, fenceToken: null, agent: "made-up-agent", model, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd: usd, correlationId: "t:1" };
  if (how === "settle") await c.spend.spendSettle(s);
  if (how === "release") await c.spend.spendRelease(r.id!);
  if (how === "unknown") await c.spend.spendUnknown!(r.id!);
  return true;
};
const costing = (usd: number, title?: string): Adapter => async (c) => ((await call(c, usd)) ? { status: "answer", work: work(title) } : { status: "failed", reason: "spend_cap" });
const all = (a: Adapter): RunnerOptions["adapters"] => ({ finance: a, sales: a, reports: a, front_desk: a });
const run = (a: Adapter, o: Partial<RunnerOptions> = {}) => w.runner({ realAi: true, providerWithKey: never, adapters: all(a), ...o }).runOnce();

async function company(id: string) {
  const boss = await w.company(id);
  await w.setKey(boss);
  await w.store.runnerSetupSet(boss.token, "front_desk", [], "Open 9 to 5.", "");
  await w.choose(boss, "sales", [["leads.csv", "Name,City\nx,y\n"]], "made-up", "");
  return boss;
}
async function join(boss: Who, name: string, departments: string[]) {
  const p = await w.api.person({ token: tokenHash(boss.token), company: boss.company }, name, departments);
  return w.session(boss.company, p.email);
}
const job = async (who: Who, usd: number, department = "front_desk", question = `please ${usd}`) => {
  const ask = await w.ask(who, department, question);
  await run(costing(usd));
  await w.carry();
  return ask;
};
const money = (who: Who, month: string | null = null) => w.store.money(who.token, month);
const notices = async (who: Who) => (await w.store.myNotices(who.token)).filter((n) => n.kind.startsWith("ai_"));
const capAt = (company: string, usd: number) => w.rows(`SELECT wf.set_project_spend_cap($1, $2, 'test', 'op')`, [company, usd]);

describe("every dollar belongs to a job", () => {
  it("adds up each job once, in whole millionths, with the department and the model", async () => {
    const boss = await company("sums");
    await job(boss, 0.1);
    await job(boss, 0.2);
    await job(boss, 1.000001, "sales");
    const m = await money(boss);
    expect(m.total).toMatchObject({ monthMicro: 1_300_001, allMicro: 1_300_001, unmatchedMicro: 0 });
    expect(m.departments.map((d) => [d.department, d.micro, d.jobs])).toEqual([["sales", 1_000_001, 1], ["front_desk", 300_000, 2]]);
    expect(m.jobs).toHaveLength(3);
    expect(m.jobs[0]).toMatchObject({ department: "sales", micro: 1_000_001, test: false, unknown: false, question: "please 1.000001", state: "done", models: ["claude-sonnet-5-6"] });
    expect(m.jobs[0]!.results[0]).toMatchObject({ level: "entry", agent: "Front desk responder" });
    expect(m.jobs.reduce((n, j) => n + j.micro, 0)).toBe(m.total!.monthMicro);
  });

  it("a settlement sent twice is counted once, here and against the limit", async () => {
    const boss = await company("twice");
    await w.ask(boss, "front_desk");
    await run(async (c) => {
      const r = await c.spend.spendReserve({ projectId: c.company, agent: "a", model: "claude-sonnet-5-6", worstUsd: 1, ttlSeconds: 60 });
      const s = { reservationId: r.id!, projectId: c.company, objectiveId: null, taskId: null, fenceToken: null, agent: "a", model: "claude-sonnet-5-6", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd: 0.5, correlationId: "t:1" };
      await c.spend.spendSettle(s);
      await c.spend.spendSettle(s);
      return { status: "answer", work: work() };
    });
    expect((await money(boss)).total!.monthMicro).toBe(500_000);
    expect((await w.rows(`SELECT sum(cost_usd)::float8 AS s FROM wf.usage_records WHERE project_id = 'twice'`))[0]!.s).toBe(0.5);
  });

  it("a call given back costs nothing; a call whose usage is unknown counts at its worst and is marked", async () => {
    const boss = await company("unknown");
    await w.ask(boss, "front_desk");
    await run(async (c) => {
      await call(c, 0.1, "release");
      await call(c, 0.2, "unknown");
      return { status: "answer", work: work() };
    });
    const m = await money(boss);
    expect(m.total!.monthMicro).toBe(400_000);
    expect(m.jobs[0]).toMatchObject({ micro: 400_000, unknown: true });
    expect((await w.rows(`SELECT count(*)::int AS n FROM wf.ws_ai_open`))[0]!.n).toBe(0);
  });

  it("a provider that times out is counted at the worst case by a real pipeline", async () => {
    const boss = await company("timeout");
    await w.finance(boss);
    await w.ask(boss, "finance");
    let tries = 0;
    await w.runner({ realAi: true, providerWithKey: () => ({ id: "slow", live: false, generate: async () => { tries++; throw new ProviderError("timeout", "request timed out"); } }) }).runOnce();
    const rows = await w.rows<{ n: number; micro: string }>(`SELECT count(*)::int AS n, sum(cost_micro) AS micro FROM wf.ws_ai_spend WHERE company = 'timeout' AND unknown`);
    expect(tries).toBeGreaterThan(0);
    expect(rows[0]!.n).toBe(tries);
    expect(Number(rows[0]!.micro)).toBeGreaterThan(0);
  });

  it("a refusal before any work costs nothing", async () => {
    const boss = await company("refused");
    await w.finance(boss);
    await w.ask(boss, "finance");
    await w.runner({ realAi: true, providerWithKey: () => ({ id: "no", live: false, generate: async () => { throw new ProviderError("auth", "401"); } }) }).runOnce();
    expect((await money(boss)).total!.monthMicro).toBe(0);
  });

  it("a runner that dies in a call leaves it counted once at its worst, and the retry counted once", async () => {
    const boss = await company("died");
    await w.ask(boss, "front_desk");
    await expect(run(async (c) => { await call(c, 0.3, "lose"); throw new Crash(); }, { leaseSeconds: 1 })).rejects.toBeInstanceOf(Crash);
    expect((await money(boss)).total!.monthMicro).toBe(0); // still its lease: the call may yet answer
    await sleep(1100);
    await run(costing(0.1));
    // The runner itself counted it, before anyone opened a page, and freed what was held against the limit.
    expect((await w.rows(`SELECT sum(cost_micro)::int AS m FROM wf.ws_ai_spend WHERE company = 'died'`))[0]!.m).toBe(700_000);
    expect((await w.rows(`SELECT count(*)::int AS n FROM wf.spend_reservations WHERE project_id = 'died'`))[0]!.n).toBe(0);
    await run(costing(0.1));
    const m = await money(boss);
    expect(m.total!.monthMicro).toBe(700_000);
    expect(m.jobs).toHaveLength(1);
    expect(m.jobs[0]).toMatchObject({ micro: 700_000, unknown: true });
  });

  it("test runs are kept apart, at no cost", async () => {
    const boss = await company("pretend");
    await w.ask(boss, "front_desk");
    await w.runner({ adapters: all(costing(0.9)) }).runOnce();
    const m = await money(boss);
    expect(m.total).toMatchObject({ monthMicro: 0, testJobs: 1 });
    expect(m.jobs[0]).toMatchObject({ test: true, micro: 0 });
  });

  it("a call of the company that no job made is shown as not matched, never hidden", async () => {
    const boss = await company("loose");
    await w.rows(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd, correlation_id) VALUES ('loose', 'a', 'claude-haiku-5-5', 1, 1, 0.25, 'sales:x')`);
    await job(boss, 0.1);
    const m = await money(boss);
    expect(m.total).toMatchObject({ monthMicro: 350_000, unmatchedMicro: 250_000 });
    expect(m.jobs.reduce((n, j) => n + j.micro, 0) + m.total!.unmatchedMicro).toBe(m.total!.monthMicro);
  });

  it("another company's job id in a record matches nothing", async () => {
    const [a, b] = [await company("forge-a"), await company("forge-b")];
    await job(b, 0.1);
    const theirs = (await w.rows(`SELECT id FROM wf.ws_jobs WHERE company = 'forge-b'`))[0]!.id;
    await w.rows(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd, correlation_id) VALUES ('forge-a', 'a', 'claude-haiku-5-5', 1, 1, 0.25, $1)`, [`wsjob:${theirs}:r:00000000-0000-4000-8000-000000000001:x`]);
    expect((await money(a)).total).toMatchObject({ monthMicro: 250_000, unmatchedMicro: 250_000 });
    expect((await money(b)).total!.monthMicro).toBe(100_000);
  });

  it("months are counted apart, and since the key was set keeps all", async () => {
    const boss = await company("months");
    await job(boss, 0.1);
    await w.rows(`UPDATE wf.ws_ai_spend SET at = '2026-10-31 23:59:00+00' WHERE company = 'months'`);
    await job(boss, 0.2);
    const now = await money(boss);
    expect(now.total).toMatchObject({ monthMicro: 200_000, allMicro: 300_000 });
    expect(now.months).toContain("2026-10");
    const then = await money(boss, "2026-10");
    expect(then.total!.monthMicro).toBe(100_000);
    expect(then.jobs.map((j) => j.micro)).toEqual([100_000]);
  });
});

describe("who sees what", () => {
  it("staff see their departments' jobs and no total, limit or credit", async () => {
    const boss = await company("staff");
    await job(boss, 0.1);
    await job(boss, 0.5, "sales", "secret sales question");
    await w.rows(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('staff', 'a', 'claude-haiku-5-5', 1, 1, 0.25)`);
    await w.store.moneySet(boss.token, "credit_loaded", 50_000_000, "2026-12-01");
    const fay = await join(boss, "fay", ["front_desk"]);
    const m = await money(fay);
    expect([m.total, m.limit, m.credit]).toEqual([null, null, null]);
    expect(m.departments.map((d) => d.department)).toEqual(["front_desk"]);
    expect(m.jobs.map((j) => j.department)).toEqual(["front_desk"]);
    expect(JSON.stringify(m)).not.toMatch(/secret sales|sales|unmatched/i);
    const none = await join(boss, "nil", []);
    expect((await money(none)).jobs).toEqual([]);
    expect(await code(w.store.moneySet(fay.token, "limit", 1_000_000, null))).toBe("WF152");
    expect(await code(w.store.moneyUndo(fay.token, "credit"))).toBe("WF152");
  });

  it("another company's money never appears", async () => {
    const [a, b] = [await company("iso-a"), await company("iso-b")];
    await job(b, 0.7, "front_desk", "beta only words");
    const m = await money(a);
    expect(m.total).toMatchObject({ monthMicro: 0, allMicro: 0 });
    expect(JSON.stringify(m)).not.toContain("beta only words");
  });

  it("a job whose result is for admins only is not named to others, and has no link", async () => {
    const boss = await company("hidden");
    await job(boss, 0.2, "front_desk", "who is underpaid");
    await w.rows(`UPDATE wf.ws_results SET admins_only = true WHERE company = 'hidden'`);
    const fay = await join(boss, "fay", ["front_desk"]);
    const [j] = (await money(fay)).jobs;
    expect(j).toMatchObject({ question: null, hidden: true, results: [], micro: 200_000 });
    expect((await money(boss)).jobs[0]).toMatchObject({ question: "who is underpaid", hidden: false });
  });

  it("the result's cost is for those who may open it, the estimate for those in the department", async () => {
    const boss = await company("line");
    await job(boss, 0.2);
    const [r] = await w.results(boss);
    expect(await w.store.moneyResult(boss.token, r!.id)).toEqual({ micro: 200_000, test: false, unknown: false, shared: 1 });
    const sid = await join(boss, "sid", ["sales"]);
    expect(await code(w.store.moneyResult(sid.token, r!.id))).toBe("WF151");
    expect(await code(w.store.moneyEstimate(sid.token, "front_desk"))).toBe("WF151");
    const other = await company("line-b");
    expect(await code(w.store.moneyResult(other.token, r!.id))).toBe("WF151");
  });

  it("the estimate is this company's own average only from five real jobs", async () => {
    const [boss, other] = [await company("five"), await company("five-b")];
    for (let i = 0; i < 9; i++) await job(other, 3);
    for (const usd of [0.1, 0.2, 0.3, 0.4]) await job(boss, usd);
    await w.ask(boss, "front_desk");
    await w.runner({ adapters: all(costing(9)) }).runOnce(); // a test run is not a price
    expect(await w.store.moneyEstimate(boss.token, "front_desk")).toEqual({ jobs: 4, averageMicro: null });
    await job(boss, 0.5);
    expect(await w.store.moneyEstimate(boss.token, "front_desk")).toEqual({ jobs: 5, averageMicro: 300_000 });
  });

  it("the owner gets the limit and the percent used, nothing else", async () => {
    const boss = await company("owned");
    await job(boss, 25, "front_desk", "owner must not read this");
    const all = await w.api.owner("ws_owner_ai_money");
    expect(all.owned).toEqual({ capMicro: 100_000_000, percent: 25 });
    expect(JSON.stringify(all)).not.toContain("owner must not read");
    expect(await asRole(w.db.pool, "wf_member", (c) => code(c.query(`SELECT wf.ws_owner_ai_money()`)))).toBe("42501");
    for (const t of ["ws_ai_spend", "ws_ai_settings", "ws_ai_open", "ws_ai_warned", "ws_ai_hold"]) {
      for (const role of ["wf_member", "wf_human", "wf_worker", "wf_orchestrator"]) expect(await asRole(w.db.pool, role, (c) => code(c.query(`SELECT * FROM wf.${t}`))), `${role} ${t}`).toBe("42501");
      expect(await code(w.pool.query(`SELECT * FROM wf.${t}`)), t).toBe("42501");
    }
  });
});

describe("what is left", () => {
  it("shows no guess without an entry, and 'loaded' counts what was measured from that day", async () => {
    const boss = await company("credit");
    expect((await money(boss)).credit).toBeNull();
    await job(boss, 1);
    await w.rows(`UPDATE wf.ws_ai_spend SET at = '2026-11-30 18:00:00+00' WHERE company = 'credit'`); // 30 November in India
    await job(boss, 2);
    await w.store.moneySet(boss.token, "credit_loaded", 10_000_000, "2026-12-01");
    expect((await money(boss)).credit).toMatchObject({ how: "credit_loaded", amountMicro: 10_000_000, day: "2026-12-01", usedMicro: 2_000_000, leftMicro: 8_000_000 });
    // Looked up in the Console: from that moment.
    await w.store.moneySet(boss.token, "credit_left", 5_000_000, null);
    expect((await money(boss)).credit).toMatchObject({ how: "credit_left", usedMicro: 0, leftMicro: 5_000_000 });
    await job(boss, 1.5);
    expect((await money(boss)).credit).toMatchObject({ usedMicro: 1_500_000, leftMicro: 3_500_000 });
    await w.store.moneyUndo(boss.token, "credit");
    expect((await money(boss)).credit).toMatchObject({ how: "credit_loaded", leftMicro: 10_000_000 - 3_500_000 });
    await w.store.moneyUndo(boss.token, "credit");
    expect((await money(boss)).credit).toBeNull();
    expect(await code(w.store.moneyUndo(boss.token, "credit"))).toBe("WF286");
    expect((await w.store.listChanges(boss.token, null)).filter((c) => c.action.startsWith("ai_money")).map((c) => c.action)).toEqual(["ai_money_undone", "ai_money_undone", "ai_money_credit", "ai_money_credit"]);
  });

  it("refuses amounts and dates that make no sense", async () => {
    const boss = await company("silly");
    for (const [what, amount, day] of [["credit_loaded", -1, "2026-12-01"], ["credit_loaded", 1, null], ["credit_loaded", 1, "2031-01-01"], ["credit_left", 2_000_000_000_000, null], ["rate", 5, "2026-12-01"], ["rate", 8350, null], ["limit", -5, null], ["other", 1, null]] as const) {
      expect(await code(w.store.moneySet(boss.token, what, amount, day)), `${what} ${amount} ${day}`).toBe("WF285");
    }
  });

  it("keeps the rupee rate with its date", async () => {
    const boss = await company("rupee");
    expect((await money(boss)).rate).toBeNull();
    await w.store.moneySet(boss.token, "rate", 8350, "2026-12-20");
    expect((await money(boss)).rate).toEqual({ paise: 8350, day: "2026-12-20" });
    expect((await money(await join(boss, "fay", ["sales"]))).rate).toEqual({ paise: 8350, day: "2026-12-20" });
  });

  it("a company limit can only be at or below what the owner allows, and stops like the cap", async () => {
    const boss = await company("own-limit");
    expect((await money(boss)).limit).toMatchObject({ capMicro: 100_000_000, ceilingMicro: 100_000_000, ownMicro: null });
    expect(await code(w.store.moneySet(boss.token, "limit", 101_000_000, null))).toBe("WF287");
    await w.store.moneySet(boss.token, "limit", 2_000_000, null);
    expect((await money(boss)).limit).toMatchObject({ capMicro: 2_000_000, ownMicro: 2_000_000 });
    await capAt("own-limit", 1);
    expect((await money(boss)).limit).toMatchObject({ capMicro: 1_000_000, ceilingMicro: 1_000_000 });
    await capAt("own-limit", 50);
    expect((await money(boss)).limit!.capMicro).toBe(2_000_000);
    await w.store.moneyUndo(boss.token, "limit");
    expect((await money(boss)).limit).toMatchObject({ capMicro: 50_000_000, ownMicro: null });
  });
});

describe("warnings and waiting", () => {
  it("tells the admins once at 50, 80 and 100 percent, and not the staff", async () => {
    const boss = await company("warned");
    const fay = await join(boss, "fay", ["front_desk"]);
    await capAt("warned", 10);
    await job(boss, 4);
    expect(await notices(boss)).toHaveLength(0);
    await job(boss, 1);
    await job(boss, 0.5);
    expect((await notices(boss)).map((n) => n.text)).toEqual([expect.stringContaining("50%")]);
    await job(boss, 2);
    await job(boss, 0.6); // 8.1 of 10
    await job(boss, 0.1);
    expect(await notices(boss)).toHaveLength(2);
    await w.rows(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('warned', 'a', 'claude-haiku-5-5', 1, 1, 2)`);
    await w.rows(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('warned', 'a', 'claude-haiku-5-5', 1, 1, 1)`);
    expect(await notices(boss)).toHaveLength(3);
    expect(await notices(fay)).toHaveLength(0);
    expect((await w.rows(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE user_id = $1 AND kind LIKE 'ai_%'`, [fay.id]))[0]!.n).toBe(0);
    // No longer an admin: the money notices are not shown to them.
    const second = await join(boss, "two", ["front_desk"]);
    await w.api.member("ws_set_admin", tokenHash(boss.token), second.id, true);
    await w.api.member("ws_set_admin", tokenHash(second.token), boss.id, false);
    expect(await notices(boss)).toHaveLength(0);
  });

  it("warns once when the credit is below $2 or an average week", async () => {
    const boss = await company("low");
    await w.store.moneySet(boss.token, "credit_left", 40_000_000, null);
    await job(boss, 7); // a week's work: 7
    expect(await notices(boss)).toHaveLength(0);
    await job(boss, 21);
    await job(boss, 6); // 34 of 40 used in one week: 6 left, less than a week
    await job(boss, 0.1);
    expect((await notices(boss)).filter((n) => n.kind === "ai_credit")).toHaveLength(1);
    const small = await company("small");
    await w.store.moneySet(small.token, "credit_left", 2_100_000, null);
    await job(small, 0.05);
    expect((await notices(small)).filter((n) => n.kind === "ai_credit")).toHaveLength(0);
    await job(small, 0.1);
    expect((await notices(small)).filter((n) => n.kind === "ai_credit")).toHaveLength(1);
  });

  it("at the limit, jobs wait and run once the limit is raised", async () => {
    const boss = await company("waits");
    await capAt("waits", 1);
    await job(boss, 0.45);
    const second = await w.ask(boss, "front_desk");
    const third = await w.ask(boss, "front_desk");
    await run(costing(0.4)); // worst case 0.8 does not fit beside 0.45
    expect(await w.line(boss, second)).toMatchObject({ state: "asked", why: "spend_cap" });
    expect(await w.line(boss, third)).toMatchObject({ state: "asked", why: "spend_cap" });
    expect((await money(boss)).limit!.waiting).toBe(true);
    expect((await w.rows(`SELECT state, attempts FROM wf.ws_jobs WHERE company = 'waits' AND ask_id = $1`, [second]))[0]).toEqual({ state: "waiting", attempts: 0 });
    expect((await notices(boss)).some((n) => n.text.includes("wait"))).toBe(true);
    await capAt("waits", 5);
    expect(await w.line(boss, second)).toMatchObject({ why: "queued" });
    await run(costing(0.4));
    await w.carry();
    expect(await w.line(boss, third)).toMatchObject({ state: "arrived" });
    expect((await money(boss)).total!.monthMicro).toBe(1_250_000);
  });
});

describe("the database", () => {
  it("rolls back to what 0050 was, and up again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS);
      const api = calls(d.pool);
      await api.company("back");
      await migrateDownThrough(d.pool, "ai_money");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'wf'::regnamespace AND relname LIKE 'ws_ai_%' AND relname NOT LIKE 'ws_ai_keys%'`)).rows[0].n).toBe(0);
      await d.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('back', 'a', 'm', 0, 0, 1.5)`);
      await migrateUp(d.pool, MIGRATIONS);
      // What was spent before is there, as not matched.
      expect((await d.pool.query(`SELECT cost_micro::int AS m, job_id FROM wf.ws_ai_spend WHERE company = 'back'`)).rows).toEqual([{ m: 1_500_000, job_id: null }]);
    } finally {
      await d.drop();
    }
  });
});
