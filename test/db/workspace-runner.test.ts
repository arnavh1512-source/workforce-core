import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runnerLoginProblems } from "../../src/workspace/store.ts";
import { Crash, type CrashPoint } from "../../src/workspace/runner.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { baseConfig, freshDb, MIGRATIONS, migrateDownThrough, pgCode } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** The department agents' runner (ADR-0057) with the Finance department, on its own database login. */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); });
afterAll(async () => w?.close());

const code = (p: Promise<unknown>) => pgCode(p);
const count = async (sql: string, args: unknown[]) => (await w.rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, args))[0]!.n;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("Finance, from asking to Outcome", () => {
  it("waits for a key and for files, runs once, and arrives marked as a test", async () => {
    const boss = await w.company("fin-a");
    const ask = await w.ask(boss, "finance");
    expect(await w.line(boss, ask)).toMatchObject({ state: "asked", why: "no_key" });
    expect(await w.runner().runOnce()).toBe(0);
    await w.setKey(boss);
    expect(await w.line(boss, ask)).toMatchObject({ why: "no_files" });
    expect(await w.runner().runOnce()).toBe(0);
    await w.finance(boss);
    expect(await w.line(boss, ask)).toMatchObject({ why: "queued" });
    expect(await w.runner().runOnce()).toBe(1);
    expect(await w.line(boss, ask)).toMatchObject({ state: "being_carried" });
    await w.carry();
    const line = await w.line(boss, ask);
    expect(line).toMatchObject({ state: "arrived" });
    const [result] = await w.results(boss);
    expect(result).toMatchObject({ department: "finance", standIn: true, id: line.result });
    expect(await w.store.result(boss.token, result!.id)).toMatchObject({ standIn: true });
    expect(await w.runner().runOnce()).toBe(0);
    expect([await count("wf.diag_reports WHERE project_id = $1", ["fin-a"]), await count("wf.ws_results WHERE company = $1", ["fin-a"])]).toEqual([1, 1]);
  });

  it("a question about a result does not run the job again", async () => {
    const boss = await w.company("asker");
    await w.setKey(boss);
    await w.finance(boss);
    await w.ask(boss, "finance");
    await w.runner().runOnce();
    await w.carry();
    const [r] = await w.results(boss);
    await w.rows(`UPDATE wf.ws_results SET admins_only = false WHERE company = 'asker'`);
    const question = await w.store.resultAsk(boss.token, r!.id, "why this figure?");
    expect(await w.line(boss, question)).toMatchObject({ state: "asked", why: "no_answerer" });
    expect(await w.runner().runOnce()).toBe(0);
  });

  it("regular work starts it too", async () => {
    const boss = await w.company("fin-reg");
    await w.setKey(boss);
    await w.finance(boss);
    await w.store.scheduleSet(boss.token, "finance", "the weekly check-up", "week", 1);
    await w.rows(`UPDATE wf.ws_schedules SET created_at = '2026-01-01' WHERE company = 'fin-reg'`);
    await w.rows(`SELECT wf.wc_schedules()`);
    expect(await w.runner().runOnce()).toBe(1);
    expect((await w.rows(`SELECT state FROM wf.ws_jobs WHERE company = 'fin-reg'`)).map((r) => r.state)).toEqual(["done"]);
  });

  it.each<CrashPoint>(["claimed", "made", "finish"])("a crash at %s is taken up again and makes the report once", async (at) => {
    const boss = await w.company(`crash-${at}`);
    await w.setKey(boss);
    await w.finance(boss);
    const ask = await w.ask(boss, "finance");
    const dying = w.runner({ leaseSeconds: 1, crash: (p) => { if (p === at) throw new Crash(); } });
    await expect(dying.runOnce()).rejects.toBeInstanceOf(Crash);
    expect((await w.rows(`SELECT state FROM wf.ws_jobs WHERE company = $1`, [boss.company]))[0]!.state).toBe("working");
    // Still its lease: nobody else takes it.
    expect(await w.runner().runOnce()).toBe(0);
    await sleep(1100);
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await w.line(boss, ask)).toMatchObject({ state: "arrived" });
    expect([await count("wf.diag_reports WHERE project_id = $1", [boss.company]), await count("wf.ws_results WHERE company = $1", [boss.company])]).toEqual([1, 1]);
    expect((await w.results(boss))[0]).toMatchObject({ standIn: true });
  });

  it("is given up after three lost runners, and says so", async () => {
    const boss = await w.company("thrice");
    await w.setKey(boss);
    await w.finance(boss);
    const ask = await w.ask(boss, "finance");
    for (let i = 0; i < 3; i++) {
      await expect(w.runner({ leaseSeconds: 0.3, crash: () => { throw new Crash(); } }).runOnce()).rejects.toBeInstanceOf(Crash);
      await sleep(400);
    }
    expect(await w.runner().runOnce()).toBe(0);
    expect(await w.line(boss, ask)).toMatchObject({ state: "failed", why: "crashed" });
  });

  it("a runner that lost its job can write nothing about it", async () => {
    const boss = await w.company("fence");
    await w.setKey(boss);
    await w.finance(boss);
    await w.ask(boss, "finance");
    const claim = async (who: string, lease: number) => (await w.pool.query(`SELECT wf.wr_claim($1, $2, false) AS v`, [who, lease])).rows[0].v;
    const old = await claim("one", 0.2);
    expect(await claim("two", 60)).toBeNull();
    await sleep(300);
    const fresh = await claim("two", 60);
    expect(fresh.job).toBe(old.job);
    for (const sql of [`SELECT wf.wr_finish($1, $2, NULL)`, `SELECT wf.wr_fail($1, $2, 'failed')`, `SELECT wf.wr_release($1, $2)`, `SELECT wf.wr_renew($1, $2, 60)`, `SELECT * FROM wf.wr_files($1, $2)`, `SELECT * FROM wf.wr_ai_key($1, $2)`]) {
      expect(await code(w.pool.query(sql, [old.job, old.fence])), sql).toBe("WF272");
    }
    await w.pool.query(`SELECT wf.wr_release($1, $2)`, [fresh.job, fresh.fence]);
    await w.rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = 'fence'`);
  });

  it("takes the companies in turn, one job of each at a time", async () => {
    const [big, small] = [await w.company("big-co"), await w.company("small-co")];
    for (const c of [big, small]) {
      await w.setKey(c);
      await w.finance(c);
    }
    for (let i = 0; i < 3; i++) await w.ask(big, "finance");
    for (let i = 0; i < 2; i++) await w.ask(small, "finance");
    const claim = async () => (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v;
    const finish = (j: { job: string; fence: number }) => w.pool.query(`SELECT wf.wr_finish($1, $2, NULL)`, [j.job, j.fence]);
    const [first, second] = [await claim(), await claim()];
    expect([first.company, second.company]).toEqual(["big-co", "small-co"]);
    expect(await claim()).toBeNull(); // both have one at work
    await finish(first);
    await finish(second);
    const order: string[] = [];
    for (let j = await claim(); j; j = await claim()) {
      order.push(j.company);
      await finish(j);
    }
    expect(order).toEqual(["big-co", "small-co", "big-co"]);
  });

  it("waits while agents are stopped, and a stop in the middle loses nothing", async () => {
    const boss = await w.company("stopper");
    await w.setKey(boss);
    await w.finance(boss);
    const ask = await w.ask(boss, "finance");
    await w.store.stopAgents(boss.token, "test");
    expect(await w.line(boss, ask)).toMatchObject({ state: "asked", why: "stopped" });
    expect((await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v).toBeNull();
    expect(await w.runner().runOnce()).toBe(0);
    await w.store.startAgents(boss.token, "");
    // Stopped after it was claimed: put back, no try used.
    expect(await w.runner({ adapters: { finance: async (c) => {
      await w.store.stopAgents(boss.token, "now");
      await c.task();
      return { status: "done" };
    } } }).runOnce()).toBe(0);
    expect((await w.rows(`SELECT state, attempts FROM wf.ws_jobs WHERE company = 'stopper'`))[0]).toEqual({ state: "waiting", attempts: 0 });
    await w.store.startAgents(boss.token, "");
    expect(await w.runner().runOnce()).toBe(1);
  });

  it("an answer that is ready when agents are stopped is not stored", async () => {
    const boss = await w.company("late-stop");
    await w.setKey(boss);
    await w.finance(boss);
    await w.ask(boss, "finance");
    await w.runner({ adapters: { finance: async () => {
      await w.store.stopAgents(boss.token, "now");
      return { status: "answer", work: { title: "x" } };
    } } }).runOnce();
    expect((await w.rows(`SELECT state, attempts FROM wf.ws_jobs WHERE company = 'late-stop'`))[0]).toEqual({ state: "waiting", attempts: 0 });
    expect(await count("wf.ws_errands WHERE company = $1", ["late-stop"])).toBe(0);
    await w.store.startAgents(boss.token, "");
    await w.rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = 'late-stop'`);
  });

  it("does not run what was cancelled, or a disabled company's work", async () => {
    const [a, b] = [await w.company("cancelled-co"), await w.company("gone-co")];
    for (const c of [a, b]) {
      await w.setKey(c);
      await w.finance(c);
    }
    await w.store.askCancel(a.token, await w.ask(a, "finance"));
    await w.ask(b, "finance");
    await w.api.owner("ws_owner_disable_company", "owner", "gone-co");
    expect(await w.runner().runOnce()).toBe(0);
  });

  it("reads only the chosen files that are still in the department", async () => {
    const boss = await w.company("chosen");
    await w.setKey(boss);
    const [kept, moved] = await w.choose(boss, "finance", [["kept.csv", "a,b\n1,2\n"], ["moved.csv", "a,b\n3,4\n"]], "", "cafe");
    await w.files.add(boss.token, "finance", "not chosen.csv", Buffer.from("a,b\n5,6\n"));
    await w.files.move(boss.token, moved!, "hr");
    await w.ask(boss, "finance");
    const read: string[] = [];
    await w.runner({ adapters: { finance: async (c) => (read.push(...(await c.files()).map((f) => f.name)), { status: "failed", reason: "no_data" }) } }).runOnce();
    expect([read, !!kept]).toEqual([["kept.csv"], true]);
  });

  it("a lock left by a runner that died does not outlast its lease", async () => {
    const boss = await w.company("locked");
    await w.setKey(boss);
    await w.finance(boss);
    await w.ask(boss, "finance");
    await expect(w.runner({ leaseSeconds: 1, adapters: { finance: async (c) => {
      expect(await c.ownership.ownClaim("diag_run", c.company, "run", c.owner, 2700)).not.toBeNull();
      throw new Crash();
    } } }).runOnce()).rejects.toBeInstanceOf(Crash);
    await sleep(1100);
    expect(await w.runner().runOnce()).toBe(1);
    expect((await w.rows(`SELECT state FROM wf.ws_jobs WHERE company = 'locked'`))[0]).toEqual({ state: "done" });
  });

  it("stops at the monthly cap and says why", async () => {
    const boss = await w.company("capped");
    await w.setKey(boss);
    await w.finance(boss);
    const ask = await w.ask(boss, "finance");
    await w.rows(`SELECT wf.set_project_spend_cap('capped', 0, 'test', 'op')`);
    await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
    try {
      expect(await w.runner().runOnce()).toBe(1);
    } finally {
      await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'observe', 'test')`);
    }
    expect(await w.line(boss, ask)).toMatchObject({ state: "failed", why: "spend_cap" });
    expect(await count("wf.diag_reports WHERE project_id = $1", ["capped"])).toBe(0);
  });
});

describe("who may do what", () => {
  it("the runner starts only on a login of its own", async () => {
    expect(await runnerLoginProblems(w.pool)).toEqual([]);
    expect((await runnerLoginProblems(w.db.pool)).length).toBeGreaterThan(0);
    const member = new pg.Pool({ ...baseConfig(), database: w.db.name, max: 1, options: "-c role=wf_member" });
    try {
      expect((await runnerLoginProblems(member)).length).toBeGreaterThan(0);
    } finally {
      await member.end();
    }
  });

  it("the runner reads no table of the workspace, and the site cannot call it", async () => {
    for (const t of ["ws_ai_keys", "ws_blobs", "ws_file_keys", "ws_files", "ws_asks", "ws_jobs", "ws_users"]) expect(await code(w.pool.query(`SELECT * FROM wf.${t}`)), t).toBe("42501");
    const fns = await w.rows<{ proname: string; member: boolean; human: boolean; worker: boolean; runner: boolean }>(
      `SELECT proname, has_function_privilege('wf_member', oid, 'EXECUTE') AS member, has_function_privilege('wf_human', oid, 'EXECUTE') AS human,
              has_function_privilege('wf_worker', oid, 'EXECUTE') AS worker, has_function_privilege('wf_runner', oid, 'EXECUTE') AS runner
         FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '^(_?wr_|workspace_job_)'`);
    for (const f of fns) expect(f).toEqual({ proname: f.proname, member: false, human: false, worker: false, runner: f.proname.startsWith("wr_") });
    expect((await w.rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND has_function_privilege('wf_runner', oid, 'EXECUTE') AND proname ~ '^ws_'`)).map((r) => r.proname)).toEqual(["ws_spend_cap_enforced"]);
  });

  it("another company's or department's file cannot be chosen", async () => {
    const [a, b] = [await w.company("own-a"), await w.company("own-b")];
    const [theirs] = await w.choose(b, "finance", [["x.csv", "Date,Amount\n2026-12-01,5\n"]], "", "cafe");
    expect(await code(w.store.runnerSetupSet(a.token, "finance", [theirs!], "", "cafe"))).toBe("WF151");
    const sales = await w.files.add(a.token, "sales", "l.csv", Buffer.from("Name,City\nx,y\n"));
    expect(await code(w.store.runnerSetupSet(a.token, "finance", [sales], "", "cafe"))).toBe("WF151");
    expect(await code(w.store.runnerSetupSet(a.token, "hr", [], "", ""))).toBe("WF273");
  });

  it("a change to the setup can be undone", async () => {
    const boss = await w.company("undoer");
    expect(await code(w.store.runnerSetupUndo(boss.token, "finance"))).toBe("WF271");
    const ids = await w.finance(boss);
    await w.store.runnerSetupSet(boss.token, "finance", [], "", "retail");
    await w.store.runnerSetupUndo(boss.token, "finance");
    const s = await w.store.runnerSetup(boss.token, "finance");
    expect([s.sector, s.files.filter((f) => f.chosen).map((f) => f.id).sort()]).toEqual(["cafe", [...ids].sort()]);
  });
});

describe("rollback", () => {
  it("removes the keys, the setups and the jobs with data in place, and applies again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS);
      const x = calls(d.pool);
      const boss = await x.company("roll");
      await x.member("ws_ask", boss.token, "finance", "q");
      await migrateDownThrough(d.pool, "company_keys_and_runner");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '^(_?wr_|workspace_job_|ws_ai_key|ws_runner_|ws_spend_cap|ws_owner_ai)'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT to_regclass('wf.ws_ai_keys') AS a, to_regclass('wf.ws_jobs') AS b`)).rows[0]).toEqual({ a: null, b: null });
      await x.member("ws_outcome", boss.token, null, null, null, null, null, null);
      await migrateUp(d.pool, MIGRATIONS);
      expect((await d.pool.query(`SELECT kind, state FROM wf.ws_jobs`)).rows).toEqual([{ kind: "finance", state: "waiting" }]);
    } finally {
      await d.drop();
    }
  });
});
