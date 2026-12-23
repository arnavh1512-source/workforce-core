import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { signedIn } from "../../src/workspace/pages.ts";
import { asRoleCommit, freshDb, migrateDownThrough, MIGRATIONS, type TestDb } from "./helpers.ts";
import { agents, calls, files } from "./workspace-helpers.ts";

/** The clean-up after the basics check (0047_basics, ADR-0056). */
let db: TestDb;
let api: ReturnType<typeof calls>;
let x: ReturnType<typeof agents>;
type Who = { token: string; id: string; email: string; company: string };
type Notice = { id: number; kind: string; security: boolean; text: string };
let boss: Who, sam: Who, fay: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  x = agents(db.pool, api);
  boss = await api.company("acme");
  sam = await api.person(boss, "sam", ["sales"]);
  fay = await api.person(boss, "fay", ["finance"]);
});
afterAll(async () => db?.drop());

const sql = async (q: string, a: unknown[] = []) => (await db.pool.query(q, a)).rows;
const notices = async (w: Who) => (await api.member("ws_my_notices", w.token)) as Notice[];
const texts = async (w: Who) => (await notices(w)).map((n) => n.text);
const note = (w: Who, kind: string, body: string, security = false) => sql(`SELECT wf._ws_notify($1, $2, $3, $4)`, [w.id, kind, body, security]);
const age = (w: Who, days: number) => sql(`UPDATE wf.ws_notices SET created_at = created_at - make_interval(days => $2) WHERE user_id = $1`, [w.id, days]);
const clear = () => sql(`UPDATE wf.ws_notices SET dismissed_at = clock_timestamp() WHERE dismissed_at IS NULL`);

describe("notices end by themselves", () => {
  it("a stop notice ends when the agents start again, and Changes keeps both", async () => {
    await clear();
    await api.member("ws_stop", boss.token, "trying it");
    expect((await texts(boss)).join()).toContain("stopped your company's agents");
    await api.member("ws_start", boss.token, "");
    expect((await texts(boss)).join()).not.toContain("stopped your company's agents");
    expect((await texts(boss)).join()).toContain("started your company's agents again");
    // A second stop brings back its own notice only, not the first.
    await api.member("ws_stop", boss.token, "again");
    expect((await texts(boss)).filter((t) => t.includes("stopped your company's agents"))).toEqual([expect.stringContaining("again")]);
    await api.member("ws_start", boss.token, "");
    const actions = (await sql(`SELECT action FROM wf.ws_changes WHERE company = 'acme' AND action LIKE 'agents_%' ORDER BY id`)).map((r) => r.action);
    expect(actions).toEqual(["agents_stopped", "agents_started", "agents_stopped", "agents_started"]);
  });

  it("others end after 14 days; a warning about the account stays until dismissed", async () => {
    await clear();
    await note(sam, "help_news", "old news");
    await note(sam, "passkey_added", "a device was added", true);
    await age(sam, 13);
    expect(await texts(sam)).toHaveLength(2);
    await age(sam, 2);
    expect(await texts(sam)).toEqual(["a device was added"]);
  });

  it("a parcel notice ends when the parcel is answered; an expired one does not hide the next", async () => {
    await clear();
    const send = async (title: string) => (await api.member("ws_parcel_send_request", sam.token, "sales", "finance", title, "")) as string;
    const first = await send("one");
    expect((await texts(fay)).join()).toContain("waiting in the Finance Courier");
    await api.member("ws_parcel_accept", fay.token, first, "");
    expect((await texts(fay)).join()).not.toContain("waiting in the Finance Courier");
    await age(fay, 15);
    await send("two");
    expect((await texts(fay)).join()).toContain("waiting in the Finance Courier");
  });

  it("new files are counted for 14 days, and a later one is news again", async () => {
    await clear();
    const add = (name: string) => files(api).add(boss.token, "sales", name);
    await add("a.txt");
    expect(await texts(sam)).toContain("1 new file in Sales.");
    // Test-only: the history is append-only, so its dates are moved with the guard set aside.
    const c = await db.pool.connect();
    await c.query(`SET session_replication_role = replica`);
    await c.query(`UPDATE wf.ws_file_changes SET at = at - interval '15 days' WHERE company = 'acme'`);
    await c.query(`SET session_replication_role = DEFAULT`);
    c.release();
    expect(await texts(sam)).toEqual([]);
    await add("b.txt");
    expect(await texts(sam)).toEqual(["1 new file in Sales."]);
  });
});

describe("a File Sorter that is not running", () => {
  const running = () => api.member("ws_sorter_running", sam.token) as Promise<boolean>;
  const alerts = () => sql(`SELECT company FROM wf.ws_help_alerts WHERE kind = 'agent_stopped' AND closed_at IS NULL`);

  it("is known after 10 quiet minutes, and the owner is told only while files wait for it", async () => {
    expect(await running()).toBe(false); // none ever checked in
    expect(await alerts()).toEqual([]); // nothing waits, nothing to tell
    await asRoleCommit(db.pool, "wf_agent", (c) => c.query(`SELECT wf.wa_checkin()`));
    expect(await running()).toBe(true);
    await files(api).key(sam.token);
    await api.member("ws_stop", boss.token, "for a moment");
    await x.drop(sam.token, "sales", "waiting.txt");
    await sql(`UPDATE wf.ws_sorter_seen SET at = at - interval '11 minutes'`);
    expect(await running()).toBe(false);
    expect(await alerts()).toEqual([]); // stopped on purpose: nobody to tell
    await api.member("ws_start", boss.token, "");
    expect(await running()).toBe(false);
    expect(await running()).toBe(false);
    expect(await alerts()).toEqual([{ company: "acme" }]);
  });
});

describe("on the page", () => {
  it("shows three, warnings first, and folds the rest", async () => {
    const list = [1, 2, 3, 4, 5].map((id) => ({ id, at: "2026-01-01T00:00:00Z", kind: id === 1 ? "password_reset" : "help_news", security: id === 1, text: `made-up ${id}`, department: null }));
    const me = { userId: "u", company: "c", companyName: "C", email: "a@c.example", name: "A", isAdmin: false, csrf: "t", departments: [] };
    const page = String(signedIn(me, "Home", html``, list));
    const at = ["made-up 1", "made-up 5", "made-up 4", "<summary>and 2 more</summary>", "made-up 3", "made-up 2"].map((s) => page.indexOf(s));
    expect(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!)), String(at)).toBe(true);
  });
});

describe("rolling back", () => {
  it("puts the earlier functions back and applies again", async () => {
    await migrateDownThrough(db.pool, "basics");
    await clear();
    await note(sam, "help_news", "old news");
    await age(sam, 30);
    expect(await texts(sam)).toEqual(["old news"]);
    await migrateUp(db.pool, MIGRATIONS);
    expect(await texts(sam)).toEqual([]);
  });
});
