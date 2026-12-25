import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { carryOnce, makeRegular } from "../../src/workspace/carrier.ts";
import { carrierLoginProblems } from "../../src/workspace/store.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { asRole, baseConfig, freshDb, migrateDownThrough, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { makers, WORK } from "./outcome-helpers.ts";
import { calls } from "./workspace-helpers.ts";

/** The Outcome department and its carrier (ADR-0055). */
let db: TestDb;
let api: ReturnType<typeof calls>;
let mk: ReturnType<typeof makers>;
type Who = { token: string; id: string; email: string; company: string };
let boss: Who, sam: Who, fay: Who, hana: Who, ria: Who, fred: Who, olive: Who, beta: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  mk = makers(db.pool);
  boss = await api.company("acme");
  beta = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
  fay = await api.person(boss, "fay", ["finance"]);
  hana = await api.person(boss, "hana", ["hr"]);
  ria = await api.person(boss, "ria", ["reports"]);
  fred = await api.person(boss, "fred", ["front_desk"]);
  olive = await api.person(boss, "olive", ["outcome"]);
});
afterAll(async () => db?.drop());

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const code = (p: Promise<unknown>) => pgCode(p);
const m = (fn: string, w: Who, ...args: unknown[]) => api.member(fn, w.token, ...args) as Promise<any>;
const outcome = (w: Who, o: { department?: string; kind?: string; q?: string; from?: string; to?: string; before?: string } = {}) =>
  m("ws_outcome", w, o.department ?? null, o.kind ?? null, o.q ?? null, o.from ?? null, o.to ?? null, o.before ?? null) as Promise<{ results: any[]; departments: any[]; asks: any[]; more: boolean; testCompany: boolean }>;
const titles = async (w: Who, o = {}) => (await outcome(w, o)).results.map((r) => r.title).sort();
const notices = async (w: Who) => ((await m("ws_my_notices", w)) as Array<{ kind: string; text: string }>).filter((n) => n.kind.startsWith("result"));
const count = async (table: string) => Number((await rows(`SELECT count(*) AS n FROM wf.${table}`))[0].n);
/** Empties the Outcome tables between groups of tests. */
async function clear() {
  await db.pool.query(`TRUNCATE wf.ws_worth, wf.ws_asks, wf.ws_schedules, wf.ws_result_lessons, wf.ws_result_changes, wf.ws_receipts, wf.ws_results, wf.ws_errands, wf.ws_frontdesk_reports;
    UPDATE wf.ws_notices SET dismissed_at = now() WHERE dismissed_at IS NULL`);
}
const stopOff = () => db.pool.query(`ALTER TABLE wf.stops DISABLE TRIGGER USER; UPDATE wf.stops SET ended_at = now(), ended_by = 'test' WHERE ended_at IS NULL; ALTER TABLE wf.stops ENABLE TRIGGER USER`);
const resultOf = async (w: Who, title: string | RegExp) => {
  const found = (await outcome(w)).results.find((r) => (typeof title === "string" ? r.title === title : title.test(r.title)));
  if (!found) throw new Error(`${w.email} does not see ${title}`);
  return found.id as string;
};

describe("the department", () => {
  it("is the 14th of every company, old and new, and being in it gives no right to anything", async () => {
    for (const c of ["acme", "beta"]) expect((await rows(`SELECT name, position FROM wf.ws_departments WHERE company = $1 AND slug = 'outcome'`, [c]))[0]).toEqual({ name: "Outcome", position: 14 });
    await clear();
    await mk.draft("acme");
    await mk.dash.run();
    expect(await titles(olive)).toEqual([]);
    expect((await outcome(olive)).departments).toEqual([]);
    expect((await m("ws_parcel_targets", sam, "sales")).targets.map((t: any) => t.slug)).not.toContain("outcome");
  });
});

describe("carrying, exactly once", () => {
  beforeEach(async () => { await stopOff(); await clear(); });

  it("leaves an errand in the same transaction as the finished work, for a company with a site only", async () => {
    await mk.draft("acme");
    await mk.draft("nosite");
    expect((await rows(`SELECT company, maker, department, state FROM wf.ws_errands`))).toEqual([{ company: "acme", maker: "sales", department: "sales", state: "waiting" }]);
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`INSERT INTO wf.ws_frontdesk_reports (company, week, summary) VALUES ('acme', '2026-01-05', '{}')`);
      await c.query(`SELECT wf._rs_hand('acme', 'front_desk', '2026-01-05', 'front_desk')`);
      await c.query("ROLLBACK");
    } finally { c.release(); }
    expect(await count("ws_errands")).toBe(1);
  });

  it("delivers once, with a receipt, and a repeat gives the same receipt", async () => {
    await mk.draft("acme");
    const j = (await mk.dash.claim())!;
    expect(Object.keys(j).sort()).toEqual(["company", "errand", "fence", "maker"]);
    expect(await mk.dash.claim("dash-2")).toBeNull();
    const first = await mk.dash.deliver(j);
    expect(first.state).toBe("delivered");
    expect(await mk.dash.deliver(j)).toEqual(first);
    expect(await mk.dash.back(j)).toBe("delivered");
    expect([await count("ws_results"), await count("ws_receipts")]).toEqual([1, 1]);
    expect(await mk.dash.claim()).toBeNull();
  });

  it("survives a crash after every step: claim, check, deliver inside its transaction, deliver committed", async () => {
    await mk.draft("acme");
    // Crash right after the claim.
    const a = (await mk.dash.claim("a", 0.1))!;
    await sleep(150);
    // Crash right after the check.
    const b = (await mk.dash.claim("b", 0.1))!;
    expect(b.errand).toBe(a.errand);
    expect(await mk.dash.check(b)).toEqual([]);
    expect(await code(mk.dash.deliver(a))).toBe("WF250");
    expect(await code(mk.dash.check(a))).toBe("WF250");
    await sleep(150);
    // Crash in the middle of the delivery: the connection dies before COMMIT.
    const c = (await mk.dash.claim("c", 0.1))!;
    const conn = await db.pool.connect();
    await conn.query("BEGIN");
    await conn.query(`SET LOCAL ROLE wf_carrier`);
    await conn.query(`SELECT wf.wc_deliver($1, $2)`, [c.errand, c.fence]);
    const pid = (await conn.query(`SELECT pg_backend_pid() AS p`)).rows[0].p;
    conn.on("error", () => {});
    await db.pool.query(`SELECT pg_terminate_backend($1)`, [pid]);
    conn.release(true);
    await sleep(200);
    expect([await count("ws_results"), await count("ws_receipts"), (await rows(`SELECT state FROM wf.ws_errands`))[0].state]).toEqual([0, 0, "carrying"]);
    // Crash after the commit: nothing is left to do.
    const d = (await mk.dash.claim("d", 0.1))!;
    await mk.dash.deliver(d);
    await sleep(150);
    expect(await mk.dash.claim("e")).toBeNull();
    expect([await count("ws_results"), await count("ws_receipts")]).toEqual([1, 1]);
    expect((await notices(sam))).toHaveLength(1);
  });

  it("two carriers at once, and the same delivery called twice at once, give one result each", async () => {
    for (let i = 0; i < 6; i++) await mk.draft("acme");
    await Promise.all([mk.dash.run(), mk.dash.run(), mk.dash.run()]);
    expect([await count("ws_results"), await count("ws_receipts")]).toEqual([6, 6]);
    await mk.draft("acme");
    const j = (await mk.dash.claim())!;
    const [x, y] = await Promise.all([mk.dash.deliver(j), mk.dash.deliver(j)]);
    expect(x).toEqual(y);
    expect(await count("ws_results")).toBe(7);
  });

  it("the database holds the line by itself: one result and one receipt per errand", async () => {
    await mk.draft("acme");
    await mk.dash.run();
    const again = `INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at)
      SELECT company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at FROM wf.ws_results`;
    expect(await code(db.pool.query(again))).toBe("23505");
    expect(await code(db.pool.query(`INSERT INTO wf.ws_receipts (company, errand_id, result_id, carrier) SELECT company, errand_id, result_id, carrier FROM wf.ws_receipts`))).toBe("23505");
    expect(await code(db.pool.query(`DELETE FROM wf.ws_receipts`))).toBe("WF255");
  });

  it("incomplete work goes back with what is missing and is never delivered in part", async () => {
    await mk.shop("acme", { claims: false });
    const j = (await mk.dash.claim())!;
    expect(await mk.dash.check(j)).toEqual(["the sources"]);
    expect(await code(mk.dash.deliver(j))).toBe("WF251");
    expect(await mk.dash.back(j)).toBe("returned");
    expect((await rows(`SELECT state, missing FROM wf.ws_errands`))[0]).toEqual({ state: "returned", missing: ["the sources"] });
    expect(await count("ws_results")).toBe(0);
    expect((await notices(ria)).map((n) => n.text)).toEqual(["Dash sent work back to Reports: it is missing the sources."]);
    expect(await notices(sam)).toEqual([]);
    expect(await mk.dash.claim()).toBeNull();
  });

  it("returns nothing that is complete", async () => {
    await mk.draft("acme");
    const j = (await mk.dash.claim())!;
    expect(await code(mk.dash.back(j))).toBe("WF252");
  });

  it("names each missing part", async () => {
    await mk.diagnosis("acme", { verdict: null, files: [], summary: "", tryNext: [] });
    const j = (await mk.dash.claim())!;
    expect(await mk.dash.check(j)).toEqual(["the answer", "the sources", "the next step"]);
  });

  it("the front desk hands a week once; a returned week can be handed again, complete", async () => {
    expect(await mk.frontDesk("acme", "2026-12-07", { byReason: {} })).toBe("waiting");
    expect(await mk.dash.run()).toEqual(["returned"]);
    expect(await mk.frontDesk("acme", "2026-12-07")).toBe("waiting");
    expect(await mk.dash.run()).toEqual(["delivered"]);
    expect(await mk.frontDesk("acme", "2026-12-07", { total: 99 })).toBe("delivered");
    expect([await count("ws_results"), await count("ws_errands")]).toEqual([1, 1]);
    expect(await mk.frontDesk("nosite")).toBe("no company");
  });

  it("a claim that outlived a return delivers nothing, even when the work is handed again", async () => {
    await mk.frontDesk("acme", "2026-11-30", { byReason: {} });
    const j = (await mk.dash.claim())!;
    expect(await mk.dash.back(j)).toBe("returned");
    await mk.frontDesk("acme", "2026-11-30");
    expect(await mk.dash.deliver(j)).toEqual({ state: "waiting" });
    expect(await count("ws_results")).toBe(0);
    expect(await mk.dash.run()).toEqual(["delivered"]);
  });

  it("obeys the stop button and carries on after the start", async () => {
    await mk.draft("acme");
    await mk.draft("beta");
    const j = (await mk.dash.claim())!;
    await m("ws_stop", boss, "quarter end");
    expect(await code(mk.dash.deliver(j))).toBe("WF190");
    expect((await mk.dash.claim())!.company).toBe("beta");
    expect(await mk.dash.claim()).toBeNull();
    expect(await count("ws_results")).toBe(0);
    await m("ws_start", boss, "");
    await db.pool.query(`UPDATE wf.ws_errands SET lease_until = now() - interval '1 second' WHERE state = 'carrying'`);
    await mk.dash.run();
    expect(await count("ws_results")).toBe(2);
  });

  it("a delivery already under way and a stop never pass each other", async () => {
    await mk.draft("acme");
    const j = (await mk.dash.claim())!;
    const conn = await db.pool.connect();
    try {
      await conn.query("BEGIN");
      await conn.query(`SET LOCAL ROLE wf_carrier`);
      await conn.query(`SELECT wf.wc_deliver($1, $2)`, [j.errand, j.fence]);
      let stopped = false;
      const stop = m("ws_stop", boss, "now").then(() => (stopped = true));
      await sleep(150);
      expect(stopped).toBe(false);
      await conn.query("COMMIT");
      await stop;
    } finally { conn.release(); }
  });
});

describe("who sees what", () => {
  let all: Record<string, string>;
  beforeAll(async () => {
    await stopOff();
    await clear();
    await mk.draft("acme", { business: "Sales Cafe" });
    await mk.shop("acme", { title: "Shop week" });
    await mk.frontDesk("acme");
    await mk.diagnosis("acme", { title: "Money check" });
    await mk.diagnosis("acme", { title: "Pay check", domains: ["hr"] });
    await mk.diagnosis("acme", { title: "Payroll file check", files: ["payroll-nov.csv"] });
    const ask = await m("ws_ask", hana, "hr", "Make a joining checklist for Asha");
    const job = (await mk.askClaim())!;
    await mk.askFinish(job.ask, job.fence, { ...WORK, title: "Asha joining" });
    await mk.dash.run();
    all = Object.fromEntries((await outcome(boss)).results.map((r) => [r.title, r.id]));
    expect(ask).toBeTruthy();
  });
  const sees = (): Array<[Who, string[]]> => [
    [boss, ["Asha joining", "Draft email for Sales Cafe", "Front desk: week of 2026-12-14", "Money check", "Pay check", "Payroll file check", "Shop week"]],
    [sam, ["Draft email for Sales Cafe"]], [fay, ["Money check"]], [hana, ["Asha joining"]], [ria, ["Shop week"]], [fred, ["Front desk: week of 2026-12-14"]], [olive, []], [beta, []],
  ];

  it("each person lists, counts and finds only their departments' results", async () => {
    for (const [who, mine] of sees()) {
      const o = await outcome(who);
      expect({ who: who.email, got: o.results.map((r) => r.title).sort() }).toEqual({ who: who.email, got: mine });
      expect(o.departments.reduce((n, d) => n + d.count, 0), who.email).toBe(mine.length);
      const text = JSON.stringify(o);
      for (const title of Object.keys(all)) if (!mine.includes(title)) expect(text, `${who.email} ${title}`).not.toContain(title);
      if (who !== boss && who !== hana && who !== beta) expect(text).not.toMatch(/Asha|joining|"hr"/);
      for (const title of Object.keys(all)) expect((await outcome(who, { q: title })).results.length, `${who.email} searches ${title}`).toBe(mine.includes(title) ? 1 : 0);
    }
  });

  it("no one opens, reads evidence of, decides, changes, asks about, saves or undoes another's result", async () => {
    for (const [who, mine] of sees()) {
      for (const [title, id] of Object.entries(all)) {
        if (mine.includes(title)) continue;
        const tries: Array<[string, unknown[]]> = [
          ["ws_result", [id]], ["ws_result_evidence", [id, 0]], ["ws_result_accept", [id]], ["ws_result_not_right", [id, "no"]],
          ["ws_result_change", [id, "x", null, null]], ["ws_result_ask", [id, "why"]], ["ws_result_taken", [id, "saved"]],
        ];
        for (const [fn, args] of tries) expect(await code(m(fn, who, ...args)), `${who.email} ${fn} ${title}`).toBe("WF151");
      }
    }
    expect(await count("ws_result_changes")).toBe(0);
    const change = Number(await m("ws_result_accept", sam, all["Draft email for Sales Cafe"]));
    for (const who of [fay, hana, olive, beta]) expect(await code(m("ws_result_undo", who, change)), who.email).toBe("WF151");
    await m("ws_result_undo", sam, change);
  });

  it("a department filter for a department that is not mine is not found", async () => {
    for (const d of ["hr", "finance", "legal", "nope"]) expect(await code(outcome(sam, { department: d })), d).toBe("WF151");
    expect(await titles(hana, { department: "hr" })).toEqual(["Asha joining"]);
  });

  it("paging cannot be pointed at a result I may not see", async () => {
    expect((await outcome(sam, { before: all["Pay check"] })).results).toEqual([]);
  });

  it("notices go to the department, or to admins when only they may see, and never name the work", async () => {
    const texts = async (w: Who) => (await notices(w)).map((n) => n.text).sort();
    expect(await texts(sam)).toEqual(["A new result from Sales is in Outcome."]);
    // A department with people of its own tells them, not every admin.
    expect((await notices(boss)).filter((n) => n.kind === "result_new")).toEqual([]);
    expect(await texts(hana)).toEqual(["A new result from HR is in Outcome."]);
    expect(await texts(fay)).toEqual(["A new result from Finance is in Outcome."]);
    expect(await texts(olive)).toEqual([]);
    expect(await texts(beta)).toEqual([]);
    // The two admin-only check-ups made one notice for the admin, none for Finance.
    expect((await notices(boss)).filter((n) => n.kind === "result_restricted").map((n) => n.text)).toEqual(["A new result from Finance is in Outcome."]);
  });

  it("a right that is taken away takes the results and the notices with it", async () => {
    const ian = await api.person(boss, "ian", ["sales"], true);
    expect((await titles(ian)).length).toBe(7);
    await db.pool.query(`SELECT wf._rs_notice($1, 'finance', 'result_restricted', 'A new result from Finance is in Outcome.')`, [ian.id]);
    await m("ws_set_admin", boss, ian.id, false);
    const s = await api.signIn("acme", ian.email);
    expect(await titles({ ...ian, token: s })).toEqual(["Draft email for Sales Cafe"]);
    expect(await code(m("ws_result", { ...ian, token: s }, all["Pay check"]))).toBe("WF151");
    await m("ws_set_departments", boss, ian.id, ["finance"]);
    expect(await titles({ ...ian, token: s })).toEqual(["Money check"]);
    expect((await notices({ ...ian, token: s })).map((n) => n.text)).toEqual([]);
  });

  it("an admin who opens another department's result is written into the history", async () => {
    await db.pool.query(`ALTER TABLE wf.ws_changes DISABLE TRIGGER USER; DELETE FROM wf.ws_changes WHERE action = 'viewed_department'; ALTER TABLE wf.ws_changes ENABLE TRIGGER USER`);
    await m("ws_result", boss, all["Asha joining"]);
    expect((await rows(`SELECT after->>'department' AS d FROM wf.ws_changes WHERE action = 'viewed_department' AND who = $1`, [boss.id])).map((r) => r.d)).toEqual(["hr"]);
  });

  it("evidence shows the calculation and the records, to those who may; deleted records are gone", async () => {
    const r = await m("ws_result", fay, all["Money check"]);
    expect(r.saving).toContain("₹45,000 once");
    const e = await m("ws_result_evidence", fay, all["Money check"], 0);
    expect(e.figures[0]).toMatchObject({ tool: "compute_duplicate_payments", records: [{ file: "bank.csv", row: 1 }] });
    expect(await code(m("ws_result_evidence", fay, all["Money check"], 99))).toBe("WF151");
    expect(await code(m("ws_result_evidence", fay, all["Money check"], -1))).toBe("WF151");
  });

  it("a search cannot confirm a long number that is masked on the page", async () => {
    await db.pool.query(`UPDATE wf.ws_results SET answer = 'Account 1234567890 was paid.' WHERE id = $1`, [all["Money check"]]);
    expect((await outcome(fay, { q: "1234567890" })).results).toEqual([]);
    expect((await outcome(fay, { q: "was paid" })).results).toHaveLength(1);
    await db.pool.query(`UPDATE wf.ws_results SET answer = 'Account 1234 5678 9012 was paid.' WHERE id = $1`, [all["Money check"]]);
    expect((await outcome(fay, { q: "5678" })).results).toEqual([]);
  });

  it("filters by kind and date, and treats search marks as text", async () => {
    expect(await titles(boss, { kind: "list" })).toEqual(["Asha joining", "Front desk: week of 2026-12-14"]);
    expect(await titles(boss, { q: "%" })).toEqual([]);
    expect(await titles(boss, { from: "2000-01-01", to: "2000-01-02" })).toEqual([]);
    expect((await titles(boss, { from: "2000-01-01" })).length).toBe(7);
  });

  it("the database refuses the tables and other roles' functions", async () => {
    for (const role of ["wf_member", "wf_carrier", "wf_agent"]) {
      for (const t of ["ws_results", "ws_errands", "ws_receipts", "ws_asks", "diag_reports", "sales_drafts", "ws_users"]) {
        expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT * FROM wf.${t}`))), `${role} ${t}`).toBe("42501");
      }
    }
    const callable = async (role: string) => (await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND has_function_privilege($1, oid, 'EXECUTE') ORDER BY 1`, [role])).map((r) => r.proname);
    expect(await callable("wf_carrier")).toEqual(["wc_check", "wc_claim", "wc_deliver", "wc_return", "wc_schedules", "wc_wanted_close", "wc_wanted_next", "wc_wanted_place", "wc_worth_ask"]);
    expect((await callable("wf_human")).filter((f) => /^_rs_|^wc_|^ws_result|^ws_outcome/.test(f))).toEqual([]);
    expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT wf._rs_hand('acme', 'ask', 'x', 'hr')`)))).toBe("42501");
    expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT wf.frontdesk_hand('acme', '2026-01-01', '{}')`)))).toBe("42501");
  });

  it("nothing is kept in the Outcome department itself", async () => {
    expect(await code(db.pool.query(`INSERT INTO wf.ws_parcels (company, from_department, to_department, kind, title, note, sender) VALUES ('acme', 'sales', 'outcome', 'request', 't', '', $1)`, [sam.id]))).toBe("WF258");
    expect(await code(m("ws_ask", boss, "outcome", "x"))).toBe("WF258");
    expect(await code(m("ws_schedule_set", boss, "outcome", "x", "week", 1))).toBe("WF258");
  });
});

describe("deciding", () => {
  let id: string;
  beforeEach(async () => {
    await stopOff();
    await clear();
    await mk.draft("acme", { business: "Sales Cafe" });
    await mk.dash.run();
    id = await resultOf(sam, /Sales Cafe/);
  });
  const state = async () => m("ws_result", sam, id);

  it("accepts once, changes beside the original, and tells the maker's department and the Trainer", async () => {
    await m("ws_result_accept", sam, id);
    expect(await code(m("ws_result_accept", sam, id))).toBe("WF252");
    await m("ws_result_change", sam, id, null, null, "Hello, my own words.");
    const r = await state();
    expect(r.sections.at(-1).text).toContain("no booking button");
    expect(r.edited).toEqual({ text: "Hello, my own words." });
    expect(await code(m("ws_result_change", sam, id, null, null, "Hello, my own words."))).toBe("WF252");
    expect(await code(m("ws_result_change", sam, id, "  ", null, null))).toBe("WF153");
    expect((await rows(`SELECT department, maker, kind, withdrawn FROM wf.ws_result_lessons`))).toEqual([{ department: "sales", maker: "sales", kind: "changed", withdrawn: false }]);
    expect((await notices(sam)).map((n) => n.kind)).toContain("result_lesson");
  });

  it("not right needs a reason", async () => {
    expect(await code(m("ws_result_not_right", sam, id, " "))).toBe("WF153");
    await m("ws_result_not_right", sam, id, "They have a booking button.");
    expect((await state()).status).toBe("not_right");
    expect(await code(m("ws_result_change", sam, id, "x", null, null))).toBe("WF252");
    expect((await rows(`SELECT kind FROM wf.ws_result_lessons`))).toEqual([{ kind: "not_right" }]);
  });

  it("undoes the latest decision only, puts back the exact state, once", async () => {
    const a = Number(await m("ws_result_accept", sam, id));
    const b = Number(await m("ws_result_change", sam, id, "Better answer", null, null));
    expect(await code(m("ws_result_undo", sam, a))).toBe("WF253");
    await m("ws_result_undo", sam, b);
    expect(await state()).toMatchObject({ status: "accepted", edited: null });
    expect((await rows(`SELECT withdrawn FROM wf.ws_result_lessons`))).toEqual([{ withdrawn: true }]);
    expect(await code(m("ws_result_undo", sam, b))).toBe("WF253");
    await m("ws_result_undo", sam, a);
    expect(await state()).toMatchObject({ status: "new", decidedBy: null });
  });

  it("two people deciding at once: one wins", async () => {
    const out = await Promise.all([code(m("ws_result_accept", sam, id)), code(m("ws_result_accept", boss, id))]);
    expect(out.sort()).toEqual(["WF252", "no-error"]);
  });

  it("history cannot be rewritten", async () => {
    await m("ws_result_not_right", sam, id, "wrong");
    expect(await code(db.pool.query(`UPDATE wf.ws_result_changes SET note = 'other'`))).toBe("WF255");
    expect(await code(db.pool.query(`DELETE FROM wf.ws_result_changes`))).toBe("WF255");
  });

  it("deleting the source wipes the copy, the person's words and the list", async () => {
    await m("ws_result_change", sam, id, "About Sales Cafe", null, null);
    const d = await rows(`SELECT ref FROM wf.ws_errands`);
    await db.pool.query(`SELECT wf._rs_wipe('acme', 'sales', $1)`, [d[0].ref]);
    expect(await titles(sam)).toEqual([]);
    expect(await code(m("ws_result", sam, id))).toBe("WF151");
    expect(JSON.stringify(await rows(`SELECT * FROM wf.ws_results`)) + JSON.stringify(await rows(`SELECT * FROM wf.ws_result_changes`))).not.toContain("Sales Cafe");
  });
});

describe("a source that is deleted", () => {
  beforeEach(async () => { await stopOff(); await clear(); });
  it("sales erasure and check-up erasure reach Outcome", async () => {
    const d = await mk.draft("acme", { business: "Erase Me Cafe" });
    await mk.diagnosis("beta", { title: "Beta check" });
    await mk.dash.run();
    await db.pool.query(`SELECT wf.sales_lead_erase('acme', $1, (wf.sales_lead_erase_preview('acme', $1))->>'fingerprint', 'owner', 'asked')`, [d.lead]);
    await db.pool.query(`SELECT wf.diag_erase_client('beta', 'owner', 'asked', 'beta')`);
    expect(await titles(sam)).toEqual([]);
    expect(await titles(beta)).toEqual([]);
    expect(JSON.stringify(await rows(`SELECT * FROM wf.ws_results`))).not.toMatch(/Erase Me|Beta check/);
  });
  it("work deleted before Dash arrives is not delivered", async () => {
    const d = await mk.draft("acme");
    const j = (await mk.dash.claim())!;
    await db.pool.query(`SELECT wf.sales_lead_erase('acme', $1, (wf.sales_lead_erase_preview('acme', $1))->>'fingerprint', 'owner', 'asked')`, [d.lead]);
    expect((await mk.dash.deliver(j)).state).toBe("withdrawn");
    expect(await count("ws_results")).toBe(0);
  });
});

describe("a check-up that mixes departments", () => {
  beforeEach(async () => { await stopOff(); await clear(); });
  it("goes to Finance only when every finding is about money", async () => {
    await mk.diagnosis("acme", { title: "Money only", domains: ["finance", "cash_flow"] });
    await mk.diagnosis("acme", { title: "With sales", domains: ["pricing", "sales"] });
    await mk.diagnosis("acme", { title: "Staff sheet", files: ["staff-list.csv"] });
    await mk.dash.run();
    expect(await titles(fay)).toEqual(["Money only"]);
    expect(await titles(boss)).toEqual(["Money only", "Staff sheet", "With sales"]);
  });
  it("a question about a deleted result, and its answer, are deleted with it", async () => {
    const d = await mk.draft("acme", { business: "Erase Me Cafe" });
    await mk.dash.run();
    await m("ws_result_ask", sam, await resultOf(sam, /Draft/), "Why Erase Me Cafe?");
    const job = (await mk.askClaim())!;
    await mk.askFinish(job.ask, job.fence, { ...WORK, scope: "sales", answer: "Erase Me Cafe has no booking button." });
    await mk.dash.run();
    expect(await titles(sam)).toHaveLength(2);
    await db.pool.query(`SELECT wf.sales_lead_erase('acme', $1, (wf.sales_lead_erase_preview('acme', $1))->>'fingerprint', 'owner', 'asked')`, [d.lead]);
    expect(await titles(sam)).toEqual([]);
    expect(JSON.stringify([await rows(`SELECT * FROM wf.ws_results`), await rows(`SELECT * FROM wf.ws_asks`)])).not.toContain("Erase Me");
  });
});

describe("ask for work and regular work", () => {
  beforeEach(async () => { await stopOff(); await clear(); });
  const line = async (w: Who) => (await outcome(w)).asks[0];

  it("shows asked, working, being carried, arrived", async () => {
    await m("ws_ask", sam, "sales", "Who should we call first?");
    expect((await line(sam)).state).toBe("asked");
    const job = (await mk.askClaim())!;
    expect((await line(sam)).state).toBe("working");
    await mk.askFinish(job.ask, job.fence, WORK);
    expect((await line(sam)).state).toBe("being_carried");
    expect(await code(mk.askFinish(job.ask, job.fence, WORK))).toBe("WF259");
    await mk.dash.run();
    const l = await line(sam);
    expect(l.state).toBe("arrived");
    expect((await m("ws_result", sam, l.result)).department).toBe("sales");
  });

  it("an agent that crashed loses its claim to the next", async () => {
    await m("ws_ask", sam, "sales", "q");
    const a = (await mk.askClaim(0.05))!;
    await sleep(100);
    const b = (await mk.askClaim())!;
    expect(await code(mk.askFinish(a.ask, a.fence, WORK))).toBe("WF259");
    await mk.askFinish(b.ask, b.fence, WORK);
    expect(await count("ws_errands")).toBe(1);
  });

  it("incomplete answers go back to the agent with what is missing, twice at most", async () => {
    await m("ws_ask", sam, "sales", "q");
    for (let i = 0; i < 3; i++) {
      const job = (await mk.askClaim())!;
      expect(job.missing).toEqual(i ? ["the saving line"] : null);
      await mk.askFinish(job.ask, job.fence, { ...WORK, saving: "" });
      await mk.dash.run();
    }
    expect(await mk.askClaim()).toBeNull();
    expect((await line(sam)).state).toBe("sent_back");
    expect(await count("ws_results")).toBe(0);
  });

  it("asks only for my departments, cancels only my own, and limits open ones", async () => {
    expect(await code(m("ws_ask", sam, "hr", "pay of everyone"))).toBe("WF151");
    expect(await code(m("ws_ask", olive, "sales", "q"))).toBe("WF151");
    expect(await code(m("ws_ask", sam, "sales", " "))).toBe("WF153");
    const id = await m("ws_ask", sam, "sales", "q");
    expect(await code(m("ws_ask_cancel", hana, id))).toBe("WF151");
    expect(await code(m("ws_ask_cancel", beta, id))).toBe("WF151");
    const sue = await api.person(boss, "sue", ["sales"]);
    expect(await code(m("ws_ask_cancel", sue, id))).toBe("WF152");
    await m("ws_ask_cancel", sam, id);
    expect(await code(m("ws_ask_cancel", sam, id))).toBe("WF259");
    for (let i = 0; i < 20; i++) await m("ws_ask", sam, "sales", `q${i}`);
    expect(await code(m("ws_ask", sam, "sales", "one more"))).toBe("WF254");
  });

  it("a question about a result goes to the agent of its department; an admin may ask about an admin-only one, and only admins see it", async () => {
    await mk.draft("acme");
    await mk.diagnosis("acme", { domains: ["hr"], title: "Pay check" });
    await mk.dash.run();
    await m("ws_result_ask", sam, await resultOf(sam, /Draft/), "Why this cafe?");
    expect((await line(sam)).department).toBe("sales");
    await m("ws_result_ask", boss, await resultOf(boss, "Pay check"), "why this pay?");
    expect(JSON.stringify(await rows(`SELECT department, admins_only FROM wf.ws_asks WHERE question = 'why this pay?'`))).toBe('[{"department":"finance","admins_only":true}]');
  });

  it("an admin sets a day; each period asks once, whatever runs when; stop holds it back", async () => {
    expect(await code(m("ws_schedule_set", sam, "sales", "weekly list", "week", 1))).toBe("WF152");
    for (const [every, day] of [["week", 8], ["week", 0], ["month", 29], ["day", 2], ["day", 0], ["year", 1]] as const) expect(await code(m("ws_schedule_set", boss, "sales", "x", every, day)), `${every} ${day}`).toBe("WF153");
    const id = await m("ws_schedule_set", boss, "sales", "Weekly call list", "week", 3);
    await db.pool.query(`UPDATE wf.ws_schedules SET created_at = '2027-01-01'`);
    expect(await mk.dash.schedules("2027-01-05T10:00:00+05:30")).toBe(0); // Tuesday, before the day
    expect(await mk.dash.schedules("2027-01-06T10:00:00+05:30")).toBe(1);
    expect((await Promise.all([mk.dash.schedules("2027-01-07T10:00:00+05:30"), mk.dash.schedules("2027-01-07T10:00:00+05:30")]))).toEqual([0, 0]);
    await m("ws_stop", boss, "x");
    expect(await mk.dash.schedules("2027-01-13T10:00:00+05:30")).toBe(0);
    await m("ws_start", boss, "");
    expect(await mk.dash.schedules("2027-01-14T10:00:00+05:30")).toBe(1);
    expect(await m("ws_schedules", hana)).toEqual([]);
    expect(await code(m("ws_schedule_end", sam, id))).toBe("WF152");
    expect(await code(m("ws_schedule_end", beta, id))).toBe("WF151");
    await m("ws_schedule_end", boss, id);
    expect(await mk.dash.schedules("2027-02-03T10:00:00+05:30")).toBe(0);
  });

  it("a schedule made after this period's day starts with the next", async () => {
    await m("ws_schedule_set", boss, "finance", "Monthly summary", "month", 5);
    await db.pool.query(`UPDATE wf.ws_schedules SET created_at = '2027-03-20'`);
    expect(await mk.dash.schedules("2027-03-25T10:00:00+05:30")).toBe(0);
    expect(await mk.dash.schedules("2027-04-05T10:00:00+05:30")).toBe(1);
  });
});

describe("the app's owner", () => {
  it("is closed out of every company but their own test companies, which cannot be decided later", async () => {
    await api.owner("ws_owner_create_test_company", "owner", "mytest", "My test");
    expect(await api.owner("owner_closed_companies")).toEqual(["acme", "beta"]);
    expect(await api.owner("ws_owner_test_companies")).toEqual(["mytest"]);
    expect(await code(db.pool.query(`UPDATE wf.ws_companies SET own_test = true WHERE project_id = 'acme'`))).toBe("WF257");
    expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT wf.ws_owner_create_test_company('x', 'other', 'n')`)))).toBe("42501");
  });
  it("gets numbers of what ran, waits or failed, never a title or a word", async () => {
    await clear();
    await mk.draft("acme", { business: "Secret Cafe" });
    await mk.shop("acme", { claims: false, period: "2026-W51" });
    await mk.dash.run();
    await mk.draft("acme", { business: "Secret Cafe" });
    expect(await api.owner("ws_owner_work", "acme")).toEqual([{ maker: "sales", waiting: 1, arrived: 1, sentBack: 0 }, { maker: "shop_reports", waiting: 0, arrived: 0, sentBack: 1 }]);
  });
});

describe("rollback", () => {
  it("removes everything with data in place, collects finished work when applied again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS);
      const x = calls(d.pool);
      const y = makers(d.pool);
      const b = await x.company("roll");
      await y.draft("roll");
      await y.dash.run();
      await migrateDownThrough(d.pool, "outcome");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '(_rs_|^wc_|ws_result|ws_outcome|ws_ask)'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.ws_departments WHERE slug = 'outcome'`)).rows[0].n).toBe(0);
      expect((await x.member("ws_parcel_targets", b.token, "sales")).targets.length).toBe(12);
      await x.member("ws_my_notices", b.token);
      await migrateUp(d.pool, MIGRATIONS);
      expect(await y.dash.run()).toEqual(["delivered"]);
      expect((await x.member("ws_outcome", b.token, null, null, null, null, null, null)).results).toHaveLength(1);
    } finally {
      await d.drop();
    }
  });
});

describe("the carrier as a program", () => {
  beforeEach(async () => { await stopOff(); await clear(); });
  const crashAt = (step: string) => (after: string) => { if (after === step) throw new Error("crash"); };
  const asCarrier = async () => {
    const pool = new pg.Pool({ ...baseConfig(), database: db.name, max: 2, options: "-c role=wf_carrier" });
    pool.on("error", () => {});
    return pool;
  };

  it("crashed after any step, the next run delivers what is left, once each", async () => {
    const pool = await asCarrier();
    try {
      for (const step of ["claim", "check", "deliver"] as const) {
        await clear();
        await mk.draft("acme");
        await mk.shop("acme", { claims: false });
        await expect(carryOnce(pool, { leaseSeconds: 0.1, crash: crashAt(step) })).rejects.toThrow("crash");
        await sleep(150);
        await carryOnce(pool);
        await carryOnce(pool);
        expect([step, await count("ws_results"), await count("ws_receipts"), (await rows(`SELECT state FROM wf.ws_errands ORDER BY maker`)).map((r) => r.state)]).toEqual([step, 1, 1, ["delivered", "returned"]]);
        expect(await notices(sam)).toHaveLength(1);
      }
    } finally { await pool.end(); }
  });

  it("runs with a login that is a member of wf_carrier only", async () => {
    const problems = await carrierLoginProblems(db.pool);
    expect(problems[0]).toContain("superuser");
    const pool = await asCarrier();
    try {
      await mk.draft("acme");
      expect(await carryOnce(pool)).toEqual({ delivered: 1, returned: 0, other: 0 });
      expect(await makeRegular(pool)).toBe(0);
    } finally { await pool.end(); }
  });

  it("the front desk's own summary is handed over and arrives", async () => {
    const summary = { clientId: "acme", weekStart: "2026-12-14", total: 1, byReason: { complaint: 1 }, examples: [{ reason: "complaint", note: "call me" }], feedback: ["1 complaint went to a person."] };
    expect((await rows(`SELECT wf.frontdesk_hand('acme', '2026-12-14', $1) AS v`, [JSON.stringify(summary)]))[0]!.v).toBe("waiting");
    await mk.dash.run();
    expect(await titles(fred)).toEqual(["Front desk: week of 2026-12-14"]);
  });
});
