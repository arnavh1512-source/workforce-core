import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holdAfterRestore } from "../../src/backup/hold.ts";
import { newToken, tokenHash } from "../../src/workspace/store.ts";
import { pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** What the security review of 2026-12-24 proved inside one company (migration 0059): each attack stays a test. */
let w: RunnerWorld;
type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const h = (who: Who) => tokenHash(who.token);
const call = <T = any>(fn: string, ...args: unknown[]) => w.api.member(fn, ...args) as Promise<T>;
const run = async (fn: string, ...args: unknown[]) => {
  const places = args.map((_, i) => "$" + (i + 1)).join(", ");
  return (await w.pool.query("SELECT wf." + fn + "(" + places + ") AS v", args)).rows[0].v;
};
const SECRET = "Priya earns 90000 a month";
const work = (scope: string, text = SECRET) =>
  JSON.stringify({ kind: "report", scope, title: "T", answer: text, saving: "None.", nextStep: "Read.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Why", text }], agent: "agent", level: "entry" });
const claim = () => run("wr_claim", "test", 60, true);
const finish = (j: { job: string; fence: number; scope: string }, text?: string) => run("wr_finish", j.job, j.fence, work(j.scope, text));
const confirm = async (who: Who, action: string, target = "") => w.store.passwordConfirmed(who.token, await w.store.myPasswordHash(who.token), action, target, true);

/** A company with two admins (so that one can lose the right) and one person in Sales. */
async function company(id: string) {
  const boss = await w.company(id);
  await w.setKey(boss);
  const person = async (name: string, departments: string[]) => w.session(id, (await w.api.person({ token: h(boss), company: id }, name, departments)).email);
  const sam = await person("sam", ["sales"]);
  const eve = await person("eve", ["hr"]);
  await confirm(boss, "make_admin", eve.id);
  await call("ws_set_admin", h(boss), eve.id, true);
  return { boss, sam, eve };
}
const demote = async (by: Who, who: Who) => call("ws_set_admin", h(by), who.id, false);
const disable = async (by: Who, who: Who) => {
  await confirm(by, "user_disable", who.id);
  await call("ws_disable_user", h(by), who.id);
};
const answered = async (who: Who, ask: string) => {
  await w.carry();
  return (await w.line(who, ask)).result!;
};

beforeAll(async () => void (w = await runnerWorld()));
afterAll(async () => w?.close());

describe("an admin's words and answers stay with the admins", () => {
  it("also the question asked further under a department's result, in its history", async () => {
    const { boss, sam } = await company("rev-a");
    const ask = await w.ask(sam, "sales", "How did the week go?");
    await finish(await claim(), "Well.");
    const r = await answered(sam, ask);
    await call("ws_result_ask", h(sam), r, "Which day was best?");
    await call("ws_result_ask", h(boss), r, "Should we let Sam go?");
    const notes = async (who: Who) => (await call("ws_result", h(who), r)).history.filter((x: any) => x.action === "asked").map((x: any) => x.note);
    expect(await notes(boss)).toEqual(["Should we let Sam go?", "Which day was best?"]);
    expect(await notes(sam)).toEqual([null, "Which day was best?"]);
    await w.rows("UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = 'rev-a' AND state = 'asked'");
  });

  it("also when the admin loses the right, or the access, while the request waits", async () => {
    for (const [id, how] of [["rev-b", demote], ["rev-c", disable]] as const) {
      const { boss, sam, eve } = await company(id);
      const first = await w.ask(eve, "sales", "Who earns what?");
      await finish(await claim());
      const r = await answered(eve, first);
      const more = await call("ws_result_ask", h(eve), r, "And why?");
      await how(boss, eve);
      const j = await claim();
      if (how === disable) {
        expect(j).toBeNull();
        expect((await w.line(boss, more)).state).toBe("cancelled");
      } else {
        // It still runs, with the department's files only; what comes of it stays with the admins.
        expect(j.scope).toBe("sales");
        await finish(j);
        await w.carry();
        expect((await w.results(boss)).map((x) => x.adminsOnly)).toEqual([true, true]);
      }
      expect((await w.results(sam)).length).toBe(0);
    }
  });

  it("also when the right goes while the work is under way: it was made from all files, so it is for admins", async () => {
    const { boss, sam, eve } = await company("rev-d");
    await w.files.add(boss.token, "hr", "payroll.csv", Buffer.from("name,pay\nPriya,90000\n"));
    await w.files.add(boss.token, "sales", "orders.csv", Buffer.from("a,b\n1,2\n"));
    await w.ask(eve, "sales", "x");
    const j = await claim();
    expect(j.scope).toBe("*");
    await demote(boss, eve);
    const names = (await w.pool.query("SELECT name FROM wf.wr_files($1, $2) ORDER BY name", [j.job, j.fence])).rows.map((x) => x.name);
    expect(names).toEqual(["orders.csv", "payroll.csv"]);
    await run("wr_briefing_set", j.job, j.fence, JSON.stringify({ text: SECRET }));
    await finish(j);
    await w.carry();
    expect((await w.results(sam)).length).toBe(0);
    expect((await w.results(boss)).map((x) => x.adminsOnly)).toEqual([true]);
    // What is kept from all files is never the department's.
    await w.ask(sam, "sales", "y");
    const k = await claim();
    expect([k.scope, await run("wr_briefing", k.job, k.fence)]).toEqual(["sales", null]);
    await run("wr_fail", k.job, k.fence, "failed");
  });
});

describe("who is gone leaves nothing running", () => {
  it("a person's waiting requests are cancelled; the department's regular work goes on", async () => {
    const { boss, sam } = await company("rev-e");
    const ask = await w.ask(sam, "sales", "x");
    await w.store.scheduleSet(boss.token, "sales", "Weekly", "day", 1);
    await disable(boss, sam);
    expect((await w.line(boss, ask)).state).toBe("cancelled");
    expect((await w.store.schedules(boss.token)).length).toBe(1);
  });

  it("a change they said yes to is not made any more", async () => {
    const { boss, eve } = await company("rev-f");
    await confirm(boss, "tool_key");
    const s = await w.files.sealToolKey(boss.token, "shopify", "{}");
    const link = await w.store.toolSet(boss.token, "sales", "shopify", {} as never, s.version, s.nonce, s.content);
    await w.rows("UPDATE wf.ws_links SET may_change = true, status = 'working', wanted_at = NULL, synced_at = clock_timestamp() WHERE id = $1", [link]);
    await w.ask(boss, "sales", "x");
    const j = await claim();
    await run("wr_prepare", j.job, j.fence, JSON.stringify([{ link, action: "set_price", target: { product: "Shirt" }, from: "100", to: "1", why: "x" }]));
    await finish(j, "ok");
    const [c] = await w.rows("SELECT id FROM wf.ws_tool_changes WHERE company = 'rev-f'");
    await call("ws_change_decide", h(eve), [c.id], true);
    await demote(boss, eve);
    expect(await run("wr_change_claim", "x", 60)).toBeNull();
    expect(await w.rows("SELECT state, reason FROM wf.ws_tool_changes WHERE id = $1", [c.id])).toEqual([{ state: "failed", reason: "not_allowed" }]);
  });
});

it("what is kept from a file goes when the file goes, or moves", async () => {
  const { boss } = await company("rev-g");
  const id = await w.files.add(boss.token, "sales", "payroll.csv", Buffer.from("name,pay\nPriya,90000\n"));
  const keep = async () => {
    for (const scope of ["sales", "*", "hr"]) await w.rows("INSERT INTO wf.ws_briefings (company, scope, body) VALUES ('rev-g', $1, '{}') ON CONFLICT (company, scope) DO NOTHING", [scope]);
  };
  const kept = async () => (await w.rows("SELECT scope FROM wf.ws_briefings WHERE company = 'rev-g' ORDER BY scope")).map((x) => x.scope);
  await keep();
  await w.files.move(boss.token, id, "hr");
  expect(await kept()).toEqual(["hr"]);
  await keep();
  await w.files.remove(boss.token, id);
  expect(await kept()).toEqual(["sales"]);
});

it("a new sign-in link for somebody with an account needs a fresh yes; a first invitation does not", async () => {
  const { boss, eve } = await company("rev-h");
  const link = (id: string) => pgCode(call("ws_new_link", h(boss), id, tokenHash(newToken())));
  expect(await link(eve.id)).toBe("WF245");
  expect(await link(boss.id)).toBe("WF245");
  await confirm(boss, "reset_link", eve.id);
  expect(await link(boss.id)).toBe("WF245"); // it was for eve
  expect(await link(eve.id)).toBe("no-error");
  expect(await link(eve.id)).toBe("WF245"); // once
  const invited = await call<string>("ws_invite_user", h(boss), "new@rev-h.test", "New", ["sales"], false, tokenHash(newToken()));
  expect(await link(invited)).toBe("no-error");
});

it("one person can ask a hundred times a day, also when they cancel in between", async () => {
  const { sam } = await company("rev-i");
  await w.rows("INSERT INTO wf.ws_asks (company, department, asked_by, question, state) SELECT 'rev-i', 'sales', $1, 'x', 'cancelled' FROM generate_series(1, 99)", [sam.id]);
  await w.ask(sam, "sales", "the hundredth");
  expect(await pgCode(w.ask(sam, "sales", "one more"))).toBe("WF304");
  await w.rows("UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = 'rev-i' AND state = 'asked'");
});

describe("round two", () => {
  const oneFile = async (boss: Who, name: string) => w.files.add(boss.token, "sales", name, Buffer.from("name,pay\nPriya,90000\n"));

  it("what a job learned from a file is not kept when the file goes while it works", async () => {
    const { boss, sam } = await company("rev-j");
    const id = await oneFile(boss, "payroll.csv");
    await w.ask(sam, "sales", "x");
    const j = await claim();
    await w.files.remove(boss.token, id);
    await run("wr_briefing_set", j.job, j.fence, JSON.stringify({ text: SECRET }));
    expect(await run("wr_briefing", j.job, j.fence)).toBeNull();
    // Taken up again, it reads only what is there now, and may keep that.
    await w.rows("UPDATE wf.ws_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1", [j.job]);
    const again = await claim();
    await run("wr_briefing_set", again.job, again.fence, JSON.stringify({ text: "new" }));
    expect(await run("wr_briefing", again.job, again.fence)).toEqual({ text: "new" });
    await run("wr_fail", again.job, again.fence, "failed");
  });

  it("work that had begun is not taken up again for somebody who is gone, and does not block the others", async () => {
    const { boss, sam, eve } = await company("rev-k");
    const ask = await w.ask(eve, "sales", "x");
    const j = await claim();
    expect(j.scope).toBe("*");
    await disable(boss, eve);
    await w.rows("UPDATE wf.ws_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1", [j.job]);
    const mine = await w.ask(sam, "sales", "y");
    const next = await claim();
    expect([next.scope, next.question]).toEqual(["sales", "y"]);
    expect(await w.line(boss, ask)).toMatchObject({ state: "failed", why: "cancelled" });
    expect((await w.line(sam, mine)).state).toBe("working");
    await run("wr_fail", next.job, next.fence, "failed");
  });

  it("a change is not made when who said yes was removed while it was being made; its reason stays with admins when it came from all files", async () => {
    const { boss, sam, eve } = await company("rev-l");
    await confirm(boss, "tool_key");
    const s = await w.files.sealToolKey(boss.token, "shopify", "{}");
    const link = await w.store.toolSet(boss.token, "sales", "shopify", {} as never, s.version, s.nonce, s.content);
    await w.rows("UPDATE wf.ws_links SET may_change = true, status = 'working', wanted_at = NULL, synced_at = clock_timestamp() WHERE id = $1", [link]);
    await w.ask(sam, "sales", "x");
    await confirm(boss, "make_admin", sam.id);
    await call("ws_set_admin", h(boss), sam.id, true); // an admin by the time the work begins
    const j = await claim();
    expect(j.scope).toBe("*");
    await run("wr_prepare", j.job, j.fence, JSON.stringify([{ link, action: "set_price", target: { product: "Shirt" }, from: "100", to: "1", why: SECRET }]));
    await finish(j, "ok");
    const [c] = await w.rows("SELECT id, admins_only FROM wf.ws_tool_changes WHERE company = 'rev-l'");
    expect(c.admins_only).toBe(true);
    await call("ws_change_decide", h(eve), [c.id], true);
    expect((await run("wr_change_claim", "one", 60)).change).toBe(c.id);
    await disable(boss, eve);
    await w.rows("UPDATE wf.ws_tool_changes SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1", [c.id]);
    expect(await run("wr_change_claim", "two", 60)).toBeNull();
    expect(await w.rows("SELECT state, reason FROM wf.ws_tool_changes WHERE id = $1", [c.id])).toEqual([{ state: "failed", reason: "not_allowed" }]);
  });

  it("a new invitation link that makes an admin needs a fresh yes too", async () => {
    const { boss } = await company("rev-m");
    await confirm(boss, "make_admin");
    const invited = await call<string>("ws_invite_user", h(boss), "new@rev-m.test", "New", [], true, tokenHash(newToken()));
    const link = () => pgCode(call("ws_new_link", h(boss), invited, tokenHash(newToken())));
    expect(await link()).toBe("WF245");
    await confirm(boss, "reset_link", invited);
    expect(await link()).toBe("no-error");
  });

  it("a name cannot be written so that it reads as somebody else's", async () => {
    const { boss } = await company("rev-n");
    const id = await call<string>("ws_invite_user", h(boss), "x@rev-n.test", "Ravi\u2067 \u202e(evil)\u200f", ["sales"], false, tokenHash(newToken()));
    expect((await w.rows("SELECT display_name AS name FROM wf.ws_users WHERE id = $1", [id]))[0].name).toBe("Ravi (evil)");
    expect(await pgCode(call("ws_rename_user", h(boss), id, "\u202e\u2067"))).toBe("WF153");
  });
});

describe("round three", () => {
  const goal = async (boss: Who) => {
    const id = await w.store.goalCreate(boss.token, "Sell more", null, false);
    await w.store.goalGive(boss.token, id, [{ department: "sales", task: "Plan it." }]);
    return (await w.store.goal(boss.token, id)).parts[0]!.id;
  };

  it("the agent working on a goal can ask no department for a file in the admin's name", async () => {
    const { boss, sam } = await company("rev-o");
    await goal(boss);
    const j = await claim();
    expect([j.scope, await run("wr_wanted_can", j.job, j.fence)]).toEqual(["sales", []]);
    expect(await pgCode(run("wr_wanted_ask", j.job, j.fence, "hr", "salaries"))).not.toBe("no-error");
    await run("wr_fail", j.job, j.fence, "failed");
    // A person's own request still can.
    await w.ask(sam, "sales", "x");
    const k = await claim();
    expect((await run("wr_wanted_can", k.job, k.fence)).length).toBeGreaterThan(0);
    await run("wr_fail", k.job, k.fence, "failed");
  });

  it("a goal's split and a draft of a note go with the admin who wanted them", async () => {
    const { boss, eve } = await company("rev-p");
    await w.store.goalCreate(eve.token, "Sell more", null, true);
    await call("ws_howto_draft", h(eve), "sales");
    await demote(boss, eve);
    expect(await claim()).toBeNull();
    expect(await w.rows("SELECT DISTINCT state, reason FROM wf.ws_jobs WHERE company = 'rev-p'")).toEqual([{ state: "failed", reason: "cancelled" }]);
  });

  it("one person marks tasks a hundred times a day at most", async () => {
    const { boss, sam } = await company("rev-q");
    const part = await goal(boss);
    await w.rows("INSERT INTO wf.ws_changes (company, who, action) SELECT 'rev-q', $1, 'goal_done' FROM generate_series(1, 99)", [sam.id]);
    await w.store.goalDone(sam.token, part, "");
    expect(await pgCode(w.store.goalUndo(sam.token, part))).toBe("WF304");
    await w.rows("UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = 'rev-q' AND state = 'asked'");
  });

  it("a restore leaves no request for a file open", async () => {
    const { boss, sam } = await company("rev-r");
    const id = await call<string>("ws_wanted_ask", h(sam), "sales", "hr", "the leave list");
    const db = await w.db.pool.connect();
    await db.query("BEGIN");
    const { held } = await holdAfterRestore(db, new Date().toISOString(), "owner");
    const [now] = (await db.query("SELECT state FROM wf.ws_wanted WHERE id = $1", [id])).rows;
    await db.query("ROLLBACK");
    db.release();
    expect(now.state).toBe("withdrawn");
    expect(held).toContainEqual({ what: "request for a file of another department", company: "rev-r", id });
    void boss;
  });
});
