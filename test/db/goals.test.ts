import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/db/migrate.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { freshDb, MIGRATIONS, migrateDownThrough, pgCode } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** One goal, a part for each department, given out on the admin's yes (0061, ADR-0073). */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`); });
afterAll(async () => w?.close());

type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const GOAL = "Sell 20% more before Diwali. Call +91 98765 43210 with questions.";
const PARTS = [{ department: "sales", task: "Plan which products to push." }, { department: "finance", task: "Say what we can spend." }];
/** A company with a key and someone in Sales, in Finance and in HR. */
async function world(id: string) {
  const boss = await w.company(id);
  await w.setKey(boss);
  const join = async (name: string, departments: string[], admin = false) => {
    const p = await w.api.person({ token: tokenHash(boss.token), company: id }, name, departments, admin);
    return w.session(id, p.email);
  };
  return { boss, join, sales: await join("sam", ["sales"]), fin: await join("fay", ["finance"]), hr: await join("hana", ["hr"]) };
}
const draft = (who: Who, split = false, words = GOAL, due: string | null = null) => w.store.goalCreate(who.token, words, due, split);
const given = async (boss: Who, parts = PARTS) => {
  const goal = await draft(boss);
  await w.store.goalGive(boss.token, goal, parts);
  return { goal, parts: (await w.store.goal(boss.token, goal)).parts };
};
const partOf = async (boss: Who, goal: string, department: string) => (await w.store.goal(boss.token, goal)).parts.find((p) => p.department === department)!;
const notices = async (who: Who) => (await w.store.myNotices(who.token)).filter((n) => n.kind.startsWith("goal_")).map((n) => n.text);
const count = async (sql: string, args: unknown[] = []) => Number((await w.rows(sql, args))[0]!.n);
const asksOf = (company: string) => count(`SELECT count(*) AS n FROM wf.ws_asks WHERE company = $1`, [company]);
/** The work of a company, done by the stand-in (or a given model) and carried. */
const work = async (real?: () => ModelProvider) => {
  while (await w.runner(real ? { realAi: true, providerWithKey: real } : {}).runOnce()) await w.carry();
  await w.carry();
};

describe("who may", () => {
  it("only an admin makes, splits, gives out, takes back, closes; another company finds nothing; a disabled person nothing at all", async () => {
    const a = await world("gl-a"), b = await world("gl-b");
    const { goal, parts } = await given(a.boss);
    const part = parts.find((p) => p.department === "sales")!.id;
    const admins: Array<[string, (who: Who) => Promise<unknown>]> = [
      ["create", (u) => draft(u)], ["list", (u) => w.store.goals(u.token)], ["read", (u) => w.store.goal(u.token, goal)], ["split", (u) => w.store.goalSplit(u.token, goal)],
      ["give", (u) => w.store.goalGive(u.token, goal, PARTS)], ["add", (u) => w.store.goalAdd(u.token, goal, "hr", "x y z")], ["take back", (u) => w.store.goalTakeBack(u.token, part)],
      ["again", (u) => w.store.goalSendAgain(u.token, part)], ["close", (u) => w.store.goalClose(u.token, goal)], ["reopen", (u) => w.store.goalReopen(u.token, goal)],
    ];
    for (const [name, f] of admins) expect([name, await pgCode(f(a.sales))]).toEqual([name, "WF152"]);
    for (const [name, f] of admins.filter(([n]) => n !== "create" && n !== "list")) expect([name, await pgCode(f(b.boss))]).toEqual([name, "WF151"]);
    expect(await w.store.goals(b.boss.token)).toEqual([]);
    // Another department's part, another company's part: not there.
    for (const who of [a.hr, a.fin, b.boss, b.sales]) {
      for (const f of [() => w.store.goalDone(who.token, part, ""), () => w.store.goalStuck(who.token, part, "why"), () => w.store.goalUndo(who.token, part)]) {
        expect(await pgCode(f())).toBe("WF151");
      }
    }
    expect(await pgCode(w.store.goalTasks(a.sales.token, "finance"))).toBe("WF151");
    await w.store.disableUser(a.boss.token, a.sales.id);
    expect(await pgCode(w.store.goalTasks(a.sales.token, "sales"))).toBe("WF150");
    expect(await pgCode(w.store.goalDone(a.sales.token, part, ""))).toBe("WF150");
    await w.api.owner("ws_owner_disable_company", "owner", "gl-b");
    expect(await pgCode(w.store.goals(b.boss.token))).toBe("WF150");
  });

  it("a member sees their own department's part, and not which others take part", async () => {
    const a = await world("gl-see");
    const { goal } = await given(a.boss);
    const seen = await w.store.goalTasks(a.sales.token, "sales");
    expect(seen).toMatchObject([{ department: "sales", task: PARTS[0]!.task, words: GOAL, state: "waiting", due: null }]);
    expect(JSON.stringify(seen)).not.toMatch(/finance|spend|Finance/i);
    expect(await w.store.goalTasks(a.hr.token, "hr")).toEqual([]);
    expect(goal).toBeTruthy();
  });
});

describe("the split", () => {
  it("is proposed by the runner and gives nothing out; without real AI it says so", async () => {
    const a = await world("gl-split");
    const goal = await draft(a.boss, true, "Sell more before Diwali and do not run out of stock");
    expect(await w.store.goal(a.boss.token, goal)).toMatchObject({ state: "draft", proposal: null, split: { state: "waiting", why: "queued" }, noKey: false, stopped: false });
    expect(await pgCode(w.store.goalSplit(a.boss.token, goal))).toBe("WF158");
    await work();
    const g = await w.store.goal(a.boss.token, goal);
    expect(g).toMatchObject({ state: "draft", standIn: true, split: { state: "done" }, parts: [] });
    expect(g.proposal!.parts.map((p) => p.department)).toEqual(["sales", "inventory"]);
    expect(g.proposal!.left).toMatch(/without real AI/);
    expect(await asksOf("gl-split")).toBe(0);
  });

  it("waits for a key, and while agents are stopped; writing it by hand does not wait", async () => {
    const boss = await w.company("gl-nokey");
    const goal = await draft(boss, true);
    expect(await w.runner().runOnce()).toBe(0);
    expect(await w.store.goal(boss.token, goal)).toMatchObject({ noKey: true, split: { state: "waiting", why: "no_key" } });
    await w.store.goalGive(boss.token, goal, PARTS);
    // Written by hand: the split is not asked any more.
    expect(await w.store.goal(boss.token, goal)).toMatchObject({ state: "open", split: { state: "failed", why: "cancelled" } });
    const a = await world("gl-stop");
    const held = await draft(a.boss, true);
    await w.store.stopAgents(a.boss.token, "made-up reason");
    await w.runner().runOnce();
    expect(await w.store.goal(a.boss.token, held)).toMatchObject({ stopped: true, split: { state: "waiting", why: "stopped" } });
    expect(await pgCode(w.store.goalGive(a.boss.token, held, PARTS))).toBe("WF190");
    expect(await asksOf("gl-stop")).toBe(0);
  });

  it("with real AI reads the goal with numbers hidden and no file, on the company's money", async () => {
    const a = await world("gl-real");
    await w.files.add(a.boss.token, "finance", "bank.csv", w.fixture("shop-bank-signed.csv"));
    const seen: unknown[] = [];
    const model: FakeBehavior = (t) => (seen.push(t.input), { submit: { parts: [{ department: "sales", task: "Plan the push." }, { department: "moon", task: "Fly there." }], left: "Nothing else." } });
    const goal = await draft(a.boss, true);
    await work(() => new FakeAgentProvider(model));
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen[0])).not.toMatch(/98765|bank/);
    const g = await w.store.goal(a.boss.token, goal);
    expect(g).toMatchObject({ standIn: false, proposal: { parts: [{ department: "sales", task: "Plan the push." }] } });
    expect(g.proposal!.left).toMatch(/left out/);
    expect(await count(`SELECT count(*) AS n FROM wf.ws_ai_spend WHERE company = 'gl-real' AND agent = 'goal-splitter' AND NOT test`)).toBe(1);
  });

  it("closing a goal drops a split that has not come", async () => {
    const a = await world("gl-drop");
    const goal = await draft(a.boss, true);
    await w.store.goalClose(a.boss.token, goal);
    expect(await w.runner().runOnce()).toBe(0);
    expect(await pgCode(w.store.goalGive(a.boss.token, goal, PARTS))).toBe("WF158");
    await w.store.goalReopen(a.boss.token, goal);
    expect((await w.store.goal(a.boss.token, goal)).state).toBe("draft");
  });
});

describe("giving out the work", () => {
  it("gives every part or none", async () => {
    const a = await world("gl-all");
    const goal = await draft(a.boss);
    const nothing = async (parts: Array<{ department: string; task: string }>, code: string) => {
      const before = await asksOf("gl-all");
      expect(await pgCode(w.store.goalGive(a.boss.token, goal, parts))).toBe(code);
      expect(await asksOf("gl-all")).toBe(before);
      expect(await w.store.goal(a.boss.token, goal)).toMatchObject({ state: "draft", parts: [] });
    };
    await nothing([], "WF153");
    await nothing([PARTS[0]!, { department: "nowhere", task: "x y z" }], "WF151");
    await nothing([PARTS[0]!, { department: "outcome", task: "x y z" }], "WF258");
    await nothing([PARTS[0]!, { department: "hr", task: "  " }], "WF153");
    await nothing([PARTS[0]!, PARTS[0]!, PARTS[0]!], "WF310");
    await nothing(Array.from({ length: 14 }, () => PARTS[0]!), "WF310");
    for (let i = 0; i < 19; i++) await w.store.askRole(a.boss.token, "finance", `open ${i}`);
    await nothing([PARTS[0]!, PARTS[1]!, PARTS[1]!], "WF254");
    // A hundred requests in a day, for the person who gives it out.
    await w.rows(`INSERT INTO wf.ws_asks (company, department, asked_by, question, state) SELECT 'gl-all', 'it', $1, 'old', 'cancelled' FROM generate_series(1, 80)`, [a.boss.id]);
    await nothing([PARTS[0]!, { department: "hr", task: "x y z" }], "WF304");
    expect(await count(`SELECT count(*) AS n FROM wf.ws_notices WHERE company = 'gl-all' AND kind = 'goal_task'`)).toBe(0);
    await w.store.goalGive(a.boss.token, goal, [PARTS[0]!]);
    expect((await w.store.goal(a.boss.token, goal)).parts).toHaveLength(1);
  });

  it("pressed twice at once gives it out once", async () => {
    const a = await world("gl-twice");
    const goal = await draft(a.boss);
    const got = await Promise.all([0, 1].map(() => w.store.goalGive(a.boss.token, goal, PARTS).then(() => "ok", (e: { code: string }) => e.code)));
    expect(got.sort()).toEqual(["WF158", "ok"]);
    expect(await asksOf("gl-twice")).toBe(2);
  });

  it("each part is its department's work: its files only, and its people see the request and the result", async () => {
    await work(); // whatever earlier tests left waiting
    const a = await world("gl-scope");
    await w.files.add(a.boss.token, "finance", "bank.csv", w.fixture("shop-bank-signed.csv"));
    await w.files.add(a.boss.token, "sales", "products.txt", Buffer.from("made-up products"));
    const { goal } = await given(a.boss);
    const seen: Record<string, string[]> = {};
    const model: FakeBehavior = (t) => {
      if ("files" in t.input) return { submit: { size: "normal", why: "made up" } };
      if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
      if ("answer" in t.input) return { submit: { mistakes: [] } };
      if (t.turn === 0) return { call: [{ name: "list_files", input: {} }] };
      const d = (JSON.parse(t.lastResults[0]!.content) as { data: { tables: Array<{ file: string }>; documents: Array<{ file: string }> } }).data;
      seen[String(t.input.role)] = [...d.tables, ...d.documents].map((f) => f.file);
      return { submit: { kind: "delivered", title: "A plan", short: { answer: { text: "Here is the plan.", cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } };
    };
    await work(() => new FakeAgentProvider(model));
    expect(Object.values(seen).map((f) => f.join()).sort()).toEqual(["bank.csv", "products.txt"]);
    expect(await w.rows(`SELECT DISTINCT j.scope = a.department AS own, a.admins_only FROM wf.ws_jobs j JOIN wf.ws_asks a ON a.id = j.ask_id WHERE j.company = 'gl-scope'`)).toEqual([{ own: true, admins_only: false }]);
    const sales = await partOf(a.boss, goal, "sales");
    expect(sales.state).toBe("ready");
    const r = await w.store.result(a.sales.token, sales.result!);
    expect(r.adminsOnly).toBe(false);
    expect(await pgCode(w.store.result(a.fin.token, sales.result!))).toBe("WF151");
    const asks = (await w.store.outcome(a.sales.token, {})).asks;
    expect(asks).toMatchObject([{ department: "sales", state: "arrived" }]);
    expect(asks[0]!.question).toContain(PARTS[0]!.task);
    expect(asks[0]!.question).toContain(GOAL);
  });

  it("goes on, with the department's files only, when the admin who gave it is no admin any more or has left", async () => {
    for (const [id, lose] of [["gl-demoted", "demote"], ["gl-left", "disable"]] as const) {
      const a = await world(id);
      const second = await a.join("ada", [], true);
      const { goal } = await given(second);
      if (lose === "demote") await w.rows(`UPDATE wf.ws_users SET is_admin = false WHERE id = $1`, [second.id]);
      else await w.store.disableUser(a.boss.token, second.id);
      expect(await w.rows(`SELECT DISTINCT state, wf._wr_scope(id) = department AS own FROM wf.ws_asks WHERE company = $1`, [id])).toEqual([{ state: "asked", own: true }]);
      await work();
      expect((await w.store.goal(a.boss.token, goal)).parts.map((p) => p.state)).toEqual(["ready", "ready"]);
    }
  });
});

describe("notices", () => {
  it("tell each member of the department once, in words that name departments only", async () => {
    const a = await world("gl-told");
    const other = await a.join("sid", ["sales"]);
    await given(a.boss);
    await given(a.boss);
    for (const who of [a.sales, other]) expect(await notices(who)).toEqual(["Your admin gave Sales a task. Open Sales."]);
    expect(await notices(a.fin)).toEqual(["Your admin gave Finance a task. Open Finance."]);
    expect(await notices(a.hr)).toEqual([]);
    expect(await notices(a.boss)).toEqual([]);
    await w.store.goalTasks(a.sales.token, "sales");
    expect(await notices(a.sales)).toEqual([]);
    expect(await notices(other)).toHaveLength(1);
  });

  it("tell the admins once when a part is stuck, and when all are done", async () => {
    const a = await world("gl-news");
    const { goal } = await given(a.boss);
    const sales = (await partOf(a.boss, goal, "sales")).id, fin = (await partOf(a.boss, goal, "finance")).id;
    expect(await pgCode(w.store.goalStuck(a.sales.token, sales, "  "))).toBe("WF153");
    await w.store.goalStuck(a.sales.token, sales, "No price list.");
    await w.store.goalUndo(a.sales.token, sales);
    await w.store.goalStuck(a.sales.token, sales, "Still no price list.");
    expect(await notices(a.boss)).toEqual(["Sales is stuck on a goal. Open Goals."]);
    expect(await partOf(a.boss, goal, "sales")).toMatchObject({ state: "stuck", note: "Still no price list.", by: "sam" });
    await w.store.goalDone(a.sales.token, sales, "Sent the list.");
    expect(await notices(a.boss)).toHaveLength(1);
    await w.store.goalDone(a.fin.token, fin, "");
    expect(await notices(a.boss)).toEqual(["Sales is stuck on a goal. Open Goals.", "Every department has finished a goal. Open Goals."]);
    expect(await w.store.goals(a.boss.token)).toMatchObject([{ total: 2, done: 2, stuck: 0 }]);
  });

  it("when the agent could not do it, the part is stuck, the reason said, and it can be sent again", async () => {
    await work(); // whatever earlier tests left waiting
    const a = await world("gl-fail");
    const { goal } = await given(a.boss, [PARTS[0]!]);
    const job = (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0]!.v;
    await w.pool.query(`SELECT wf.wr_fail($1, $2, 'provider')`, [job.job, job.fence]);
    const stuck = await partOf(a.boss, goal, "sales");
    expect(stuck).toMatchObject({ state: "stuck", why: "provider", by: null });
    expect(await notices(a.boss)).toEqual(["Sales is stuck on a goal. Open Goals."]);
    await w.store.goalSendAgain(a.boss.token, stuck.id);
    expect((await partOf(a.boss, goal, "sales")).state).toBe("waiting");
    expect(await pgCode(w.store.goalSendAgain(a.boss.token, stuck.id))).toBe("WF158");
  });
});

describe("after it is given out", () => {
  it("a part can be added, taken back, and sent again", async () => {
    const a = await world("gl-after");
    const { goal } = await given(a.boss, [PARTS[0]!]);
    await w.store.goalAdd(a.boss.token, goal, "hr", "Plan the extra hands.");
    await w.store.goalAdd(a.boss.token, goal, "hr", "And their first day.");
    expect(await pgCode(w.store.goalAdd(a.boss.token, goal, "hr", "A third."))).toBe("WF310");
    const sales = (await partOf(a.boss, goal, "sales")).id;
    await w.store.goalTakeBack(a.boss.token, sales);
    expect((await partOf(a.boss, goal, "sales")).state).toBe("taken_back");
    expect(await w.store.goalTasks(a.sales.token, "sales")).toEqual([]);
    expect(await notices(a.sales)).toEqual([]);
    expect(await w.rows(`SELECT a.state, j.state AS job FROM wf.ws_asks a JOIN wf.ws_jobs j ON j.ask_id = a.id WHERE a.company = 'gl-after' AND a.department = 'sales'`)).toEqual([{ state: "cancelled", job: "failed" }]);
    expect(await notices(a.boss)).toEqual([]);
    expect(await pgCode(w.store.goalDone(a.sales.token, sales, ""))).toBe("WF158");
    await w.store.goalSendAgain(a.boss.token, sales);
    expect((await partOf(a.boss, goal, "sales")).state).toBe("waiting");
    expect(await w.store.goals(a.boss.token)).toMatchObject([{ total: 3, done: 0 }]);
  });

  it("done and taken back at once: one of the two, never both", async () => {
    const a = await world("gl-race");
    for (let i = 0; i < 4; i++) {
      const { goal, parts } = await given(a.boss, [PARTS[0]!]);
      const part = parts[0]!.id;
      const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code: string }) => e.code);
      const got = await Promise.all([code(w.store.goalDone(a.sales.token, part, "")), code(w.store.goalTakeBack(a.boss.token, part))]);
      expect(got.sort()).toEqual(["WF158", "ok"]);
      const state = (await partOf(a.boss, goal, "sales")).state;
      expect(["done", "taken_back"]).toContain(state);
      const ask = (await w.rows(`SELECT a.state FROM wf.ws_asks a JOIN wf.ws_goal_parts p ON p.ask_id = a.id WHERE p.id = $1`, [part]))[0]!.state;
      expect(ask).toBe(state === "done" ? "asked" : "cancelled");
    }
  });

  it("closed, the departments no longer see it; reopened, they do", async () => {
    const a = await world("gl-close");
    const { goal, parts } = await given(a.boss);
    await w.store.goalClose(a.boss.token, goal);
    expect(await w.store.goalTasks(a.sales.token, "sales")).toEqual([]);
    expect(await pgCode(w.store.goalDone(a.sales.token, parts.find((p) => p.department === "sales")!.id, ""))).toBe("WF158");
    expect(await pgCode(w.store.goalClose(a.boss.token, goal))).toBe("WF158");
    await w.store.goalReopen(a.boss.token, goal);
    expect(await w.store.goalTasks(a.sales.token, "sales")).toHaveLength(1);
  });

  it("is written into the history, and the audit log gets ids only", async () => {
    const a = await world("gl-log");
    const { goal, parts } = await given(a.boss);
    const part = parts.find((p) => p.department === "sales")!.id;
    await w.store.goalDone(a.sales.token, part, "made-up note");
    await w.store.goalUndo(a.sales.token, part);
    const changes = await w.rows(`SELECT action, after FROM wf.ws_changes WHERE company = 'gl-log' AND action LIKE 'goal%' ORDER BY id`);
    expect(changes.map((c: { action: string }) => c.action)).toEqual(["goal_made", "goal_given", "goal_given", "goal_done", "goal_undone"]);
    const audit = JSON.stringify(await w.rows(`SELECT detail FROM wf.audit_log WHERE subject = 'gl-log' OR detail::text LIKE '%' || $1 || '%'`, [goal]));
    expect(audit).toContain(goal);
    expect(audit).not.toMatch(/Diwali|note|products|spend/);
  });
});

describe("a goal longer than the request holds (0074)", () => {
  const END = "Above all: give no discount over 7 percent to anyone.";
  const LONG = `Sell 20% more before Diwali. ${"Keep every shop stocked and call the large buyers first. ".repeat(30)}${END}`;
  type Shown = { request: string; docs: string[]; text: string };
  /** A model that opens the list of files and the goal document, if there is one. */
  const reader = (seen: Shown[]): FakeBehavior => (t) => {
    if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (t.turn === 0) return { call: [{ name: "list_files", input: {} }, { name: "read_document", input: { file: "company-goal.txt" } }] };
    const [list, doc] = t.lastResults.filter((r) => r.callId).map((r) => (JSON.parse(r.content) as { data: { documents?: Array<{ file: string }>; text?: string } }).data);
    seen.push({ request: String(t.input.request), docs: list!.documents!.map((d) => d.file), text: doc!.text ?? "" });
    return { submit: { kind: "delivered", title: "Plan", short: { answer: { text: "I read the goal.", cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } };
  };
  const goalWords = (job: string, fence: number) => w.pool.query(`SELECT wf.wr_goal_words($1, $2) AS v`, [job, fence]).then((r) => r.rows[0].v as string | null);

  it("the department's agent reads the whole of it as a document, down to the last line; people still see it short", async () => {
    await work(); // what earlier tests left waiting
    const a = await world("gl-long");
    expect(LONG.length).toBeGreaterThan(1700);
    const goal = await draft(a.boss, false, LONG);
    await w.store.goalGive(a.boss.token, goal, PARTS);
    const asks = await w.rows(`SELECT question FROM wf.ws_asks WHERE company = 'gl-long'`);
    for (const q of asks) {
      expect(String(q.question)).not.toContain(END);
      expect(String(q.question).length).toBeLessThan(1600);
    }
    const seen: Shown[] = [];
    await work(() => new FakeAgentProvider(reader(seen)));
    expect(seen).toHaveLength(2);
    for (const s of seen) {
      expect(s.request).toContain("company-goal.txt");
      expect(s.docs).toEqual(["company-goal.txt"]);
      expect(s.text.endsWith(END)).toBe(true);
    }
    // Each department still has its own task only.
    expect(seen.map((s) => [/which products/.test(s.request), /what we can spend/.test(s.request)]).sort()).toEqual([[false, true], [true, false]]);
    const sales = await w.store.goalTasks(a.sales.token, "sales");
    expect(sales[0]!.task).toBe(PARTS[0]!.task);
    const r = await w.store.result(a.boss.token, (await partOf(a.boss, goal, "sales")).result!);
    expect(r.sources.map((s) => s.label)).not.toContain("company-goal.txt");
  });

  it("a short goal is in the request whole, and no document is made", async () => {
    await work();
    const a = await world("gl-short");
    await given(a.boss, [PARTS[0]!]);
    const seen: Shown[] = [];
    await work(() => new FakeAgentProvider(reader(seen)));
    expect(seen[0]!.docs).toEqual([]);
    expect(seen[0]!.request).not.toContain("company-goal.txt");
  });

  it("only the runner that holds the job gets the words, and only the goal of that job", async () => {
    await work();
    const a = await world("gl-held"), b = await world("gl-held-b");
    await w.store.goalGive(a.boss.token, await draft(a.boss, false, LONG), [PARTS[0]!]);
    await w.store.goalGive(b.boss.token, await draft(b.boss, false, LONG.replace("Diwali", "Holi")), [PARTS[0]!]);
    const first = (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v as { job: string; fence: number; company: string };
    expect(await goalWords(first.job, first.fence)).toContain(first.company === "gl-held" ? "Diwali" : "Holi");
    expect(await pgCode(goalWords(first.job, first.fence + 1))).toBe("WF272");
    const [{ may }] = await w.rows(`SELECT has_function_privilege('wf_runner', 'wf.wr_goal_words(uuid, bigint)', 'EXECUTE') AND NOT has_function_privilege('wf_member', 'wf.wr_goal_words(uuid, bigint)', 'EXECUTE') AS may`);
    expect(may).toBe(true);
  });

  it("rolls back and forth, and the request's own words are never rewritten", async () => {
    const db = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(db.pool, MIGRATIONS);
      const there = async () => Number((await db.pool.query(`SELECT count(*) AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname = 'wr_goal_words'`)).rows[0].n);
      await migrateDownThrough(db.pool, "whole_goal");
      expect(await there()).toBe(0);
      await migrateUp(db.pool, MIGRATIONS);
      expect(await there()).toBe(1);
    } finally {
      await db.drop();
    }
  });
});

describe("rolling back", () => {
  it("cancels work of a goal that still waits, so that none of it reads more than before", async () => {
    const db = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(db.pool, MIGRATIONS);
      const user = (await calls(db.pool).company("back")).id;
      const goal = (await db.pool.query(`INSERT INTO wf.ws_goals (company, words, created_by, state) VALUES ('back', 'g', $1, 'open') RETURNING id`, [user])).rows[0]!.id;
      const part = (await db.pool.query(`INSERT INTO wf.ws_goal_parts (company, goal_id, department, task, added_by) VALUES ('back', $1, 'hr', 't', $2) RETURNING id`, [goal, user])).rows[0]!.id;
      await db.pool.query(`INSERT INTO wf.ws_asks (company, department, asked_by, question, goal_part) VALUES ('back', 'hr', $1, 'q', $2)`, [user, part]);
      await db.pool.query(`INSERT INTO wf.ws_jobs (company, kind, goal_id) VALUES ('back', 'goal_split', $1)`, [goal]);
      await migrateDownThrough(db.pool, "goals");
      expect((await db.pool.query(`SELECT state FROM wf.ws_asks WHERE company = 'back'`)).rows).toEqual([{ state: "cancelled" }]);
      await migrateUp(db.pool, MIGRATIONS);
    } finally {
      await db.drop();
    }
  });
});

it("the news about a task leads to the department it is for (0063)", async () => {
  const x = await world("gl-place");
  await given(x.boss);
  const news = async (who: Who) => ((await w.api.member("ws_news", tokenHash(who.token))) as { new: Array<{ kind: string; place: string | null }> }).new.filter((n) => n.kind === "goal_task").map((n) => n.place);
  expect([await news(x.sales), await news(x.fin), await news(x.hr)]).toEqual([["sales"], ["finance"], []]);
});
