import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateUp } from "../../src/db/migrate.ts";
import { BUSINESS_KINDS } from "../../src/workspace/business-kinds.ts";
import { asRole, freshDb, MIGRATIONS, migrateDownThrough, pgCode, type TestDb } from "./helpers.ts";
import { makers, WORK } from "./outcome-helpers.ts";
import { calls, files } from "./workspace-helpers.ts";

/** What's new and "your work is ready" (ADR-0075), in the database. Made-up data only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
let made: ReturnType<typeof makers>;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  made = makers(db.pool);
});
afterAll(async () => db?.drop());

type Who = { token: string; id: string; company: string; email: string };
type News = { id: number; kind: string; text: string; security: boolean; department: string | null; place: string | null };
const code = (p: Promise<unknown>) => pgCode(p);
const sql = async (q: string, args: unknown[] = []) => (await db.pool.query(q, args)).rows;
const news = (w: Who) => api.member("ws_news", w.token) as Promise<{ new: News[]; read: News[] }>;
const texts = async (w: Who) => (await news(w)).new.map((n) => n.text);
const readTexts = async (w: Who) => (await news(w)).read.map((n) => n.text);
const tell = async (w: Who, kind: string, body: string, security = false) => Number((await sql(`SELECT wf._ws_notify($1, $2, $3, $4) AS id`, [w.id, kind, body, security]))[0].id);

async function setup(id: string) {
  const boss = await api.company(id);
  // A made-up AI key: a request is taken only when the company has one.
  await files(api).key(boss.token);
  await api.confirmed(boss.token, "ai_key");
  await api.member("ws_ai_key_set", boss.token, 1, Buffer.alloc(12), Buffer.alloc(60), "abcd");
  return { boss, sam: await api.person(boss, "sam", ["sales", "hr"]), mia: await api.person(boss, "mia", ["marketing"]) };
}
/** A request that the department agents take and finish, as the runner does. */
async function asked(w: Who, department: string, end: "ready" | "nothing" | "failed", question = "SECRET question about Ravi") {
  const id = (await api.member("ws_ask_role", w.token, department, question)) as string;
  const job = await made.role<{ job: string; fence: number }>("wf_runner", "wr_claim", "r1", 60, false);
  if (end === "failed") await made.role("wf_runner", "wr_fail", job.job, job.fence, "not_connected");
  else await made.role("wf_runner", "wr_finish", job.job, job.fence, end === "ready" ? JSON.stringify({ ...WORK, title: "SECRET title", answer: "SECRET answer", scope: department }) : null);
  await made.dash.run();
  return id;
}

describe("the list", () => {
  it("is each person's own, newest first, and what is read stays for 30 days", async () => {
    const x = await setup("own");
    const y = await setup("own-other");
    const first = await tell(x.sam, "help_news", "first made-up");
    await tell(x.sam, "help_news", "second made-up");
    expect(await texts(x.sam)).toEqual(["second made-up", "first made-up"]);
    for (const other of [x.boss, x.mia, y.sam]) expect(await texts(other)).toEqual([]);
    for (const other of [x.boss, x.mia, y.sam, y.boss]) expect(await code(api.member("ws_news_read", other.token, first))).toBe("WF151");
    expect(await texts(x.sam)).toHaveLength(2);

    await api.member("ws_news_read", x.sam.token, first);
    expect([await texts(x.sam), await readTexts(x.sam)]).toEqual([["second made-up"], ["first made-up"]]);
    expect(await code(api.member("ws_news_read", x.sam.token, first))).toBe("WF158");
    await sql(`UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() - interval '31 days' WHERE id = $1`, [first]);
    expect(await readTexts(x.sam)).toEqual([]);
  });

  it("Mark all as read ends the ordinary ones and leaves warnings about the account", async () => {
    const x = await setup("all");
    const y = await setup("all-other");
    await tell(x.sam, "help_news", "ordinary");
    await tell(x.sam, "codes_made", "warning", true);
    await tell(y.sam, "help_news", "not yours");
    expect(await api.member("ws_news_read_all", x.sam.token)).toBe(1);
    expect((await news(x.sam)).new.map((n) => [n.text, n.security])).toEqual([["warning", true]]);
    expect(await texts(y.sam)).toEqual(["not yours"]);
    expect((await sql(`SELECT count(*)::int AS n FROM wf.ws_changes WHERE company = 'all' AND action = 'notice_dismissed'`))[0].n).toBe(0);
    // One at a time, a warning is ended as before, and that is written in Changes.
    await api.member("ws_news_read", x.sam.token, (await news(x.sam)).new[0]!.id);
    expect((await sql(`SELECT count(*)::int AS n FROM wf.ws_changes WHERE company = 'all' AND action = 'notice_dismissed'`))[0].n).toBe(1);
  });

  it("new files are one waiting notice with the number, and opening the department ends it", async () => {
    const x = await setup("files");
    await files(api).add(x.boss.token, "sales", "a.txt");
    await files(api).add(x.boss.token, "sales", "b.txt");
    expect((await news(x.sam)).new.map((n) => [n.kind, n.text, n.place])).toEqual([["files_new", "2 new files in Sales.", "sales"]]);
    await api.member("ws_files_seen", x.sam.token, "sales");
    expect(await texts(x.sam)).toEqual([]);
    expect(await readTexts(x.sam)).toEqual(["New files in Sales."]);
    // Someone who left the department no longer sees it.
    await api.member("ws_set_departments", x.boss.token, x.sam.id, []);
    expect(await readTexts(x.sam)).toEqual([]);
  });

  it("knows where a parcel is dealt with from the parcel itself, on both sides", async () => {
    const x = await setup("parcels");
    const file = await files(api).add(x.sam.token, "sales", "p.txt");
    const parcel = (await api.member("ws_parcel_send_file", x.sam.token, file, "marketing", "")) as string;
    expect((await news(x.mia)).new.map((n) => [n.kind, n.place])).toEqual([["parcel_new", "marketing"]]);
    await api.member("ws_parcel_return", x.mia.token, parcel, "not for us");
    expect((await news(x.sam)).new.filter((n) => n.kind === "parcel_returned").map((n) => n.place)).toEqual(["sales"]);
  });
});

describe("what each person chooses to hear of", () => {
  it("hides only new files, parcels and finished work; warnings, tasks and requests are always shown", async () => {
    const x = await setup("choose");
    expect(await api.member("ws_news_prefs", x.sam.token)).toEqual({ files: true, parcels: true, work: true });
    await files(api).add(x.boss.token, "sales", "a.txt");
    await tell(x.sam, "parcel_new", "a parcel");
    await asked(x.sam, "hr", "ready");
    await tell(x.sam, "goal_task", "Your admin gave Sales a task");
    await tell(x.sam, "file_wanted", "Sales asked Marketing for a file");
    await tell(x.sam, "passkey_added", "warning", true);
    await api.member("ws_news_prefs_set", x.sam.token, false, false, false);
    expect((await news(x.sam)).new.map((n) => n.kind).sort()).toEqual(["file_wanted", "goal_task", "passkey_added"]);
    await api.member("ws_news_prefs_set", x.sam.token, true, false, false);
    expect((await news(x.sam)).new.map((n) => n.kind).sort()).toEqual(["file_wanted", "files_new", "goal_task", "passkey_added"]);
    // One person's choice is nobody else's.
    expect((await news(x.boss)).new.length).toBe(0);
    expect(await api.member("ws_news_prefs", x.mia.token)).toEqual({ files: true, parcels: true, work: true });
    expect(await code(api.member("ws_news_prefs_set", x.sam.token, null, true, true))).toBe("WF153");
  });
});

describe("your work is ready", () => {
  it("tells the person who asked, once per department, and never the question or the answer", async () => {
    const x = await setup("ready");
    await asked(x.sam, "hr", "ready");
    expect(await texts(x.sam)).toEqual(["Your work from the HR agent is ready. Open Outcome."]);
    await asked(x.sam, "hr", "ready");
    await asked(x.sam, "sales", "ready");
    expect((await texts(x.sam)).sort()).toEqual(["Your work from the HR agent is ready. Open Outcome.", "Your work from the Sales agent is ready. Open Outcome."]);
    expect((await sql(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE user_id = $1 AND kind = 'work_ready'`, [x.sam.id]))[0].n).toBe(2);
    expect(JSON.stringify(await sql(`SELECT body FROM wf.ws_notices WHERE company = 'ready'`))).not.toMatch(/SECRET|Ravi/);
    expect(await texts(x.boss)).not.toContain("Your work from the HR agent is ready. Open Outcome.");
    // Reading it takes the general "a result arrived" behind it along.
    const hr = (await news(x.sam)).new.find((n) => n.department === "hr")!;
    await api.member("ws_news_read", x.sam.token, hr.id);
    expect((await sql(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE user_id = $1 AND department = 'hr' AND dismissed_at IS NULL`, [x.sam.id]))[0].n).toBe(0);
    expect(await readTexts(x.sam)).toEqual(["Your work from the HR agent is ready. Open Outcome."]);
  });

  it("says when it could not be done, or there was nothing new", async () => {
    const x = await setup("failed");
    await asked(x.sam, "hr", "failed");
    expect(await texts(x.sam)).toEqual(["Your work from the HR agent could not be done. Open Outcome."]);
    await asked(x.sam, "hr", "nothing");
    expect(await texts(x.sam)).toEqual(["Your work from the HR agent is done: there was nothing new to make. Open Outcome."]);
  });

  it("is also told for work that a department's own records are made from", async () => {
    const x = await setup("indirect");
    await api.member("ws_ask_role", x.sam.token, "sales", "write to our leads");
    // The job is of the kind whose drafts are carried by themselves.
    await sql(`UPDATE wf.ws_jobs SET kind = 'sales' WHERE company = 'indirect'`);
    await sql(`UPDATE wf.ws_jobs SET state = 'working', fence = 1, attempts = 1, lease_until = clock_timestamp() + interval '1 minute', started_at = clock_timestamp() WHERE company = 'indirect'`);
    await made.draft("indirect");
    await made.dash.run();
    expect(await texts(x.sam)).toContain("Your work from the Sales agent is ready. Open Outcome.");
  });

  it("is not told to somebody who was removed, or has left the department", async () => {
    const x = await setup("gone");
    await api.member("ws_ask_role", x.sam.token, "hr", "q");
    const job = await made.role<{ job: string; fence: number }>("wf_runner", "wr_claim", "r1", 60, false);
    await api.member("ws_set_departments", x.boss.token, x.sam.id, []);
    await made.role("wf_runner", "wr_fail", job.job, job.fence, "not_connected");
    expect((await sql(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE user_id = $1 AND kind = 'work_ready'`, [x.sam.id]))[0].n).toBe(0);
  });
});

describe("the kind of business", () => {
  it("is chosen by a company admin, is written in Changes, and can be undone", async () => {
    const x = await setup("kind");
    const y = await setup("kind-other");
    const business = (w: Who) => api.member("ws_business", w.token);
    expect(await business(x.boss)).toEqual({ kind: null, hidden: false, filled: [] });
    expect(await code(api.member("ws_business_set", x.sam.token, "pharma_supply"))).toBe("WF152");
    expect(await code(api.member("ws_business_set", x.boss.token, "casino"))).toBe("WF153");
    expect(await code(api.member("ws_business_set", x.boss.token, null))).toBe("WF153");
    const first = Number(await api.member("ws_business_set", x.boss.token, "pharma_supply"));
    expect(await code(api.member("ws_business_set", x.boss.token, "pharma_supply"))).toBe("WF158");
    await files(api).add(x.boss.token, "finance", "bank.txt");
    expect(await business(x.boss)).toEqual({ kind: "pharma_supply", hidden: false, filled: ["finance"] });
    // Staff learn which questions to show, and nothing about files.
    expect(await business(x.sam)).toEqual({ kind: "pharma_supply", hidden: false, filled: [] });
    expect(await business(y.boss)).toMatchObject({ kind: null });
    await api.member("ws_business_hide", x.boss.token);
    const second = Number(await api.member("ws_business_set", x.boss.token, "distribution"));
    expect(await business(x.boss)).toMatchObject({ kind: "distribution", hidden: false });
    expect(await code(api.member("ws_undo", x.boss.token, first))).toBe("WF157"); // changed since
    expect(await code(api.member("ws_undo", y.boss.token, second))).not.toBe("no-error");
    await api.member("ws_undo", x.boss.token, second);
    expect(await business(x.boss)).toMatchObject({ kind: "pharma_supply" });
    const log = (await api.member("ws_list_changes", x.boss.token, null)) as Array<Record<string, any>>;
    expect(log[0]).toMatchObject({ action: "business_kind", undoes: second, before: { kind: "distribution" }, after: { kind: "pharma_supply" } });
    expect(await code(api.member("ws_undo", x.boss.token, second))).toBe("WF157");
  });

  it("keeps an older kind a company chose, which can be put back by Undo and chosen no longer", async () => {
    const x = await setup("oldkind");
    for (const old of ["online_shop", "counter_shop", "clinic", "restaurant", "workshop", "wholesaler", "services", "coaching", "real_estate"]) {
      expect(await code(api.member("ws_business_set", x.boss.token, old))).toBe("WF153");
    }
    // Stored before the kinds changed.
    await sql(`INSERT INTO wf.ws_business_kinds (company, kind, set_by) VALUES ('oldkind', 'clinic', $1)`, [x.boss.id]);
    expect(await api.member("ws_business", x.sam.token)).toMatchObject({ kind: "clinic" });
    const change = Number(await api.member("ws_business_set", x.boss.token, "manufacturing"));
    await api.member("ws_undo", x.boss.token, change);
    expect(await api.member("ws_business", x.boss.token)).toMatchObject({ kind: "clinic" });
    for (const kind of Object.keys(BUSINESS_KINDS)) {
      await api.member("ws_business_set", x.boss.token, kind);
    }
  });
});

describe("rights and rolling back", () => {
  it("is the site's alone, and no table is open to it", async () => {
    for (const role of ["wf_human", "wf_worker", "wf_runner", "wf_carrier", "wf_agent", "wf_verifier"]) {
      expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT wf.ws_news('x')`)))).toBe("42501");
    }
    for (const table of ["ws_news_prefs", "ws_business_kinds", "ws_notices"]) {
      expect(await asRole(db.pool, "wf_member", (c) => code(c.query(`SELECT * FROM wf.${table}`)))).toBe("42501");
    }
  });

  it("rolls back with notices of finished work in place, and applies again", async () => {
    const x = await setup("roll");
    await asked(x.sam, "hr", "ready");
    await api.member("ws_business_set", x.boss.token, "manufacturing");
    await migrateDownThrough(db.pool, "whats_new");
    expect((await sql(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE kind = 'work_ready'`))[0].n).toBe(0);
    await migrateUp(db.pool, MIGRATIONS);
    expect((await news(x.sam)).new.map((n) => n.kind)).toEqual(["result_new"]);
  });
});
