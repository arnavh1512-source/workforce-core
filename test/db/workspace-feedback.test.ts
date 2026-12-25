import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/db/migrate.ts";
import { checkFeedback, dashboard, decide, makeReview, setPlan, undoDecision, undoPlan } from "../../src/feedback/owner.ts";
import { FakePaymentReader, syncPayments } from "../../src/feedback/payments.ts";
import { asRole, asRoleCommit, freshDb, migrateDownThrough, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { BAD, FIRST, T0 } from "./payments-records.ts";
import { calls, files } from "./workspace-helpers.ts";

/** Feedback, the final review, decisions, plans and payments (0042, ADR-0049). Made-up data only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, b: Who, c: Who, sam: Who, sue: Who, bob: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  a = await api.company("acme");
  b = await api.company("beta");
  c = await api.company("cora");
  sam = await api.person(a, "samsecretname", ["sales"]);
  sue = await api.person(a, "sue", ["hr"]);
  bob = await api.person(b, "bob", ["finance"]);
});
afterAll(async () => db?.drop());

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const owner = () => db.pool;
const send = async (who: Who, text: string, rating = 2, topic = "files") => Number(await api.member("ws_feedback_send", who.token, rating, topic, text));
const mine = async (who: Who) => (await api.member("ws_feedback_mine", who.token)) as Array<any>;
const notices = async (who: Who) => ((await api.member("ws_my_notices", who.token)) as Array<{ kind: string; text: string }>).filter((n) => n.kind === "feedback_question");
const top = async () => (await dashboard(owner())).review!.improvements;
/** The same statement in two transactions that overlap for certain: the second starts while the first is still open. */
async function atOnce(sql: string): Promise<[second: string, first: string]> {
  const first = await db.pool.connect();
  try {
    await first.query("BEGIN");
    await first.query("SET LOCAL ROLE wf_human");
    await first.query(sql);
    const second = pgCode(asRoleCommit(db.pool, "wf_human", (x) => x.query(sql)));
    await sleep(300);
    const done = await pgCode(first.query("COMMIT"));
    return [await second, done];
  } finally {
    first.release();
  }
}
/** A clean slate between stories: the append-only triggers are switched off for it. */
const reset = async () => {
  await db.pool.query(`TRUNCATE wf.ws_decisions, wf.ws_improvement_items, wf.ws_improvements, wf.ws_reviews, wf.ws_feedback, wf.ws_notices RESTART IDENTITY CASCADE`);
};

describe("sending, seeing and withdrawing", () => {
  it("a person sees their own; an admin sees the company's, without names; no one else sees anything", async () => {
    const id = await send(sam, "uploading a sheet fails with an error");
    await send(bob, "beta made-up wish: please add search");
    expect((await mine(sam)).map((f) => [f.id, f.text, f.withdrawn, f.inReview])).toEqual([[id, "uploading a sheet fails with an error", false, false]]);
    expect(await mine(sue)).toEqual([]);
    const list = (await api.member("ws_feedback_company", a.token)) as Array<any>;
    expect(list.map((f) => f.id)).toEqual([id]);
    expect(JSON.stringify(list)).not.toMatch(/samsecretname|beta made-up/);
    expect(await code(api.member("ws_feedback_company", sam.token))).toBe("WF152");
    for (const other of [sue, bob, a, b]) {
      expect(await code(api.member("ws_feedback_withdraw", other.token, id))).toBe("WF151");
      expect(await code(api.member("ws_feedback_answer", other.token, id, "x"))).toBe("WF151");
    }
    expect((await mine(sam))[0].withdrawn).toBe(false);
    await reset();
  });

  it("the database refuses text that was not masked, bad values and too much in a day", async () => {
    for (const text of ["write to ravi@example.com", "number 987654321", "a‮b", "x".repeat(2501)]) expect(await code(send(sam, text)), text.slice(0, 20)).toBe("WF153");
    for (const [rating, topic] of [[0, "files"], [6, "files"], [3, "sales"], [3, "hr"]] as const) expect(await code(send(sam, "text here", rating, topic))).toBe("WF153");
    for (let i = 0; i < 20; i++) await send(sue, `made-up complaint number ${i}`);
    expect(await code(send(sue, "one more"))).toBe("WF200");
    await reset();
  });
});

describe("the check and the one follow-up question", () => {
  it("asks the author once through a notice, takes one answer and checks again", async () => {
    const id = await send(sam, "bad");
    expect(await checkFeedback(owner(), "owner")).toBe(1);
    expect((await mine(sam))[0].question).toContain("Could you tell us");
    expect((await notices(sam)).map((n) => n.text)).toEqual([expect.stringContaining("one question is waiting")]);
    for (const other of [sue, a, bob]) expect(await notices(other)).toEqual([]);
    expect(await checkFeedback(owner(), "owner")).toBe(0);
    await api.member("ws_feedback_answer", sam.token, id, "uploading a sheet fails with an error");
    expect(await code(api.member("ws_feedback_answer", sam.token, id, "again"))).toBe("WF201");
    expect(await checkFeedback(owner(), "owner")).toBe(1);
    expect((await dashboard(owner())).feedback[0]!.check).toMatchObject({ result: "clear", kind: "not_working" });
    expect(await notices(sam)).toHaveLength(1);
    await reset();
  });

  it("a stopped company's text goes to no model; the rules still check it (ADR-0051)", async () => {
    await send(sam, "the thing with the widgets happened again today");
    let calls = 0;
    const model = { model: "m", provider: { name: "fake", live: false, generate: async () => (calls++, { content: [{ type: "text" as const, text: "missing" }], stopReason: "end" as const }) } };
    await asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.stop_set('acme', 'why', 'owner')`));
    expect(await checkFeedback(owner(), "owner", model as never)).toBe(1);
    expect(calls).toBe(0);
    await asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.stop_lift('acme', 'owner', '', 'owner')`));
    await reset();
  });

  it("a check that is out of date changes nothing", async () => {
    const id = await send(sam, "bad");
    const record = (answered: boolean) => asRole(db.pool, "wf_human", async (x) =>
      (await x.query(`SELECT wf.ws_owner_feedback_check('owner', $1, $2, 'clear', 'r', 'other', 'files', NULL, NULL) AS v`, [id, answered])).rows[0].v);
    expect(await record(true)).toBe(false);
    await api.member("ws_feedback_withdraw", sam.token, id);
    expect(await record(false)).toBe(false);
    await reset();
  });

  it("a duplicate may only point at the same company's clear feedback, and is checked again when that is withdrawn", async () => {
    const first = await send(sam, "uploading a sheet fails with an error");
    const same = await send(sue, "uploading a sheet fails with an error");
    const other = await send(bob, "uploading a sheet fails with an error");
    await checkFeedback(owner(), "owner");
    const results = async () => (await rows(`SELECT id::int, result, duplicate_of::int FROM wf.ws_feedback ORDER BY id`)).map((r) => [r.id, r.result, r.duplicate_of]);
    expect(await results()).toEqual([[first, "clear", null], [same, "duplicate", first], [other, "clear", null]]);
    const late = await send(sue, "something else entirely about the search box");
    expect(await asRole(db.pool, "wf_human", async (x) =>
      (await x.query(`SELECT wf.ws_owner_feedback_check('owner', $1, false, 'duplicate', 'r', 'other', 'files', $2, NULL) AS v`, [late, other])).rows[0].v)).toBe(false);
    await api.member("ws_feedback_withdraw", sam.token, first);
    await checkFeedback(owner(), "owner");
    expect((await results())[1]).toEqual([same, "clear", null]);
    await reset();
  });
});

describe("the final review", () => {
  it("counts companies, items and repeats, orders by companies then how bad, and the counts can be recomputed", async () => {
    // Three companies cannot upload; one company has two very bad courier complaints and one wish for the File Sorter.
    await send(a, "uploading a sheet fails with an error", 2);
    await send(sam, "uploading a sheet fails with an error", 2);
    await send(b, "my upload shows an error and stops", 3);
    await send(c, "upload is broken for me", 1);
    await send(b, "the parcel page crashes on open", 1, "courier");
    await send(bob, "courier list does not work at all today", 1, "courier");
    await send(a, "the sorter picks the wrong folder", 2, "file_sorter");
    await send(a, "great help thanks a lot", 5, "guide");
    await send(sue, "bad", 1);
    await makeReview(owner(), "owner");
    const list = await top();
    expect(list.map((m) => [m.topic, m.kind, m.counts.companies, m.counts.items, m.counts.repeats, m.counts.worstRating])).toEqual([
      ["files", "not_working", 3, 3, 1, 1],
      ["courier", "not_working", 1, 2, 0, 1],
      ["file_sorter", "wrong_result", 1, 1, 0, 2],
    ]);
    expect(list[0]!.counts.averageRating).toBe(2);
    const d = await dashboard(owner());
    for (const m of list) {
      const own = d.feedback.filter((f) => m.feedbackIds.includes(f.id));
      expect([m.counts.items, m.counts.companies]).toEqual([own.length, new Set(own.map((f) => f.company)).size]);
      expect(m.counts.averageRating).toBeCloseTo(own.reduce((n, f) => n + f.rating, 0) / own.length, 2);
      expect(m.quotes.length).toBeLessThanOrEqual(3);
      for (const q of m.quotes) expect(own.find((f) => f.company === q.company && f.text === q.text), q.text).toBeTruthy();
      expect(m.proposal!.measure).toContain("fewer companies");
    }
    expect(list[0]!.quotes.map((q) => q.company).sort()).toEqual(["acme", "beta", "cora"]);
    expect([list[0]!.proposal!.needsAppChange, list[2]!.proposal!.agent]).toEqual([true, "file_sorter"]);
  });

  it("shows nothing of a withdrawn item afterwards, at any stage, and says how many went", async () => {
    const beta = (await mine(b)).find((f) => f.topic === "files")!;
    expect(beta.inReview).toBe(true);
    await api.member("ws_feedback_withdraw", b.token, beta.id);
    expect(await code(api.member("ws_feedback_withdraw", b.token, beta.id))).toBe("WF201");
    const files_ = (await top())[0]!;
    expect([files_.counts.companies, files_.counts.items, files_.counts.withdrawnSince]).toEqual([2, 2, 1]);
    expect(JSON.stringify(await dashboard(owner()))).not.toContain("shows an error and stops");
    expect((await mine(b)).find((f) => f.id === beta.id)).toMatchObject({ withdrawn: true, text: "my upload shows an error and stops" });
    const admin = (await api.member("ws_feedback_company", b.token)) as Array<any>;
    expect(admin.find((f) => f.id === beta.id)).toMatchObject({ withdrawn: true, text: null });
    // And after a decision, too.
    const courier = (await top()).find((m) => m.topic === "courier")!;
    await decide(owner(), "owner", courier.id, "approve", "fix it");
    for (const id of courier.feedbackIds) {
      const who = (await mine(b)).some((f) => f.id === id) ? b : bob;
      await api.member("ws_feedback_withdraw", who.token, id);
    }
    expect((await top()).map((m) => m.topic)).toEqual(["files", "file_sorter"]);
  });

  it("is made once for the same feedback, also when two are asked at once; weekly means weekly", async () => {
    expect(await code(makeReview(owner(), "owner"))).toBe("WF202");
    await send(c, "please add a search to the parcel list", 3, "courier");
    await checkFeedback(owner(), "owner");
    expect(await atOnce(`SELECT wf.ws_owner_review_make('one', 'request') AS v`)).toEqual(["WF202", "no-error"]);
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_reviews`))[0].n).toBe(2);
    await send(c, "please add dark colours to the home page", 3, "home");
    expect(await code(makeReview(owner(), "w", "weekly"))).toBe("WF202");
    await db.pool.query(`UPDATE wf.ws_reviews SET made_at = made_at - interval '8 days'`);
    expect((await dashboard(owner())).reviewDue).toBe(true);
    await makeReview(owner(), "w", "weekly");
    expect((await dashboard(owner())).review!.trigger).toBe("weekly");
    await reset();
  });
});

describe("the owner's decisions", () => {
  it("are recorded with a reason and can be undone, and change no agent", async () => {
    await send(a, "the sorter picks the wrong folder", 2, "file_sorter");
    await makeReview(owner(), "owner");
    const [m] = await top();
    for (const [d, why] of [["yes", "r"], ["approve", ""], ["approve", "  "], ["approve", "x".repeat(501)]] as const) expect(await code(decide(owner(), "owner", m!.id, d, why))).toBe("WF153");
    const before = await rows(`SELECT relname, n FROM (SELECT 'definitions' AS relname, count(*) AS n FROM wf.audit_log WHERE action LIKE '%agent%') x`);
    const later = await decide(owner(), "owner", m!.id, "not_now", "next month");
    const yes = await decide(owner(), "owner", m!.id, "approve", "worth it");
    expect(await code(decide(owner(), "owner", m!.id, "approve", "again"))).toBe("WF158");
    expect((await dashboard(owner())).lessons.map((l) => [l.agent, l.status])).toEqual([["file_sorter", "queued"]]);
    expect(await code(undoDecision(owner(), "owner", later))).toBe("WF203");
    await undoDecision(owner(), "owner", yes);
    expect((await top())[0]!.decision).toMatchObject({ decision: "not_now", reason: "next month" });
    expect((await dashboard(owner())).lessons.map((l) => l.status)).toEqual(["cancelled"]);
    expect(await code(undoDecision(owner(), "owner", yes))).toBe("WF203");
    await undoDecision(owner(), "owner", later);
    expect((await top())[0]!.decision).toBeNull();
    expect((await dashboard(owner())).decisions.map((d) => d.decision)).toEqual([null, null, "approve", "not_now"]);
    expect(await rows(`SELECT relname, n FROM (SELECT 'definitions' AS relname, count(*) AS n FROM wf.audit_log WHERE action LIKE '%agent%') x`)).toEqual(before);
    for (const sql of [`UPDATE wf.ws_decisions SET reason = 'other'`, `DELETE FROM wf.ws_decisions`]) expect(await code(db.pool.query(sql))).toBe("WF159");
    expect(JSON.stringify(await rows(`SELECT detail FROM wf.audit_log`))).not.toMatch(/worth it|next month|wrong folder/);
  });

  it("an approved improvement stays out of the next review, and undoing brings it back", async () => {
    const [m] = await top();
    const yes = await decide(owner(), "owner", m!.id, "approve", "worth it");
    await send(b, "please add a search to the parcel list", 3, "courier");
    await makeReview(owner(), "owner");
    expect((await top()).map((x) => x.topic)).toEqual(["courier"]);
    expect(await code(decide(owner(), "owner", m!.id, "not_now", "late"))).toBe("WF203");
    await undoDecision(owner(), "owner", yes);
    await makeReview(owner(), "owner");
    expect((await top()).map((x) => x.topic).sort()).toEqual(["courier", "file_sorter"]);
    await reset();
  });
});

describe("what the owner can reach", () => {
  it("no owner function returns a company's people, departments, files, parcels or changes", async () => {
    const sales = await files(api).add(sam.token, "sales", "zebrafile.txt");
    await api.member("ws_parcel_send_file", sam.token, sales, "hr", "zebranote");
    await api.member("ws_rename_user", a.token, sue.id, "Zebraname");
    await send(sam, "uploading a sheet fails with an error");
    await makeReview(owner(), "owner");
    const fns = await rows(`SELECT p.proname, pg_get_functiondef(p.oid) AS def FROM pg_proc p
      WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^ws_owner_' AND has_function_privilege('wf_human', p.oid, 'EXECUTE') ORDER BY 1`);
    // The functions of this step never touch those tables, nor the helpers that do.
    const added = fns.filter((f) => /feedback|review|proposal|decide|decision|plan|payment|dashboard/.test(f.proname));
    expect(added.map((f) => f.proname)).toHaveLength(10);
    for (const f of added) {
      // One exception, spelled out: the check looks whether the author can still be told a question is waiting.
      const body = f.def.replace(/--[^\n]*/g, "").replace("EXISTS (SELECT 1 FROM wf.ws_users u WHERE u.id = f.user_id AND u.status = 'active')", "");
      expect(body, f.proname).not.toMatch(/wf\.(ws_users|ws_memberships|ws_departments|ws_sessions|ws_invites|ws_files|ws_blobs|ws_file_|ws_parcel|ws_changes\b|_ws_departments_of|_ws_label|_ws_state)/i);
    }
    // And what they return holds none of it.
    const text = JSON.stringify([await dashboard(owner()), await asRole(db.pool, "wf_human", async (x) => (await x.query(`SELECT wf.ws_owner_feedback_items() AS v`)).rows[0].v)]);
    for (const secret of ["zebra", "Zebraname", "samsecretname", "sue@", sam.id, sue.id, a.id, sales, "Sales", "Finance"]) expect(text, secret).not.toContain(secret);
    // Other roles cannot read the tables or call the functions.
    for (const t of ["ws_feedback", "ws_reviews", "ws_decisions", "ws_payments", "ws_plans"]) {
      for (const role of ["wf_member", "wf_human", "wf_worker", "wf_orchestrator", "wf_verifier"]) expect(await asRole(db.pool, role, (x) => code(x.query(`SELECT * FROM wf.${t}`))), `${role} ${t}`).toBe("42501");
    }
    expect(await asRole(db.pool, "wf_member", (x) => code(x.query(`SELECT wf.ws_owner_dashboard()`)))).toBe("42501");
    await reset();
  });

  it("a disabled company's feedback is not shown until it is enabled", async () => {
    await send(c, "uploading a sheet fails with an error");
    await api.owner("ws_owner_disable_company", "owner", "cora");
    expect((await dashboard(owner())).feedback).toEqual([]);
    expect(await code(makeReview(owner(), "owner"))).toBe("WF202");
    expect((await dashboard(owner())).companies.find((x) => x.id === "cora")!.disabled).toBe(true);
    await api.owner("ws_owner_enable_company", "owner", "cora");
    c.token = await api.signIn("cora", c.email);
    expect((await dashboard(owner())).feedback).toHaveLength(1);
    await reset();
  });

  it("removing a company removes its feedback", async () => {
    await db.pool.query(`INSERT INTO wf.ws_companies (project_id, name, created_by) VALUES ('gone', 'Gone', 'test')`);
    const user = (await rows(`INSERT INTO wf.ws_users (company, email, display_name, status) VALUES ('gone', 'g@g.test', 'G', 'disabled') RETURNING id`))[0].id;
    await db.pool.query(`INSERT INTO wf.ws_feedback (company, user_id, rating, topic, body, result, kind, checked_topic) VALUES ('gone', $1, 1, 'files', 'made up', 'clear', 'other', 'files')`, [user]);
    await makeReview(owner(), "owner");
    await db.pool.query(`DELETE FROM wf.ws_users WHERE company = 'gone'`);
    await db.pool.query(`DELETE FROM wf.ws_companies WHERE project_id = 'gone'`);
    expect(await rows(`SELECT 1 FROM wf.ws_feedback UNION ALL SELECT 1 FROM wf.ws_improvement_items`)).toEqual([]);
    expect(await top()).toEqual([]);
    await reset();
  });
});

describe("plans and payments", () => {
  const record = (over: Record<string, unknown>) => syncPayments(owner(), new FakePaymentReader([{ ...(FIRST[0] as object), ...over }]), "owner");
  it("matches by the owner's reference, counts only money that arrived, and lists the rest", async () => {
    await setPlan(owner(), "owner", "acme", 500_000, 100_000, 3, "ref-acme");
    await setPlan(owner(), "owner", "beta", 500_000, 0, 0, "ref-beta");
    expect(await code(setPlan(owner(), "owner", "cora", 1, 1, 1, "ref-acme"))).toBe("WF154");
    for (const args of [[-1, 0, 0, "ref-cora"], [1.5, 0, 0, "ref-cora"], [1, 0, 101, "ref-cora"], [1, 0, 0, "no spaces please"]] as const) {
      expect(await code(setPlan(owner(), "owner", "cora", args[0], args[1], args[2], args[3])), String(args)).not.toBe("no-error");
    }
    expect(await code(setPlan(owner(), "owner", "nobody", 1, 1, 1, "ref-x"))).toBe("WF151");
    const first = await syncPayments(owner(), new FakePaymentReader([...FIRST, ...BAD.filter(Boolean)]), "owner");
    expect([first.new, first.updated, first.unchanged, first.conflicts, first.rejected.length]).toEqual([8, 0, 0, [], 7]);
    const d = await dashboard(owner());
    expect(d.plans.find((p) => p.company === "acme")!.monthlyPaise).toBe(800_000);
    expect(d.received).toEqual([
      { company: "acme", receivedPaise: 1_000_000, refundedPaise: 250_000, netPaise: 750_000, failed: 1, lastPaid: expect.any(String) },
      { company: "beta", receivedPaise: 40_000, refundedPaise: 0, netPaise: 40_000, failed: 0, lastPaid: expect.any(String) },
    ]);
    expect(d.unmatched.map((u) => u.id).sort()).toEqual(["pay_t_nobody", "pay_t_noref"]);
    expect(JSON.stringify(d)).not.toMatch(/example\.test|9999999999/);
  });

  it("runs again without counting twice; a status never goes back; another amount is a conflict", async () => {
    const before = (await dashboard(owner())).received;
    const again = await syncPayments(owner(), new FakePaymentReader(FIRST), "owner");
    expect([again.new, again.updated, again.unchanged]).toEqual([0, 0, 8]);
    await Promise.all([syncPayments(owner(), new FakePaymentReader(FIRST), "one"), syncPayments(owner(), new FakePaymentReader(FIRST), "two")]);
    expect(await record({ status: "failed" })).toMatchObject({ unchanged: 1 });
    expect(await record({ amount: 600_000 })).toMatchObject({ conflicts: ["pay_t_captured"] });
    expect(await record({ notes: { reference: "ref-beta" } })).toMatchObject({ conflicts: ["pay_t_captured"] });
    expect((await dashboard(owner())).received).toEqual(before);
    expect(await record({ amount_refunded: 100_000 })).toMatchObject({ updated: 1 });
    expect(await record({ amount_refunded: 0 })).toMatchObject({ unchanged: 1 });
    expect(await record({ status: "refunded", amount_refunded: 500_000 })).toMatchObject({ updated: 1 });
    expect((await dashboard(owner())).received[0]).toMatchObject({ receivedPaise: 1_000_000, refundedPaise: 750_000, netPaise: 250_000 });
    // A late authorisation: failed, then captured.
    const late = { ...(FIRST[3] as object), status: "captured" };
    expect(await syncPayments(owner(), new FakePaymentReader([late]), "owner")).toMatchObject({ updated: 1 });
  });

  it("two first reports of one payment at once make one row", async () => {
    const sql = `SELECT wf.ws_owner_payment_record('x', 'pay_t_race', 100, 'INR', 'captured', 0, NULL, '2026-01-01T00:00:00Z') AS v`;
    expect(await atOnce(sql)).toEqual(["no-error", "no-error"]);
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_payments WHERE provider_id = 'pay_t_race'`))[0].n).toBe(1);
  });

  it("a plan change is logged and can be undone once, while the plan is as the change left it", async () => {
    const change = await setPlan(owner(), "owner", "cora", 100, 0, 0, "ref-unknown");
    expect((await dashboard(owner())).received.map((r) => r.company)).toContain("cora");
    expect(await code(setPlan(owner(), "owner", "cora", 100, 0, 0, "ref-unknown"))).toBe("WF158");
    const second = await setPlan(owner(), "owner", "cora", 200, 0, 0, "ref-unknown");
    expect(await code(undoPlan(owner(), "owner", change))).toBe("WF157");
    await undoPlan(owner(), "owner", second);
    expect(await code(undoPlan(owner(), "owner", second))).toBe("WF157");
    await undoPlan(owner(), "owner", change);
    const d = await dashboard(owner());
    expect(d.plans.map((p) => p.company)).toEqual(["acme", "beta"]);
    expect(d.unmatched.map((u) => u.id)).toContain("pay_t_nobody");
  });
});

describe("rollback of 0042", () => {
  it("removes everything with data in place and applies again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS);
      const x = calls(d.pool);
      const boss = await x.company("roll");
      await x.member("ws_feedback_send", boss.token, 2, "files", "made up text");
      await makeReview(d.pool as pg.Pool, "owner");
      await migrateDownThrough(d.pool, "feedback_and_payments");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ 'ws_(feedback|owner_review|owner_dashboard|plan|decision)'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'wf'::regnamespace AND relname ~ '^ws_(feedback|reviews|improvement|decisions|plan|payments)'`)).rows[0].n).toBe(0);
      await migrateUp(d.pool, MIGRATIONS);
      await x.member("ws_feedback_send", boss.token, 2, "files", "made up text");
    } finally {
      await d.drop();
    }
  });
});
