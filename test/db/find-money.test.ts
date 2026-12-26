import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { freshDb, MIGRATIONS, pgCode, type TestDb } from "./helpers.ts";
import { calls, files } from "./workspace-helpers.ts";

/** Find my money (0077, ADR-0095): what is kept from week to week, who may see it, and what people say. */
let db: TestDb, api: ReturnType<typeof calls>, f: ReturnType<typeof files>;
type Who = { token: string; id: string; company: string };
let a: Who, sam: Who, hana: Who, b: Who;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  f = files(api);
  a = await api.company("acme");
  b = await api.company("beta");
  sam = await api.person(a, "sam", ["sales"]);
  hana = await api.person(a, "hana", ["hr"]);
});
afterAll(async () => db?.drop());

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
type C = { kind: string; key: string; amount: number };
const list = (...c: C[]) => c.map((x) => ({ ...x, title: x.key, facts: [], reasons: [], next: "n", departments: [] }));
const save = (w: Who, cases: C[], asOf: Record<string, string> = { overdue: "2026-12-21" }) =>
  api.member("ws_find_save", w.token, "m", JSON.stringify({ owed: 5, overdue: 5, idle: null, paidMore: null }), "[]", JSON.stringify(asOf), JSON.stringify(list(...cases)));
const page = (w: Who) => api.member("ws_find_page", w.token) as Promise<{ weeks: any[]; cases: any[]; people: any[] }>;
const one = async (w: Who, key: string) => (await page(w)).cases.find((c) => c.title === key);
const say = (w: Who, id: string, outcome: string, on: string | null = null, note = "") => api.member("ws_find_say", w.token, id, outcome, on, note);
/** The week that was saved becomes an earlier one. */
const weekPasses = async (co = "acme") => {
  await rows(`UPDATE wf.ws_find_weeks SET week = week - 7 WHERE company = $1`, [co]);
  await rows(`UPDATE wf.ws_find_cases SET first_week = first_week - 7, seen = (SELECT jsonb_agg(jsonb_set(x, '{week}', to_jsonb(((x->>'week')::date - 7)::text))) FROM jsonb_array_elements(seen) x) WHERE company = $1`, [co]);
};
const ravi = { kind: "overdue", key: "ravi", amount: 900 }, asha = { kind: "overdue", key: "asha", amount: 400 }, valve = { kind: "idle", key: "valve", amount: 70 };

describe("from week to week", () => {
  it("a case is the same case: less, gone, back again; the first week is kept to compare", async () => {
    await save(a, [ravi, asha, valve], { overdue: "2026-12-21", idle: "2026-12-21" });
    await save(a, [ravi, asha, valve], { overdue: "2026-12-21", idle: "2026-12-21" }); // the same week again
    expect((await page(a)).weeks).toHaveLength(1);
    const id = (await one(a, "ravi")).id;
    await weekPasses();
    // This week there is no new stock list: nothing is said about stock.
    await save(a, [{ ...ravi, amount: 300 }]);
    const p = await page(a);
    expect(p.weeks).toHaveLength(2);
    expect(p.cases.find((c) => c.title === "ravi")).toMatchObject({ id, amount: 300, peak: 900, firstAmount: 900, gone: null });
    expect(p.cases.find((c) => c.title === "ravi").seen.map((s: any) => s.amount)).toEqual([900, 300]);
    expect(p.cases.find((c) => c.title === "asha")).toMatchObject({ amount: 0, peak: 400 });
    expect(p.cases.find((c) => c.title === "asha").gone).toBeTruthy();
    expect(p.cases.find((c) => c.title === "valve")).toMatchObject({ amount: 70, gone: null });
    await weekPasses();
    await save(a, [{ ...ravi, amount: 300 }, { ...asha, amount: 450 }]);
    expect(await one(a, "asha")).toMatchObject({ amount: 450, peak: 450, gone: null });
    expect(await rows(`SELECT DISTINCT action FROM wf.ws_changes WHERE company = 'acme' AND who = $1`, [a.id])).toContainEqual({ action: "find_money_made" });
  });
  it("a list that was cut short makes no case go", async () => {
    await save(b, [{ kind: "idle", key: "z", amount: 1 }], { idle: "2026-12-21" });
    await save(b, Array.from({ length: 200 }, (_, i) => ({ kind: "idle", key: `i${i}`, amount: 2 })), { idle: "2026-12-21" });
    expect(await one(b, "z")).toMatchObject({ amount: 1, gone: null });
  });
  it("refuses what is not well formed", async () => {
    for (const c of [{ ...ravi, amount: -1 }, { ...ravi, kind: "other" }, { ...ravi, key: "" }]) expect(await pgCode(save(a, [c]))).toBe("WF153");
    expect(await one(a, "ravi")).toMatchObject({ amount: 300 });
  });
});

describe("who sees and decides", () => {
  it("everything is for admins; a person sees only the case they were given, and no other company any", async () => {
    const id = (await one(a, "ravi")).id;
    for (const fn of ["ws_find_sources"]) expect(await pgCode(api.member(fn, sam.token))).toBe("WF152");
    expect(await pgCode(save(sam, []))).toBe("WF152");
    expect(await page(sam)).toEqual({ weeks: [], cases: [], people: [] });
    expect(await pgCode(api.member("ws_find_case", sam.token, id))).toBe("WF151");
    expect(await pgCode(say(sam, id, "paid"))).toBe("WF151");
    expect(await pgCode(api.member("ws_find_give", sam.token, id, sam.id, null))).toBe("WF152");
    await api.member("ws_find_give", a.token, id, sam.id, null);
    expect((await page(sam)).cases.map((c) => c.title)).toEqual(["ravi"]);
    expect((await api.member("ws_find_case", sam.token, id)).people).toEqual([]);
    expect(await pgCode(api.member("ws_find_case", hana.token, id))).toBe("WF151");
    for (const w of [b]) expect(await pgCode(api.member("ws_find_case", w.token, id))).toBe("WF151");
    expect(await pgCode(api.member("ws_find_give", a.token, id, b.id, null))).toBe("WF153");
    // The notice stands on every page, so it names nobody.
    const told = await rows(`SELECT body FROM wf.ws_notices WHERE user_id = $1 AND kind = 'find_money_case'`, [sam.id]);
    expect(told).toEqual([{ body: "You were given a case in Find my money." }]);
    expect(await api.member("ws_find_home", sam.token)).toEqual({ figures: null, mine: 1, broken: 0 });
  });
  it("what people say can be undone, last thing first; giving up and not counting are an admin's word", async () => {
    const id = (await one(a, "ravi")).id;
    const log = async (w: Who) => (await api.member("ws_find_case", w.token, id)).log as any[];
    expect(await pgCode(say(sam, id, "promised"))).toBe("WF153");
    expect(await pgCode(say(sam, id, "promised", "2020-01-01"))).toBe("WF153");
    for (const o of ["written_off", "not_money"]) expect(await pgCode(say(sam, id, o))).toBe("WF152");
    await say(sam, id, "promised", "2099-01-31", " on the phone ");
    expect(await one(a, "ravi")).toMatchObject({ outcome: "promised", outcomeOn: "2099-01-31", note: "on the phone" });
    expect(await pgCode(say(sam, id, "promised", "2099-01-31", "on the phone"))).toBe("WF158");
    await say(a, id, "not_money");
    const lines = await log(sam);
    expect(lines.map((l) => l.undo)).toEqual([false, false, false]);
    expect(await pgCode(api.member("ws_find_undo", sam.token, lines[0].id))).toBe("WF152");
    expect(await pgCode(api.member("ws_find_undo", a.token, lines[1].id))).toBe("WF157");
    await api.member("ws_find_undo", a.token, lines[0].id);
    expect(await one(a, "ravi")).toMatchObject({ outcome: "promised", note: "on the phone" });
    await api.member("ws_find_undo", sam.token, lines[1].id);
    expect(await one(a, "ravi")).toMatchObject({ outcome: null, outcomeOn: null, note: null });
    expect(await pgCode(db.pool.query(`UPDATE wf.ws_find_log SET after = '{}'`))).toBe("WF159");
  });
  it("a promise is broken only when a newer list still has the case", async () => {
    const id = (await one(a, "ravi")).id;
    await say(a, id, "promised", "2099-01-31");
    await rows(`UPDATE wf.ws_find_cases SET outcome_on = '2026-12-20' WHERE id = $1`, [id]);
    expect((await api.member("ws_find_home", a.token)).broken).toBe(1);
    await rows(`UPDATE wf.ws_find_cases SET outcome_on = '2026-12-21' WHERE id = $1`, [id]);
    expect((await api.member("ws_find_home", a.token)).broken).toBe(0);
  });
  it("reads a list only for an admin, and a list can be left out", async () => {
    const id = await f.add(hana.token, "hr", "pay.csv"), doc = await f.add(hana.token, "hr", "note.txt");
    const content = (w: Who, file: string) => api.member("ws_find_content", w.token, file);
    expect(await pgCode(content(hana, id))).toBe("WF152");
    expect(await pgCode(content(b, id))).toBe("WF151");
    expect(await pgCode(content(a, doc))).toBe("WF151");
    expect(await pgCode(content(a, id))).toBe("no-error");
    await api.member("ws_find_skip", a.token, id, true);
    expect((await api.member("ws_find_sources", a.token)).files).toMatchObject([{ id, skipped: true }]);
    await api.member("ws_find_skip", a.token, id, false);
    expect((await api.member("ws_find_sources", a.token)).files).toMatchObject([{ id, skipped: false }]);
  });
});

describe("rollback of 0077", () => {
  it("goes with data in place, keeps the files, and applies again", async () => {
    const n = (await rows(`SELECT count(*)::int AS n FROM wf.ws_files`))[0].n;
    await migrateDown(db.pool, MIGRATIONS, readdirSync(MIGRATIONS).filter((f) => f.endsWith(".up.sql")).length - 76);
    expect((await rows(`SELECT (SELECT count(*)::int FROM pg_proc WHERE proname ~ '^(_fm_|ws_find_)') AS f, to_regclass('wf.ws_find_cases') AS t`))[0]).toEqual({ f: 0, t: null });
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_files`))[0].n).toBe(n);
    await migrateUp(db.pool, MIGRATIONS);
    await save(a, [ravi]);
    expect((await page(a)).cases).toHaveLength(1);
  });
});
