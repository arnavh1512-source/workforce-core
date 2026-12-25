import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { holdAfterRestore } from "../../src/backup/hold.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Ambrose's regular report: nothing runs by itself, only what an admin switched on (0064, ADR-0076). */
let w: RunnerWorld;
type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const h = (who: Who) => tokenHash(who.token);
const call = <T = any>(fn: string, ...args: unknown[]) => w.api.member(fn, ...args) as Promise<T>;
const run = async (fn: string, ...args: unknown[]) => {
  const places = args.map((_, i) => "$" + (i + 1)).join(", ");
  return (await w.pool.query("SELECT wf." + fn + "(" + places + ") AS v", args)).rows[0].v;
};
const claim = () => run("wr_claim", "test", 60, true);
const work = (scope: string) =>
  JSON.stringify({ kind: "report", scope, title: "Master report", answer: "Sales held.", saving: "None.", nextStep: "Read.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Sales", text: "Sales held." }], agent: "Ambrose", level: "entry" });
const finish = (j: { job: string; fence: number; scope: string }) => run("wr_finish", j.job, j.fence, work(j.scope));

const set = (who: Who, question = "Today's master report", every = "day", day = 1) => call<string>("ws_schedule_set_advisor", h(who), question, every, day);
const list = (who: Who) => call<{ schedules: any[]; jobs: number; averageMicro: number | null }>("ws_advisor_schedules", h(who));
const make = async (at: string) => (await w.rows<{ n: number }>(`SELECT wf.wc_schedules($1::timestamptz) AS n`, [at]))[0]!.n;
const day = (ahead: number) => new Date(Date.now() + 5.5 * 3_600_000 + ahead * 86_400_000).toISOString().slice(0, 10);
const morning = (ahead: number) => `${day(ahead)}T07:00:00+05:30`;
const confirm = async (who: Who, action: string, target = "") => w.store.passwordConfirmed(who.token, await w.store.myPasswordHash(who.token), action, target, true);
const demote = (by: Who, who: Who) => call("ws_set_admin", h(by), who.id, false);
const disable = async (by: Who, who: Who) => {
  await confirm(by, "user_disable", who.id);
  await call("ws_disable_user", h(by), who.id);
};
const asks = (company: string) => w.rows<{ state: string; advisor: boolean; admins_only: boolean; department: string }>(
  `SELECT state, advisor, admins_only, department FROM wf.ws_asks WHERE company = $1 AND schedule_id IS NOT NULL ORDER BY created_at`, [company]);
const stoppedNotices = async (who: Who) => (await call<Array<{ kind: string }>>("ws_my_notices", h(who))).filter((n) => n.kind === "report_ended").length;

/** Two admins (boss and eve), and ria who is only in Reports, the department the report is kept with. */
async function company(id: string) {
  const boss = await w.company(id);
  await w.setKey(boss);
  const person = async (name: string, departments: string[]) => w.session(id, (await w.api.person({ token: h(boss), company: id }, name, departments)).email);
  const ria = await person("ria", ["reports"]);
  const eve = await person("eve", ["reports"]);
  await confirm(boss, "make_admin", eve.id);
  await call("ws_set_admin", h(boss), eve.id, true);
  return { boss, ria, eve };
}

/** Everything a person can list that could show the report or that it exists. */
async function sees(who: Who) {
  const outcome = await w.store.outcome(who.token, {});
  const reports = await w.store.outcome(who.token, { department: "reports" });
  const money = await call<{ jobs: unknown[]; departments: unknown[] }>("ws_money", h(who), null);
  const news = await call<{ new: Array<{ kind: string; text: string }>; read: Array<{ kind: string; text: string }> }>("ws_news", h(who));
  return {
    results: outcome.results.length,
    counted: outcome.departments.reduce((n, d) => n + d.count, 0),
    asks: outcome.asks.length + reports.asks.length,
    regular: (await w.store.schedules(who.token)).length,
    money: money.jobs.length + money.departments.length,
    notices: [...news.new, ...news.read].filter((n) => /^(result|work_ready|report_)/.test(n.kind)).length,
  };
}
const NOTHING = { results: 0, counted: 0, asks: 0, regular: 0, money: 0, notices: 0 };

beforeAll(async () => {
  w = await runnerWorld();
  await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
});
afterAll(async () => w?.close());
// Carriers and runners serve every company: one test's leftovers are not the next one's work.
afterEach(async () => {
  await w.rows(`UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE ended_at IS NULL`);
  await w.rows(`UPDATE wf.ws_jobs SET state = 'failed', reason = 'failed', lease_until = NULL WHERE state IN ('waiting', 'working')`);
  await w.rows(`UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL WHERE state IN ('asked', 'working')`);
});

describe("who may switch it on", () => {
  it("only an admin sets, lists and stops it; another company finds nothing", async () => {
    const { boss, ria } = await company("ar-a");
    const other = await w.company("ar-a2");
    for (const [every, d] of [["year", 1], ["day", 2], ["week", 8], ["month", 29], ["week", 0]] as const) expect(await pgCode(set(boss, "q", every, d)), `${every} ${d}`).toBe("WF153");
    expect(await pgCode(set(boss, "  "))).toBe("WF153");
    const id = await set(boss, "Today's master report", "week", 3);
    expect(await pgCode(set(ria))).toBe("WF152");
    expect(await pgCode(list(ria))).toBe("WF152");
    expect(await pgCode(call("ws_schedule_end", h(ria), id))).toBe("WF152");
    expect(await pgCode(call("ws_schedule_end", h(other), id))).toBe("WF151");
    expect((await list(other)).schedules).toEqual([]);
    const mine = await list(boss);
    expect(mine.schedules).toMatchObject([{ id, question: "Today's master report", every: "week", day: 3, by: "Boss", last: null }]);
    expect(mine.schedules[0].next).toMatch(/^\d{4}-\d\d-\d\d$/);
    expect(new Date(mine.schedules[0].next).getUTCDay()).toBe(3);
    expect(mine.averageMicro).toBeNull();
    // Not regular work of a department: no department page lists it, not for the admin either.
    expect(await w.store.schedules(boss.token)).toEqual([]);
    await call("ws_schedule_end", h(boss), id);
    expect((await list(boss)).schedules).toEqual([]);
    expect(await make(morning(8))).toBe(0);
  });

  it("the limit of ten is shared with the other regular work kept with Reports", async () => {
    const { boss } = await company("ar-b");
    for (let i = 0; i < 9; i++) await w.store.scheduleSet(boss.token, "reports", `r${i}`, "week", 1);
    await set(boss);
    expect(await pgCode(set(boss))).toBe("WF254");
    expect(await pgCode(w.store.scheduleSet(boss.token, "reports", "one more", "week", 1))).toBe("WF254");
    await w.store.scheduleSet(boss.token, "sales", "another department", "week", 1);
    await w.rows(`UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE company = 'ar-b'`);
  });
});

describe("what it makes", () => {
  it("is asked as Ambrose is: all files, for admins only; the others see nothing anywhere", async () => {
    const { boss, ria } = await company("ar-c");
    await w.files.add(boss.token, "hr", "payroll.csv", Buffer.from("name,pay\nPriya,90000\n"));
    await w.files.add(boss.token, "sales", "orders.csv", Buffer.from("a,b\n1,2\n"));
    await set(boss);
    expect(await make(morning(1))).toBe(1);
    expect(await asks("ar-c")).toEqual([{ state: "asked", advisor: true, admins_only: true, department: "reports" }]);
    expect(await sees(ria)).toEqual(NOTHING);
    const j = await claim();
    expect([j.scope, j.advisor, j.kind]).toEqual(["*", true, "role"]);
    const names = (await w.pool.query("SELECT name FROM wf.wr_files($1, $2) ORDER BY name", [j.job, j.fence])).rows.map((x) => x.name);
    expect(names).toEqual(["orders.csv", "payroll.csv"]);
    await finish(j);
    await w.carry();
    await w.rows(`INSERT INTO wf.ws_ai_spend (company, job_id, department, agent, model, cost_micro, test, at)
      SELECT company, id, 'reports', 'company-advisor', 'm', 1000, false, clock_timestamp() FROM wf.ws_jobs WHERE company = 'ar-c'`);
    expect(await sees(ria)).toEqual(NOTHING);
    const [r] = await w.results(boss);
    expect(r!.adminsOnly).toBe(true);
    expect(await pgCode(w.store.result(ria.token, r!.id))).toBe("WF151");
    expect((await call("ws_money_estimate", h(ria), "reports")).jobs).toBe(0);
    expect((await list(boss)).schedules[0].last).toMatchObject({ state: "arrived", result: r!.id });
  });

  it("says what one costs once five were made", async () => {
    const { boss } = await company("ar-d");
    await set(boss);
    for (let i = 1; i <= 5; i++) {
      expect(await make(morning(i))).toBe(1);
      const j = await claim();
      await w.rows(`INSERT INTO wf.ws_ai_spend (company, job_id, department, agent, model, cost_micro, test, at)
        VALUES ('ar-d', $1, 'reports', 'company-advisor', 'm', $2, false, clock_timestamp())`, [j.job, i * 1000]);
      await finish(j);
      if (i === 4) expect((await list(boss)).averageMicro).toBeNull();
    }
    expect((await list(boss)).averageMicro).toBe(3000);
    await w.carry();
  });

  it("once a period, also with two carriers at once; stopped or disabled gets none; after a stop only this period's", async () => {
    const { boss } = await company("ar-e");
    await set(boss);
    const two = await Promise.all([make(morning(1)), make(morning(1))]);
    expect(two[0]! + two[1]!).toBe(1);
    expect(await make(`${day(1)}T22:00:00+05:30`)).toBe(0);
    await call("ws_stop", h(boss), "why");
    expect(await make(morning(2))).toBe(0);
    await call("ws_start", h(boss), "");
    expect(await make(morning(9))).toBe(1);
    expect((await asks("ar-e")).length).toBe(2);
    await w.api.owner("ws_owner_disable_company", "owner", "ar-e");
    expect(await make(morning(10))).toBe(0);
  });
});

describe("it belongs to the admin who set it", () => {
  for (const [id, how, how2] of [["ar-f", demote, "stops being an admin"], ["ar-g", disable, "loses access"]] as const) {
    it(`who ${how2} while it waits: it ends, the request is cancelled, the other admins are told once`, async () => {
      const { boss, ria, eve } = await company(id);
      await set(eve);
      await set(eve, "This week's master report", "week", 1);
      await w.rows(`UPDATE wf.ws_schedules SET created_at = created_at - interval '40 days' WHERE company = $1`, [id]);
      expect(await make(morning(1))).toBe(2);
      await how(boss, eve);
      expect((await asks(id)).map((a) => a.state)).toEqual(["cancelled", "cancelled"]);
      expect((await list(boss)).schedules).toEqual([]);
      expect(await claim()).toBeNull();
      expect(await make(morning(8))).toBe(0);
      expect(await stoppedNotices(boss)).toBe(1);
      expect(await w.rows(`SELECT 1 FROM wf.ws_notices WHERE user_id = $1 AND kind = 'report_ended'`, [eve.id])).toEqual([]);
      expect(await sees(ria)).toEqual(NOTHING);
      if (how === demote) expect(await sees(eve)).toEqual(NOTHING);
    });
  }

  it("while it is being worked on: what comes of it reaches no one who is not an admin", async () => {
    const { boss, ria, eve } = await company("ar-h");
    await set(eve);
    expect(await make(morning(1))).toBe(1);
    const j = await claim();
    await demote(boss, eve);
    await finish(j);
    await w.carry();
    expect((await w.results(boss)).map((r) => r.adminsOnly)).toEqual([true]);
    expect(await sees(eve)).toEqual(NOTHING);
    expect(await sees(ria)).toEqual(NOTHING);
    expect(await stoppedNotices(boss)).toBe(1);
  });

  it("work handed back after that is not taken up again", async () => {
    const { boss, eve } = await company("ar-i");
    await set(eve);
    expect(await make(morning(1))).toBe(1);
    const j = await claim();
    await demote(boss, eve);
    await run("wr_release", j.job, j.fence);
    expect(await claim()).toBeNull();
    expect((await asks("ar-i")).map((a) => a.state)).toEqual(["cancelled"]);
  });

  it("another person losing their rights leaves it as it is", async () => {
    const { boss, eve } = await company("ar-j");
    await set(boss);
    await demote(boss, eve);
    expect((await list(boss)).schedules).toHaveLength(1);
    expect(await stoppedNotices(boss)).toBe(0);
    await w.rows(`UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE company = 'ar-j'`);
  });
});

// Last: a restore stops everything.
describe("after a restore", () => {
  it("behaves as other regular work: this round counts as done, and stays with the admins", async () => {
    const { boss, ria } = await company("ar-k");
    await set(boss);
    await w.store.scheduleSet(boss.token, "sales", "daily sales", "day", 1);
    const c = await w.db.pool.connect();
    try {
      await c.query("BEGIN");
      await holdAfterRestore(c, new Date().toISOString(), "test");
      await c.query("COMMIT");
    } finally { c.release(); }
    await w.rows(`SELECT wf.stop_lift(NULL, 'owner', 'checked', 'owner')`);
    expect(await make(`${day(0)}T23:00:00+05:30`)).toBe(0);
    expect((await asks("ar-k")).filter((a) => a.department === "reports")).toEqual([{ state: "cancelled", advisor: true, admins_only: true, department: "reports" }]);
    // A restore signs everybody out.
    expect((await sees(await w.session("ar-k", "ria@ar-k.test"))).asks).toBe(0);
    expect(await make(morning(1))).toBeGreaterThanOrEqual(2);
  });
});
