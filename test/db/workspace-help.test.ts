import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/db/migrate.ts";
import { FakePager } from "../../src/help/pager.ts";
import { helpBox, helpFeed, summaryOf, sweepHelp, tried } from "../../src/help/owner.ts";
import { asRole, asRoleCommit, freshDb, migrateDownThrough, MIGRATIONS, pgCode, type TestDb } from "./helpers.ts";
import { bringBackMaker, maker } from "./maker-helpers.ts";
import { agents, calls, files } from "./workspace-helpers.ts";

/** The Help Agent in the database (0045, ADR-0053). Made-up data only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, b: Who, c: Who, sam: Who, sue: Who, bob: Who;

beforeAll(async () => {
  db = await freshDb();
  await bringBackMaker(db.pool);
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
const owner = (fn: string, ...args: unknown[]) => api.owner(fn, "owner", ...args);
const box = () => helpBox(db.pool);
type Send = { severity?: string; area?: string; symptom?: string; topic?: string | null; asks?: string[]; context?: object };
const send = async (who: Who, text: string, o: Send = {}) =>
  (await api.member("ws_help_send", who.token, o.severity ?? "annoying", text, o.area ?? "other", o.symptom ?? "other", o.topic ?? null, o.asks ?? [], JSON.stringify(o.context ?? {}))) as { thread: string; appended: boolean; held: boolean };
const view = async (who: Who, id: string) => (await api.member("ws_help_thread", who.token, id)) as any;
const ownerIds = async () => (await box()).threads.map((t) => t.id);
const changes = async (who: Who) => ((await api.member("ws_list_changes", who.token, null)) as Array<{ action: string; after: any }>).filter((x) => x.action.startsWith("help_"));
const file = (who: Who, thread: string) => api.member("ws_help_file_add", who.token, thread, randomUUID(), "png", 1, randomBytes(12), randomBytes(36));
const reset = async () => {
  await db.pool.query(`TRUNCATE wf.ws_help_events, wf.ws_help_errors, wf.ws_help_alert_subjects, wf.ws_help_alerts, wf.ws_help_outages, wf.ws_help_files, wf.ws_help_messages, wf.ws_help_threads, wf.ws_help_problems, wf.ws_notices RESTART IDENTITY CASCADE`);
  await db.pool.query(`UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL WHERE state IN ('queued', 'running')`);
};

describe("who sees a conversation", () => {
  it("the person and their company's admins; no colleague and no other company", async () => {
    const { thread } = await send(sam, "made-up trouble with a sheet", { severity: "blocked" });
    expect((await view(sam, thread)).messages[0].text).toBe("made-up trouble with a sheet");
    expect((await view(a, thread)).by).toContain("samsecretname@acme.test");
    for (const other of [sue, bob, b, c]) {
      expect(await code(view(other, thread))).toBe("WF151");
      expect(((await api.member("ws_help_list", other.token)) as unknown[]).length).toBe(0);
      for (const [fn, args] of [["ws_help_reply", ["x"]], ["ws_help_forward", []], ["ws_help_state", [false]]] as const) expect(await code(api.member(fn, other.token, thread, ...args)), fn).toBe("WF151");
      expect(await code(file(other, thread))).toBe("WF151");
    }
    // An admin reads; only the person who wrote it writes, closes or attaches.
    for (const [fn, args] of [["ws_help_reply", ["x"]], ["ws_help_state", [false]]] as const) expect(await code(api.member(fn, a.token, thread, ...args)), fn).toBe("WF231");
    expect(await code(file(a, thread))).toBe("WF231");
    await reset();
  });

  it("the owner gets what was sent and nothing about who", async () => {
    const { thread } = await send(sam, "made-up trouble", { severity: "blocked", context: { page: "/d/sales", at: "2026-12-23 10:00 UTC", version: "0.0.0", ref: "0a1b2c3d" } });
    const everything = JSON.stringify([await box(), await owner("ws_owner_help_thread", thread), helpFeed(await box())]);
    expect(everything).toContain("made-up trouble");
    expect(everything).not.toMatch(/samsecretname/i);
    for (const id of [sam.id, a.id, sam.token]) expect(everything).not.toContain(id);
    // wf_human has no way to the tables or to the member functions.
    for (const t of ["ws_help_threads", "ws_help_messages", "ws_help_files"]) expect(await asRole(db.pool, "wf_human", (x) => code(x.query(`SELECT * FROM wf.${t}`)))).toBe("42501");
    expect(await asRole(db.pool, "wf_human", (x) => code(x.query(`SELECT wf.ws_help_thread($1, $2)`, [sam.token, thread])))).toBe("42501");
    expect(await asRole(db.pool, "wf_member", (x) => code(x.query(`SELECT wf.ws_owner_help_box()`)))).toBe("42501");
    expect(await asRole(db.pool, "wf_member", (x) => code(x.query(`SELECT * FROM wf.ws_owner_help_file('owner', $1)`, [thread])))).toBe("42501");
    // The audit log holds ids, never the words.
    expect(JSON.stringify(await rows(`SELECT detail FROM wf.audit_log WHERE action LIKE 'workspace_help%'`))).not.toContain("made-up trouble");
    await reset();
  });

  it("what the Guide answered stays in the company until the person says it did not help", async () => {
    const r = await send(sam, "made-up how-to words", { severity: "question", topic: "password" });
    expect(r.held).toBe(true);
    expect(await ownerIds()).toEqual([]);
    expect((await box()).events).toEqual([]);
    expect(JSON.stringify(helpFeed(await box()))).not.toContain("made-up how-to");
    for (const [fn, args] of [["ws_owner_help_thread", []], ["ws_owner_help_reply", ["hello"]], ["ws_owner_help_state", [false]], ["ws_owner_help_known", ["t", "s"]]] as const) {
      expect(await code(owner(fn, r.thread, ...args)), fn).toBe("WF151");
    }
    expect(await code(asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT * FROM wf.ws_owner_help_file('owner', $1)`, [r.thread])))).toBe("WF151");
    await api.member("ws_help_reply", sam.token, r.thread, "a second held line");
    await api.member("ws_help_state", sam.token, r.thread, false);
    expect(await ownerIds()).toEqual([]);
    await api.member("ws_help_forward", sam.token, r.thread);
    expect(await ownerIds()).toEqual([r.thread]);
    expect((await box()).events.map((e) => e.type)).toEqual(["helpMessage"]);
    expect(tried((await box()).threads[0]!)).toEqual(["Answered from the Guide: How do I change or reset my password?", 'They pressed "This did not help, tell AK".']);
    expect(await code(api.member("ws_help_forward", sam.token, r.thread))).toBe("WF231");
    await reset();
  });

  it("urgent is never held, and a disabled company is not shown", async () => {
    const r = await send(sam, "urgent made-up", { severity: "blocked", topic: "password" });
    expect(r.held).toBe(false);
    await owner("ws_owner_disable_company", "acme");
    expect(await ownerIds()).toEqual([]);
    expect(await code(owner("ws_owner_help_thread", r.thread))).toBe("WF151");
    await owner("ws_owner_enable_company", "acme");
    a.token = await api.signIn("acme", a.email);
    sam.token = await api.signIn("acme", sam.email);
    sue.token = await api.signIn("acme", sue.email);
    await reset();
  });
});

describe("what goes in", () => {
  it("refuses unmasked text, extra facts and more than two questions", async () => {
    for (const text of ["mail ravi@example.com", "number 987654321", "a‮b", "", "x".repeat(2501)]) expect(await code(send(sam, text)), text.slice(0, 10)).toBe("WF153");
    const bad: object[] = [
      { name: "Ravi" }, { page: "/files/0b9c1d2e-1111-2222-3333-444455556666" }, { page: "/d/sales?q=ravi" }, { at: "yesterday, Ravi" }, { ref: "not-hex!" }, { version: "Ravi" }, { page: 5 },
    ];
    for (const context of bad) expect(await code(send(sam, "made-up", { context })), JSON.stringify(context)).toBe("WF153");
    expect(await code(send(sam, "made-up", { asks: ["what_doing", "what_seen", "what_doing"] }))).toBe("23514");
    expect(await code(send(sam, "made-up", { asks: ["what_is_your_password"] }))).toBe("23514");
    expect(await code(send(sam, "made-up", { area: "finance secrets" }))).toBe("23514");
    expect(await code(send(sam, "made-up", { severity: "fatal" }))).toBe("WF153");
    expect(await rows(`SELECT 1 FROM wf.ws_help_threads`)).toEqual([]);
  });

  it("limits each person and each company, and an urgent one still gets through", async () => {
    for (let i = 0; i < 10; i++) await send(sam, `made-up ${i}`);
    expect(await code(send(sam, "one more"))).toBe("WF230");
    expect(await code(send(sam, "one more", { severity: "question" }))).toBe("WF230");
    const first = await send(sam, "urgent one", { severity: "blocked" });
    expect(first.appended).toBe(false);
    const second = await send(sam, "urgent two", { severity: "blocked" });
    expect(second).toMatchObject({ thread: first.thread, appended: true });
    expect((await view(sam, first.thread)).messages.map((m: any) => m.text)).toEqual(["urgent one", "urgent two"]);
    expect((await send(sue, "another person is not affected")).appended).toBe(false);
    // Replies count too.
    const own = (await rows(`SELECT id FROM wf.ws_help_threads WHERE user_id = $1 AND severity = 'annoying' LIMIT 1`, [sam.id]))[0].id;
    expect(await code((async () => { for (let i = 0; i < 40; i++) await api.member("ws_help_reply", sam.token, own, `more ${i}`); })())).toBe("WF230");
    await api.member("ws_help_reply", sam.token, first.thread, "urgent replies still go");
    // The company's limit: 50 conversations a day.
    await db.pool.query(`INSERT INTO wf.ws_help_threads (company, user_id, severity, area, symptom) SELECT 'beta', $1, 'annoying', 'other', 'other' FROM generate_series(1, 50)`, [bob.id]);
    expect(await code(send(b, "beta is full"))).toBe("WF230");
    expect((await send(b, "beta urgent", { severity: "blocked" })).appended).toBe(false);
    await reset();
  });
});

describe("replies, read marks, close and undo", () => {
  it("goes both ways and keeps the owner's words", async () => {
    const { thread } = await send(sam, "made-up trouble");
    const at = await owner("ws_owner_help_thread", thread);
    expect((await view(sam, thread)).messages[0].read).toBe(true);
    expect(at.waiting).toBe(true);
    const words = "My words <b>kept</b>: call 9876543210 if you like";
    const reply = Number(await owner("ws_owner_help_reply", thread, words));
    expect((await box()).threads[0]!.waiting).toBe(false);
    expect((await api.member("ws_help_status", sam.token)).unread).toBe(1);
    expect((await api.member("ws_help_status", sue.token)).unread).toBe(0);
    const notices = async (w: Who) => ((await api.member("ws_my_notices", w.token)) as Array<{ kind: string }>).filter((n) => n.kind === "help_news").length;
    expect([await notices(sam), await notices(sue), await notices(a)]).toEqual([1, 0, 0]);
    await view(a, thread); // an admin looking does not mark it read for the person
    expect((await box()).threads[0]!.messages[1]!.read).toBe(false);
    expect((await view(sam, thread)).messages[1].text).toBe(words);
    expect((await box()).threads[0]!.messages[1]!.read).toBe(true);
    expect(await code(owner("ws_owner_help_take_back", reply))).toBe("WF231");
    const second = Number(await owner("ws_owner_help_reply", thread, "not meant for them"));
    await owner("ws_owner_help_take_back", second);
    expect((await view(sam, thread)).messages[2].text).toBeNull();
    for (const bad of ["", "  ", "a‮b", "x".repeat(4001)]) expect(await code(owner("ws_owner_help_reply", thread, bad))).toBe("WF153");
    await reset();
  });

  it("closes and reopens from either side; a reply reopens", async () => {
    const { thread } = await send(sam, "made-up trouble");
    await owner("ws_owner_help_state", thread, false);
    expect((await view(sam, thread))).toMatchObject({ state: "closed", closedBy: "owner" });
    expect(await code(owner("ws_owner_help_state", thread, false))).toBe("WF233");
    await api.member("ws_help_state", sam.token, thread, true);
    await api.member("ws_help_state", sam.token, thread, false);
    await api.member("ws_help_reply", sam.token, thread, "still there");
    expect((await view(sam, thread)).state).toBe("open");
    await reset();
  });
});

describe("the same problem from several companies", () => {
  it("is counted by company, marked known with one text for all, and unmarked again", async () => {
    const t = { area: "files", symptom: "upload", severity: "blocked" };
    const first = (await send(sam, "acme upload fails", t)).thread;
    await send(sue, "acme upload fails too", t);
    const second = (await send(bob, "beta upload fails", t)).thread;
    const unsorted = (await send(bob, "something odd", { severity: "blocked" })).thread;
    const by = async () => new Map((await box()).threads.map((x) => [x.id, x]));
    expect((await by()).get(first)!.companies).toBe(2);
    expect((await by()).get(unsorted)!.companies).toBe(1);
    await owner("ws_owner_help_known", first, "Private title about acme", "Uploads fail at the moment. We are on it.");
    for (const [who, id] of [[sam, first], [bob, second]] as const) {
      const seen = await view(who, id);
      expect(seen.known).toEqual({ status: "Uploads fail at the moment. We are on it.", resolved: false });
      expect(JSON.stringify(seen)).not.toContain("Private title");
    }
    expect((await view(bob, unsorted)).known).toBeNull();
    // A new one, even held by the Guide, is told at once and counted.
    const late = await send(c, "cora upload fails", { ...t, severity: "question", topic: "add", asks: ["what_seen"] });
    expect(late.held).toBe(false);
    expect((await view(c, late.thread))).toMatchObject({ topic: null, asks: [], known: { resolved: false } });
    expect((await by()).get(late.thread)!.companies).toBe(3);
    expect((await box()).problems.map((p) => p.companies)).toEqual([3]);
    await owner("ws_owner_help_known", first, "Private title about acme", "Fixed now.");
    expect((await view(bob, second)).known.status).toBe("Fixed now.");
    expect(await code(owner("ws_owner_help_known", first, "Private title about acme", "Fixed now."))).toBe("WF233");
    const problem = (await box()).problems[0]!.id;
    await owner("ws_owner_help_unknown", problem);
    expect((await view(bob, second)).known).toBeNull();
    expect((await send(sam, "again", t)).held).toBe(false);
    expect((await box()).problems).toEqual([]);
    await reset();
  });

  it("puts urgent and waiting first, then by company", async () => {
    const x = (await send(bob, "beta annoying")).thread;
    const y = (await send(c, "cora urgent", { severity: "blocked" })).thread;
    const z = (await send(sam, "acme annoying")).thread;
    const done = (await send(sam, "acme urgent answered", { severity: "blocked" })).thread;
    await owner("ws_owner_help_reply", done, "seen");
    expect(await ownerIds()).toEqual([y, z, x, done]);
    const f = helpFeed(await box());
    expect(f.counts).toMatchObject({ urgent: 1, waiting: 3, alerts: 0 });
    expect(f.notifications.map((n) => n.thread)).toEqual([y]);
    expect(summaryOf((await box()).threads[0]!)).toBe("I can't work · unsorted · cora urgent");
    const pager = new FakePager();
    await sweepHelp(db.pool, "owner", pager);
    await sweepHelp(db.pool, "owner", pager);
    expect(pager.sent.map((p) => p.thread).sort()).toEqual([y, done].sort());
    await reset();
  });

  it("shows one outage note to every company, and takes it down", async () => {
    await owner("ws_owner_help_outage", "Uploads are down.");
    for (const w of [sam, bob, c]) expect((await api.member("ws_help_status", w.token)).outage).toBe("Uploads are down.");
    await owner("ws_owner_help_outage", "Still down.");
    expect((await box()).outage!.text).toBe("Still down.");
    await owner("ws_owner_help_outage", "");
    expect((await api.member("ws_help_status", sam.token)).outage).toBeNull();
    expect(await code(owner("ws_owner_help_outage", ""))).toBe("WF233");
    await reset();
  });
});

describe("attachments", () => {
  const openFile = (thread: string) => asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT * FROM wf.ws_owner_help_file('owner', $1)`, [thread]));
  it("is one per conversation, listed in Changes, and only for the owner", async () => {
    const { thread } = await send(sam, "with a picture");
    await file(sam, thread);
    expect(await code(file(sam, thread))).toBe("WF232");
    expect((await view(sam, thread)).file).toEqual({ kind: "png", size: 20, deleted: false });
    expect(JSON.stringify(await view(sam, thread))).not.toMatch(/content|nonce/);
    expect((await openFile(thread)).rowCount).toBe(1);
    expect((await changes(a)).map((x) => [x.action, x.after.help])).toEqual([["help_file_opened", thread.slice(0, 8)], ["help_file_sent", thread.slice(0, 8)]]);
    expect(await changes(b)).toEqual([]);
    const bare = (await send(sam, "no picture")).thread;
    await db.pool.query(`UPDATE wf.ws_help_threads SET created_at = created_at - interval '11 minutes' WHERE id = $1`, [bare]);
    expect(await code(file(sam, bare))).toBe("WF232");
    await reset();
  });

  it("is deleted 30 days after closing, not before", async () => {
    await db.pool.query(`ALTER TABLE wf.ws_changes DISABLE TRIGGER USER; DELETE FROM wf.ws_changes WHERE action LIKE 'help_%'; ALTER TABLE wf.ws_changes ENABLE TRIGGER USER`);
    const { thread } = await send(sam, "with a picture");
    await file(sam, thread);
    const stored = async () => (await rows(`SELECT content IS NULL AS gone, nonce IS NULL AS nonce_gone, deleted_at IS NOT NULL AS marked FROM wf.ws_help_files`))[0];
    const age = (days: number) => db.pool.query(`UPDATE wf.ws_help_threads SET closed_at = clock_timestamp() - make_interval(days => $2) WHERE id = $1`, [thread, days]);
    expect(await sweepHelp(db.pool, "owner")).toBe(0);
    await api.member("ws_help_state", sam.token, thread, false);
    await age(29);
    expect(await sweepHelp(db.pool, "owner")).toBe(0);
    expect((await openFile(thread)).rowCount).toBe(1);
    await age(31);
    expect(await code(openFile(thread))).toBe("WF234"); // even before the sweep has run
    expect(await sweepHelp(db.pool, "owner")).toBe(1);
    expect(await stored()).toEqual({ gone: true, nonce_gone: true, marked: true });
    expect((await view(sam, thread)).file.deleted).toBe(true);
    expect((await changes(a)).map((x) => x.action)).toContain("help_file_deleted");
    expect(await code(openFile(thread))).toBe("WF234");
    await reset();
  });
});

describe("alerts from the system", () => {
  const alerts = async () => (await box()).alerts.map((x) => [x.kind, x.company, x.count, x.closed]);

  it("groups site errors and failed or stuck agent jobs, never one per event", async () => {
    await api.member("ws_help_site_error", sam.token, "00000001");
    await api.member("ws_help_site_error", sam.token, "00000002");
    expect(await alerts()).toEqual([]);
    await api.member("ws_help_site_error", sue.token, "00000003");
    await api.member("ws_help_site_error", sam.token, "00000004");
    expect(await alerts()).toEqual([["site_errors", "acme", 4, false]]);
    expect(await code(api.member("ws_help_site_error", sam.token, "Ravi's salary"))).toBe("WF153");

    const x = agents(db.pool, api);
    await x.drop(sam.token, "sales", "made-up-secret-name.txt");
    await sweepHelp(db.pool, "owner");
    expect((await alerts()).map((r) => r[0])).toEqual(["site_errors"]);
    await db.pool.query(`UPDATE wf.ws_agent_jobs SET created_at = clock_timestamp() - interval '11 minutes'`);
    await sweepHelp(db.pool, "owner");
    await sweepHelp(db.pool, "owner");
    expect((await alerts()).find((r) => r[0] === "agent_stopped")).toEqual(["agent_stopped", "acme", 1, false]);
    expect(JSON.stringify(await box())).not.toContain("made-up-secret-name");
    // Closed, it is not raised again for the same job.
    const id = (await box()).alerts.find((r) => r.kind === "agent_stopped")!.id;
    await owner("ws_owner_help_alert_state", id, false);
    await sweepHelp(db.pool, "owner");
    expect((await alerts()).find((r) => r[0] === "agent_stopped")).toEqual(["agent_stopped", "acme", 1, true]);
    await owner("ws_owner_help_alert_state", id, true);
    expect((await alerts()).find((r) => r[0] === "agent_stopped")![3]).toBe(false);
    await reset();
  });

  it("notices a spending cap, a failed backup and the stop button", async () => {
    await db.pool.query(`INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES ('x', 'month_cap_stopped', 'acme', '{}'), ('x', 'month_cap_stopped', 'acme', '{}')`);
    await sweepHelp(db.pool, "owner");
    await owner("ws_owner_help_event", "backup_failed", null, "night-1");
    await owner("ws_owner_help_event", "stop_pressed", "beta", "stop-1");
    await owner("ws_owner_help_event", "stop_pressed", "beta", "stop-1");
    expect((await alerts()).sort()).toEqual([["backup_failed", null, 1, false], ["spend_cap", "acme", 2, false], ["stop_pressed", "beta", 1, false]]);
    expect(await code(owner("ws_owner_help_event", "payment_small", "beta", "x"))).toBe("WF153");
    expect(await code(owner("ws_owner_help_event", "backup_failed", null, "a file called salaries.xlsx"))).toBe("WF153");
    expect(await asRole(db.pool, "wf_member", (x) => code(x.query(`SELECT wf.ws_owner_help_event('x', 'backup_failed', NULL, 'a')`)))).toBe("42501");
    expect(helpFeed(await box()).counts).toMatchObject({ waiting: 3, alerts: 3 });
    await reset();
  });

  it("tells the owner when a payment for a quote is too small, refunded or not from the sync", async () => {
    const m = maker(db.pool, api);
    await m.prices();
    const q = (await m.accepted(a)).quote;
    const small = await m.pay(q.reference, q.due - 1);
    expect(await alerts()).toEqual([["payment_small", "acme", 1, false]]);
    // Typed in by a console login, not recorded by the sync: today it only looks unpaid.
    const typed = `pay_typed_${randomBytes(4).toString("hex")}`;
    await m.asConsoleLogin((x) => x.query(`SELECT wf.ws_owner_payment_record('owner', $1, $2, 'INR', 'captured', 0, $3, '2026-01-01T00:00:00Z')`, [typed, q.due, q.reference]));
    expect((await alerts()).map((r) => r[0]).sort()).toEqual(["payment_not_synced", "payment_small"]);
    await m.pay(q.reference, q.due - 1, { id: small, refunded: 100 });
    expect((await alerts()).map((r) => r[0]).sort()).toEqual(["payment_not_synced", "payment_refunded", "payment_small"]);
    expect((await box()).alerts.find((x) => x.kind === "payment_not_synced")!.subjects).toEqual([typed]);
    await reset();
  });

  it("is quiet for a good payment, and for payments that carry no quote's reference", async () => {
    const m = maker(db.pool, api);
    const q = (await m.accepted(b, undefined, undefined, ["sales"])).quote;
    await m.pay(q.reference, q.due);
    await m.pay(q.reference, 100); // a second, small one after it is paid
    await m.pay("somebody-else", 5);
    await m.pay(null, 5, { status: "refunded" });
    expect(await alerts()).toEqual([]);
  });
});

describe("the stop button (ADR-0051)", () => {
  const alerts = async () => (await db.pool.query(`SELECT kind, company FROM wf.ws_help_alerts WHERE kind IN ('stop_pressed', 'agent_stopped') ORDER BY id`)).rows.map((r) => [r.kind, r.company] as [string, string | null]);
  it("the owner hears when a company's admin stops their agents, and a stop is never mistaken for a crash", async () => {
    await reset();
    const x = agents(db.pool, api);
    await api.member("ws_stop", a.token, "a made-up private reason");
    await x.drop(sam.token, "sales", "made-up-waiting.txt");
    await db.pool.query(`UPDATE wf.ws_agent_jobs SET created_at = clock_timestamp() - interval '11 minutes' WHERE state = 'queued'`);
    await sweepHelp(db.pool, "owner");
    await sweepHelp(db.pool, "owner");
    expect(await alerts()).toEqual([["stop_pressed", "acme"]]);
    expect(JSON.stringify(await box())).not.toContain("made-up private reason");
    await api.member("ws_start", a.token, "");
    await sweepHelp(db.pool, "owner");
    expect((await alerts()).map((r) => r[0]), "just started again").toEqual(["stop_pressed"]);
    await db.pool.query(`SELECT wf.stop_set(NULL, 'made-up', 'owner')`);
    await sweepHelp(db.pool, "owner");
    expect((await alerts()).map((r) => r[0]), "the owner's own stop is no news").toEqual(["stop_pressed"]);
    await db.pool.query(`SELECT wf.stop_lift(NULL, 'owner', '', 'owner')`);
    await reset();
  });
});

describe("rollback of 0045", () => {
  it("removes everything with data in place and applies again, raising alerts for payments already there", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS);
      await bringBackMaker(d.pool);
      const x = calls(d.pool);
      const boss = await x.company("roll");
      await x.member("ws_help_send", boss.token, "blocked", "made up", "other", "other", null, [], "{}");
      await files(x).key(boss.token);
      const m = maker(d.pool, x);
      await m.prices();
      const q = (await m.accepted(boss)).quote;
      await m.pay(q.reference, 100);
      await migrateDownThrough(d.pool, "help_agent");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '(ws_help|owner_help|_wh_|workspace_help)'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_class WHERE relnamespace = 'wf'::regnamespace AND relname ~ '^ws_help'`)).rows[0].n).toBe(0);
      await m.pay(q.reference, 100);
      await migrateUp(d.pool, MIGRATIONS);
      expect((await helpBox(d.pool as pg.Pool)).alerts.map((r) => [r.kind, r.count])).toEqual([["payment_small", 2]]);
    } finally {
      await d.drop();
    }
  });
});
