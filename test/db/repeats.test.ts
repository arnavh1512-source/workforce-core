import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { noticeRepeats, type Call } from "../../src/workspace/repeat-store.ts";
import { factsOf, type Card } from "../../src/workspace/repeat-words.ts";
import { verdict } from "../../src/workspace/repeats.ts";
import { asRole, freshDb, pgCode, type TestDb } from "./helpers.ts";
import { makers } from "./outcome-helpers.ts";
import { calls, files } from "./workspace-helpers.ts";

/** Repeated work (0071, decision 55): noticing, the card, the take-over, the standing job and its stops. Made-up data only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
let dash: ReturnType<typeof makers>["dash"];
type Who = { token: string; id: string; email: string; company: string };
const Q = "Which customers have not paid?";
const DAY = 86_400_000;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  dash = makers(db.pool).dash;
});
afterAll(async () => db?.drop());

const rows = async <T = any>(sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows as T[];
const one = async <T = any>(sql: string, args: unknown[] = []) => (await rows<T>(sql, args))[0]!;
const call: Call = <T>(fn: string, ...args: unknown[]) => api.member(fn, ...args) as Promise<T>;
const look = async (who: Who) => {
  await rows(`UPDATE wf.ws_repeat_people SET looked_at = NULL WHERE user_id = $1`, [who.id]);
  await noticeRepeats(call, who.token);
};
const mine = async (who: Who) => (await api.member("ws_repeats", who.token)) as { cards: Card[]; jobs: any[]; stopped: any[]; counts: any[] | null; off: any };
const notices = async (who: Who) => ((await api.member("ws_my_notices", who.token)) as Array<{ kind: string; text: string }>).filter((n) => n.kind.startsWith("repeat_"));

/** A company with its admin and one person of Finance. */
let n = 0;
async function world() {
  const id = `co${++n}`;
  const boss = await api.company(id);
  const meera = await api.person(boss, "meera", ["finance"]);
  const payments = await files(api).add(meera.token, "finance", "payments-nov.xlsx");
  await rows(`UPDATE wf.ws_files SET added_at = clock_timestamp() - interval '30 days' WHERE id = $1`, [payments]);
  return { id, boss, meera, payments };
}
type Answered = { status?: "new" | "accepted" | "not_right"; opened?: boolean; edited?: boolean; sources?: string[] };
/** Carries an answer to a request, written straight into the tables. */
async function answer(ask: string, o: Answered = {}): Promise<string> {
  const a = await one(`UPDATE wf.ws_asks SET state = 'done' WHERE id = $1 RETURNING company, department, returns, admins_only`, [ask]);
  await rows(`UPDATE wf.ws_jobs SET state = 'done' WHERE ask_id = $1`, [ask]);
  const e = await one(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ($1, 'ask', $2, $3, 'delivered') RETURNING id`, [a.company, `${ask}/${a.returns}`, a.department]);
  const status = o.status ?? "accepted";
  const sources = (o.sources ?? ["payments-nov.xlsx"]).map((label) => ({ label }));
  return (await one(
    `INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at, status, opened_at, edited)
     VALUES ($1, $2, $3, $4, 'list', 'Not paid', 'Five have not paid.', 's', 'n', $5, '[]', 'a', 'entry', clock_timestamp(), $6, CASE WHEN $7 THEN clock_timestamp() END, $8) RETURNING id`,
    [a.company, a.department, e.id, a.admins_only, JSON.stringify(sources), status, o.opened ?? status !== "new", o.edited ? { answer: "mine" } : null],
  )).id;
}
/** `days` ago, asked and answered. */
async function asked(who: Who, days: number, o: Answered & { department?: string; question?: string; noAnswer?: boolean } = {}): Promise<string> {
  const id = (await api.member("ws_ask_role", who.token, o.department ?? "finance", o.question ?? Q)) as string;
  await rows(`UPDATE wf.ws_asks SET created_at = clock_timestamp() - $2 * interval '1 day' WHERE id = $1`, [id, days]);
  if (!o.noAnswer) await answer(id, o);
  return id;
}
const weekly = async (who: Who, o: Parameters<typeof asked>[2] = {}) => { for (const d of [21, 14, 7, 1]) await asked(who, d, o); };
const yes = (who: Who, card: string) => api.member("ws_repeat_answer", who.token, card, "yes", "yes", "yes");
/** A card ready to be taken over, taken over. */
async function takeOver(who: Who, every: string | null = "week", day: number | null = 1): Promise<{ id: string; schedule: string }> {
  await look(who);
  const id = (await mine(who)).cards[0]!.id;
  await yes(who, id);
  const schedule = (await api.member("ws_repeat_take", who.token, id, every, day)) as string;
  return { id, schedule };
}
/** A Monday at nine in India, `weeks` from now. */
const monday = (weeks: number) => {
  const d = new Date(Date.now() + 330 * 60_000);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7) + 7 * (weeks - 1));
  return new Date(next + 3.5 * 3_600_000).toISOString();
};
const newFile = async (who: Who, name = "payments-dec.xlsx", department = "finance") => files(api).add(who.token, department, name);
const jobAsks = (schedule: string) => rows(`SELECT * FROM wf.ws_asks WHERE schedule_id = $1 ORDER BY created_at`, [schedule]);
const job = async (who: Who) => (await mine(who)).jobs[0];
/** Dash's round at `when`; returns how many requests it made for this one job (it serves every company). */
const round = async (schedule: string, when: string) => {
  const before = (await jobAsks(schedule)).length;
  await dash.schedules(when);
  return (await jobAsks(schedule)).length - before;
};

describe("noticing", () => {
  it("finds a person's own repeats, keeps request ids only, and shows one card", async () => {
    const w = await world();
    await weekly(w.meera);
    await look(w.meera);
    const got = await mine(w.meera);
    expect(got.cards).toHaveLength(1);
    expect(got.cards[0]).toMatchObject({ department: "finance", question: Q, state: "shown", facts: { times: 4, accepted: 4, opened: 4, notRight: 0, settled: true, files: ["payments-nov.xlsx"] } });
    expect((await notices(w.meera)).map((x) => x.kind)).toEqual(["repeat_card"]);
    // Nothing of the words is copied.
    expect(JSON.stringify(await rows(`SELECT * FROM wf.ws_repeats WHERE company = $1`, [w.id]))).not.toContain("customers");
    // The admin sees a count for the department, and no card.
    expect((await mine(w.boss)).cards).toEqual([]);
    expect((await mine(w.boss)).counts).toEqual([{ department: "finance", name: "Finance", found: 1, taken: 0, stopped: 0 }]);
    expect((await mine(w.meera)).counts).toBeNull();
    expect(await api.owner("ws_owner_repeats", w.id)).toEqual({ found: 1, taken: 0, stopped: 0 });
    // Looked already: not again today, and reading does not use up the session.
    expect(await api.member("ws_repeat_look", w.meera.token)).toBeNull();
    await rows(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - interval '20 minutes' WHERE token_hash = $1`, [w.meera.token]);
    await api.member("ws_repeat_plan", w.meera.token);
    await api.member("ws_repeat_look", w.meera.token);
    expect((await one(`SELECT last_seen < clock_timestamp() - interval '19 minutes' AS old FROM wf.ws_sessions WHERE token_hash = $1`, [w.meera.token])).old).toBe(true);
  });

  it("leaves out practice, regular work, goals, follow-ups, Ambrose and cancelled requests", async () => {
    const w = await world();
    for (const d of [21, 14, 7]) {
      const x = await asked(w.meera, d, { noAnswer: true });
      await rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE id = $1`, [x]);
    }
    const schedule = (await api.member("ws_schedule_set", w.boss.token, "finance", Q, "week", 1)) as string;
    for (const d of [21, 14, 7]) await rows(`INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period, created_at) VALUES ($1, 'finance', $2, $3, $4, $5, clock_timestamp() - $6 * interval '1 day')`, [w.id, w.meera.id, Q, schedule, `p${d}`, d]);
    for (const d of [21, 14, 7]) {
      const x = (await api.member("ws_ask_advisor", w.boss.token, Q)) as string;
      await rows(`UPDATE wf.ws_asks SET created_at = clock_timestamp() - $2 * interval '1 day' WHERE id = $1`, [x, d]);
    }
    expect(((await api.member("ws_repeat_look", w.meera.token)) as { asks: unknown[] }).asks).toEqual([]);
    expect(((await api.member("ws_repeat_look", w.boss.token)) as { asks: unknown[] }).asks).toEqual([]);
  });

  it("cannot be told of anybody else's requests", async () => {
    const w = await world();
    const sam = await api.person(w.boss, "sam", ["finance"]);
    const other = await world();
    await weekly(w.meera);
    await weekly(other.meera);
    const ids = (await rows(`SELECT id FROM wf.ws_asks WHERE company IN ($1, $2)`, [w.id, other.id])).map((r) => r.id);
    for (const who of [sam, w.boss]) {
      await api.member("ws_repeat_note", who.token, JSON.stringify([{ id: null, department: "finance", asks: ids }]));
      expect((await mine(who)).cards).toEqual([]);
    }
    expect(await rows(`SELECT 1 FROM wf.ws_repeats WHERE company = $1`, [w.id])).toEqual([]);
    // Another person's card is not found, for reading or for doing anything with it.
    await look(w.meera);
    const id = (await mine(w.meera)).cards[0]!.id;
    for (const who of [sam, w.boss, other.meera]) {
      for (const [fn, ...args] of [["ws_repeat_card", id], ["ws_repeat_answer", id, "yes", "yes", "yes"], ["ws_repeat_dismiss", id, "never"], ["ws_repeat_take", id, "week", 1]] as const) {
        expect([who.email, fn, await pgCode(api.member(fn, who.token, ...args))]).toEqual([who.email, fn, "WF151"]);
      }
    }
    for (const role of ["wf_human", "wf_worker", "wf_carrier", "wf_runner"]) expect(await asRole(db.pool, role, (c) => pgCode(c.query(`SELECT wf.ws_repeats($1)`, [w.meera.token])))).toBe("42501");
    for (const t of ["ws_repeats", "ws_repeat_people", "ws_repeat_companies"]) expect(await asRole(db.pool, "wf_member", (c) => pgCode(c.query(`SELECT * FROM wf.${t}`)))).toBe("42501");
    expect(await asRole(db.pool, "wf_member", (c) => pgCode(c.query(`SELECT wf.ws_owner_repeats($1)`, [w.id])))).toBe("42501");
  });

  it("brings at most one new card in seven days, the next one after", async () => {
    const w = await world();
    await weekly(w.meera);
    for (const d of [20, 13, 6]) await asked(w.meera, d, { question: "List the suppliers we must pay" });
    await look(w.meera);
    expect((await mine(w.meera)).cards.map((c) => c.question)).toEqual([Q]);
    await rows(`UPDATE wf.ws_repeats SET shown_at = clock_timestamp() - interval '8 days' WHERE person = $1 AND shown_at IS NOT NULL`, [w.meera.id]);
    await look(w.meera);
    expect((await mine(w.meera)).cards.map((c) => c.question).sort()).toEqual(["List the suppliers we must pay", Q]);
    expect((await api.member("ws_repeat_plan", w.meera.token) as Card).question).toBe("List the suppliers we must pay");
    expect(await rows(`SELECT 1 FROM wf.ws_repeats WHERE person = $1`, [w.meera.id])).toHaveLength(2);
  });

  it("is quick with thousands of requests", async () => {
    const w = await world();
    await rows(
      `INSERT INTO wf.ws_asks (company, department, asked_by, question, state, created_at)
       SELECT $1, 'finance', $2, 'made up request number ' || chr(97 + g % 26) || chr(97 + g / 26 % 26) || chr(97 + g / 676 % 26) || ' about stock', 'done', clock_timestamp() - (g % 90) * interval '1 day' - g * interval '1 second'
         FROM generate_series(1, 5000) g`, [w.id, w.meera.id]);
    await weekly(w.meera);
    const from = Date.now();
    await look(w.meera);
    expect(Date.now() - from).toBeLessThan(5000);
    const plan = Date.now();
    await api.member("ws_repeat_plan", w.meera.token);
    expect(Date.now() - plan).toBeLessThan(500);
  });

  it("can be switched off by the person for themselves, and by an admin for the company", async () => {
    const w = await world();
    await weekly(w.meera);
    await api.member("ws_repeat_switch", w.meera.token, true);
    await look(w.meera);
    expect(await mine(w.meera)).toMatchObject({ off: { mine: true, company: false }, cards: [] });
    await api.member("ws_repeat_switch", w.meera.token, false);
    expect(await pgCode(api.member("ws_repeat_company", w.meera.token, true))).toBe("WF152");
    await api.member("ws_repeat_company", w.boss.token, true);
    await look(w.meera);
    expect((await mine(w.meera)).cards).toEqual([]);
    await api.member("ws_repeat_company", w.boss.token, false);
    await look(w.meera);
    expect((await mine(w.meera)).cards).toHaveLength(1);
    expect((await rows(`SELECT action FROM wf.ws_changes WHERE company = $1 AND action LIKE 'repeats%' ORDER BY id`, [w.id])).map((r) => r.action)).toEqual(["repeats_off", "repeats_on"]);
  });

  it("\"not now\" keeps it away for thirty days, \"never\" for good", async () => {
    const w = await world();
    await weekly(w.meera);
    await look(w.meera);
    const id = (await mine(w.meera)).cards[0]!.id;
    await api.member("ws_repeat_dismiss", w.meera.token, id, "not_now");
    await rows(`UPDATE wf.ws_repeats SET shown_at = clock_timestamp() - interval '8 days' WHERE id = $1`, [id]);
    await look(w.meera);
    expect((await mine(w.meera)).cards).toEqual([]);
    await rows(`UPDATE wf.ws_repeats SET until = clock_timestamp() - interval '1 second' WHERE id = $1`, [id]);
    await look(w.meera);
    expect((await mine(w.meera)).cards.map((c) => c.id)).toEqual([id]);
    await api.member("ws_repeat_dismiss", w.meera.token, id, "never");
    await asked(w.meera, 0);
    await rows(`UPDATE wf.ws_repeats SET shown_at = clock_timestamp() - interval '40 days' WHERE id = $1`, [id]);
    await look(w.meera);
    expect((await mine(w.meera)).cards).toEqual([]);
    expect(await rows(`SELECT state FROM wf.ws_repeats WHERE person = $1`, [w.meera.id])).toEqual([{ state: "never" }]);
  });
});

describe("taking it over", () => {
  it("is refused unless every box holds at that moment, and agrees with the five steps in code", async () => {
    const w = await world();
    await weekly(w.meera);
    await look(w.meera);
    const id = (await mine(w.meera)).cards[0]!.id;
    const take = () => pgCode(api.member("ws_repeat_take", w.meera.token, id, "week", 1));
    const card = async () => (await api.member("ws_repeat_card", w.meera.token, id)) as Card;
    expect(await take()).toBe("WF340");
    const changes: Array<[string, () => Promise<unknown>]> = [
      ["nothing", async () => {}],
      ["not needed", () => api.member("ws_repeat_answer", w.meera.token, id, "no", null, null)],
      ["cannot check", () => api.member("ws_repeat_answer", w.meera.token, id, "yes", "no", null)],
      ["dear to get wrong", () => api.member("ws_repeat_answer", w.meera.token, id, null, "yes", "no")],
      ["not sure", () => api.member("ws_repeat_answer", w.meera.token, id, null, null, "unsure")],
      ["two not right", async () => { await api.member("ws_repeat_answer", w.meera.token, id, null, null, "yes"); await rows(`UPDATE wf.ws_results SET status = 'not_right' WHERE company = $1 AND id IN (SELECT id FROM wf.ws_results WHERE company = $1 LIMIT 2)`, [w.id]); }],
      ["too few accepted", () => rows(`UPDATE wf.ws_results SET status = 'new' WHERE company = $1`, [w.id])],
      ["changed by hand", () => rows(`UPDATE wf.ws_results SET status = 'accepted', edited = '{"answer": "x"}' WHERE company = $1`, [w.id])],
      ["file gone", async () => { await rows(`UPDATE wf.ws_results SET edited = NULL WHERE company = $1`, [w.id]); await rows(`UPDATE wf.ws_files SET state = 'removed' WHERE id = $1`, [w.payments]); }],
    ];
    for (const [what, change] of changes) {
      await change();
      const v = verdict(factsOf(await card())).verdict;
      expect([what, v === "take_over"]).toEqual([what, false]);
      expect([what, await take()]).toEqual([what, "WF340"]);
    }
    await rows(`UPDATE wf.ws_files SET state = 'active' WHERE id = $1`, [w.payments]);
    expect(verdict(factsOf(await card())).verdict).toBe("take_over");
    expect(await take()).toBe("no-error");
  });

  it("of two presses at once, one makes the job", async () => {
    const w = await world();
    await weekly(w.meera);
    await look(w.meera);
    const id = (await mine(w.meera)).cards[0]!.id;
    await yes(w.meera, id);
    const press = () => pgCode(api.member("ws_repeat_take", w.meera.token, id, "week", 1));
    expect((await Promise.all([press(), press()])).sort()).toEqual(["WF158", "no-error"]);
    expect(await rows(`SELECT 1 FROM wf.ws_schedules WHERE company = $1`, [w.id])).toHaveLength(1);
    expect((await rows(`SELECT action, after FROM wf.ws_changes WHERE company = $1 AND action = 'repeat_taken'`, [w.id]))).toEqual([{ action: "repeat_taken", after: { department: "finance" } }]);
  });

  it("keeps to ten regular jobs a department, and to real days", async () => {
    const w = await world();
    await weekly(w.meera);
    await look(w.meera);
    const id = (await mine(w.meera)).cards[0]!.id;
    await yes(w.meera, id);
    for (const [every, day] of [["week", 8], ["week", 0], ["month", 29], ["year", 1], ["day", 2]] as const) expect(await pgCode(api.member("ws_repeat_take", w.meera.token, id, every, day))).toBe("WF153");
    for (let i = 0; i < 10; i++) await api.member("ws_schedule_set", w.boss.token, "finance", `made-up ${i}`, "week", 1);
    expect(await pgCode(api.member("ws_repeat_take", w.meera.token, id, "week", 1))).toBe("WF254");
  });

  it("is ordinary regular work of the department, for admins only where an admin asked", async () => {
    const w = await world();
    const sam = await api.person(w.boss, "sam", ["finance"]);
    await weekly(w.meera);
    await takeOver(w.meera);
    expect((await api.member("ws_schedules", sam.token)) as unknown[]).toHaveLength(1);
    expect((await mine(sam)).jobs).toMatchObject([{ question: Q, mine: false, canStop: false }]);
    for (const fn of ["ws_repeat_stop", "ws_repeat_now"]) expect(await pgCode(api.member(fn, sam.token, (await job(w.meera)).id))).toBe("WF152");

    const own = await world();
    const eve = await api.person(own.boss, "eve", ["finance"]);
    await weekly(own.boss);
    await takeOver(own.boss);
    expect(await api.member("ws_schedules", eve.token)).toEqual([]);
    expect((await mine(eve)).jobs).toEqual([]);
    expect((await mine(own.boss)).jobs).toHaveLength(1);
  });
});

describe("the standing job", () => {
  it("waits for a newer file, asks for it once, then does the job and hands the agent last time's answer", async () => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera);
    await dash.schedules(monday(1));
    expect(await jobAsks(t.schedule)).toEqual([]);
    expect((await job(w.meera))).toMatchObject({ waiting: true, files: ["payments-nov.xlsx"] });
    await dash.schedules(monday(1));
    expect((await notices(w.meera)).filter((x) => x.kind === "repeat_file").map((x) => x.text)).toEqual(["The regular job in Finance is waiting for a newer payments-nov.xlsx. Add it in Finance."]);
    await newFile(w.meera, "stock.xlsx");
    await dash.schedules(monday(1));
    expect(await jobAsks(t.schedule)).toEqual([]);
    await newFile(w.meera);
    expect(await round(t.schedule, monday(1))).toBe(1);
    expect(await round(t.schedule, monday(1))).toBe(0);
    const [first] = await jobAsks(t.schedule);
    expect(first).toMatchObject({ asked_by: w.meera.id, admins_only: false });
    expect(first!.question).toBe(`${Q}\n\nSay first what has changed since last time.`);
    expect((await rows(`SELECT kind FROM wf.ws_jobs WHERE ask_id = $1`, [first!.id]))).toEqual([{ kind: "role" }]);
    expect((await job(w.meera)).waiting).toBe(false);
    await answer(first!.id, { status: "accepted", sources: ["payments-dec.xlsx"] });
    await newFile(w.meera, "payments-jan.xlsx");
    await dash.schedules(monday(2));
    const second = (await jobAsks(t.schedule))[1]!;
    const about = (await one(`SELECT wf._wr_about(a) AS v FROM wf.ws_asks a WHERE a.id = $1`, [second.id])).v;
    expect(about).toMatchObject({ title: "Not paid", text: "Five have not paid." });
  });

  it("\"Do it now\" runs on the files there are, once at a time, under the same limits", async () => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera, null, null);
    await newFile(w.meera);
    await dash.schedules(monday(1));
    expect(await jobAsks(t.schedule)).toEqual([]);
    await api.member("ws_repeat_now", w.boss.token, t.id);
    expect(await jobAsks(t.schedule)).toMatchObject([{ asked_by: w.meera.id }]);
    expect(await pgCode(api.member("ws_repeat_now", w.meera.token, t.id))).toBe("WF158");
    await rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE schedule_id = $1`, [t.schedule]);
    await rows(`INSERT INTO wf.ws_asks (company, department, asked_by, question) SELECT $1, 'finance', $2, 'x' FROM generate_series(1, 20)`, [w.id, w.meera.id]);
    expect(await pgCode(api.member("ws_repeat_now", w.meera.token, t.id))).toBe("WF254");
  });

  it("gives the job back after two \"not right\" in a row", async () => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera);
    for (const [i, status] of (["not_right", "accepted", "not_right", "not_right"] as const).entries()) {
      await api.member("ws_repeat_now", w.meera.token, t.id);
      await answer((await jobAsks(t.schedule)).at(-1)!.id, { status });
      await dash.schedules(monday(1));
      expect([i, (await mine(w.meera)).jobs.length]).toEqual([i, i < 3 ? 1 : 0]);
    }
    expect((await notices(w.meera)).map((x) => x.text)).toContain("The regular job in Finance is yours again: the last two answers were not right.");
    expect((await mine(w.meera)).stopped).toMatchObject([{ why: "not_right" }]);
    expect((await one(`SELECT ended_at IS NOT NULL AS ended FROM wf.ws_schedules WHERE id = $1`, [t.schedule])).ended).toBe(true);
    expect((await mine(w.boss)).counts).toMatchObject([{ found: 1, taken: 0, stopped: 1 }]);
    expect(await api.owner("ws_owner_repeats", w.id)).toEqual({ found: 1, taken: 0, stopped: 1 });
  });

  it("gives the job back after three results in a row that nobody opened", async () => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera);
    for (const week of [1, 2, 3]) {
      await newFile(w.meera, `payments-${week}.xlsx`);
      expect(await round(t.schedule, monday(week))).toBe(1);
      const result = await answer((await jobAsks(t.schedule)).at(-1)!.id, { status: "new" });
      // Opening one, on its page, is seen.
      if (week === 0) await api.member("ws_result", w.meera.token, result);
    }
    await newFile(w.meera, "payments-4.xlsx");
    expect(await round(t.schedule, monday(4))).toBe(0);
    expect((await mine(w.meera)).stopped).toMatchObject([{ why: "not_opened" }]);
    expect((await notices(w.meera)).map((x) => x.text)).toContain("The regular job in Finance is yours again: nobody opened the last three answers.");
  });

  it("goes on while its answers are opened", async () => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera);
    for (const week of [1, 2, 3, 4]) {
      await newFile(w.meera, `payments-${week}.xlsx`);
      expect([week, await round(t.schedule, monday(week))]).toEqual([week, 1]);
      const result = await answer((await jobAsks(t.schedule)).at(-1)!.id, { status: "new" });
      if (week === 2) await api.member("ws_result", w.meera.token, result);
    }
    expect((await mine(w.meera)).jobs).toHaveLength(1);
  });

  it.each([
    ["leaves the department", async (w: Awaited<ReturnType<typeof world>>) => api.member("ws_set_departments", w.boss.token, w.meera.id, [])],
    ["leaves the company", async (w: Awaited<ReturnType<typeof world>>) => api.member("ws_disable_user", w.boss.token, w.meera.id)],
  ])("stops when the person %s, and the admin is told", async (_name, leave) => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera);
    await api.member("ws_repeat_now", w.meera.token, t.id);
    await leave(w);
    await dash.schedules(monday(1));
    expect((await one(`SELECT ended_at IS NOT NULL AS ended FROM wf.ws_schedules WHERE id = $1`, [t.schedule])).ended).toBe(true);
    expect((await jobAsks(t.schedule)).map((a) => a.state)).toEqual(["cancelled"]);
    expect((await notices(w.boss)).map((x) => x.text)).toEqual(["A regular job in Finance has stopped: the person it ran for cannot have it any more."]);
  });

  it("is quiet while its department is switched off, and goes on after", async () => {
    const w = await world();
    await weekly(w.meera);
    const t = await takeOver(w.meera);
    await newFile(w.meera);
    await api.owner("ws_owner_department_set", "owner", w.id, "finance", false, "made-up reason");
    expect(await round(t.schedule, monday(1))).toBe(0);
    expect((await mine(w.boss)).jobs).toEqual([]);
    for (const fn of ["ws_repeat_stop", "ws_repeat_now"]) expect(await pgCode(api.member(fn, w.boss.token, t.id))).toBe("WF151");
    expect((await one(`SELECT ended_at FROM wf.ws_schedules WHERE id = $1`, [t.schedule])).ended_at).toBeNull();
    await api.owner("ws_owner_department_set", "owner", w.id, "finance", true, "made-up reason");
    expect(await round(t.schedule, monday(1))).toBe(1);
  });

  it("is stopped by the person or an admin, also by \"Stop repeating\", and not suggested again for a while", async () => {
    for (const how of ["mine", "admin", "schedule"] as const) {
      const w = await world();
      await weekly(w.meera);
      const t = await takeOver(w.meera);
      if (how === "schedule") await api.member("ws_schedule_end", w.boss.token, t.schedule);
      else await api.member("ws_repeat_stop", how === "mine" ? w.meera.token : w.boss.token, t.id);
      expect((await mine(w.meera)).jobs).toEqual([]);
      expect((await mine(w.meera)).stopped).toMatchObject([{ why: how === "mine" ? "person" : "admin" }]);
      await rows(`UPDATE wf.ws_repeats SET shown_at = clock_timestamp() - interval '40 days' WHERE id = $1`, [t.id]);
      await look(w.meera);
      expect((await mine(w.meera)).cards).toEqual([]);
      expect(await pgCode(api.member("ws_repeat_stop", w.meera.token, t.id))).toBe("WF158");
      expect((await rows(`SELECT 1 FROM wf.ws_changes WHERE company = $1 AND action = 'repeat_stopped'`, [w.id])).length).toBe(how === "schedule" ? 0 : 1);
    }
  });
});

describe("no custom agents any more", () => {
  it("no role can call any function of the Agent Maker", async () => {
    const all = await rows(`SELECT p.oid::regprocedure::text AS sig, has_function_privilege('wf_member', p.oid, 'EXECUTE') AS member, has_function_privilege('wf_human', p.oid, 'EXECUTE') AS human
                              FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^ws_(owner_)?maker_'`);
    expect(all.length).toBeGreaterThan(20);
    expect(all.filter((r) => r.member || r.human)).toEqual([]);
    const w = await world();
    expect(await pgCode(api.member("ws_maker_propose", w.meera.token, "{}", "{}", [], []))).toBe("42501");
    expect(await pgCode(api.owner("ws_owner_maker_build", "owner", randomUUID(), randomBytes(2).toString("hex") === "" ? "" : "{}", "template"))).toBe("42501");
  });
});
