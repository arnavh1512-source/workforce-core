import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { asRoleCommit, freshDb, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { calls, files, newHash } from "./workspace-helpers.ts";

/** Department dashboards and the Courier (0039, ADR-0047). */
let db: TestDb;
let api: ReturnType<typeof calls>;
let f: ReturnType<typeof files>;
type Who = { token: string; id: string; email: string; company: string };
let boss: Who, sam: Who, sue: Who, fay: Who, fred: Who, hana: Who, beta: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  f = files(api);
  boss = await api.company("acme");
  beta = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
  sue = await api.person(boss, "sue", ["sales"]);
  fay = await api.person(boss, "fay", ["finance"]);
  fred = await api.person(boss, "fred", ["finance"]);
  hana = await api.person(boss, "hana", ["hr"]);
});
afterAll(async () => db?.drop());

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const sendFile = (w: Who, file: string, to = "finance", note = "") => api.member("ws_parcel_send_file", w.token, file, to, note) as Promise<string>;
const sendRequest = (w: Who, title: string, to = "finance", from = "sales", note = "") => api.member("ws_parcel_send_request", w.token, from, to, title, note) as Promise<string>;
const parcel = (w: Who, id: string) => api.member("ws_parcel", w.token, id) as Promise<Record<string, any>>;
const courier = (w: Who, dept: string, box: "inbox" | "sent" = "inbox", before: string | null = null) => api.member("ws_courier", w.token, dept, box, before) as Promise<{ more: boolean; parcels: Array<Record<string, any>> }>;
const accept = (w: Who, id: string, answer: string | null = null) => api.member("ws_parcel_accept", w.token, id, answer) as Promise<{ file: string | null }>;
const giveBack = (w: Who, id: string, reason = "Wrong month") => api.member("ws_parcel_return", w.token, id, reason);
const withdraw = (w: Who, id: string) => api.member("ws_parcel_withdraw", w.token, id);
const undo = (w: Who, change: number) => api.member("ws_parcel_undo", w.token, change);
const last = async (w: Who, id: string) => Number((await parcel(w, id)).history[0].id);
const content = (w: Who, id: string) => asRoleCommit(db.pool, "wf_member", async (c) => (await c.query(`SELECT * FROM wf.ws_parcel_content($1, $2)`, [w.token, id])).rows);
const bytesOf = async (w: Who, file: string) => asRoleCommit(db.pool, "wf_member", async (c) => (await c.query(`SELECT * FROM wf.ws_file_content($1, $2)`, [w.token, file])).rows[0]!);
const names = async (w: Who, dept: string) => ((await api.member("ws_file_list", w.token, dept, null, null)).files as Array<{ name: string }>).map((x) => x.name);
const notices = async (w: Who) => (await api.member("ws_my_notices", w.token)) as Array<{ id: number; kind: string; text: string }>;
const clearNotices = () => rows(`UPDATE wf.ws_notices SET dismissed_at = now() WHERE dismissed_at IS NULL`);
const everything = async () =>
  JSON.stringify(await rows(`SELECT (SELECT json_agg(x ORDER BY x.id) FROM wf.ws_parcels x) AS p, (SELECT count(*) FROM wf.ws_parcel_changes) AS c, (SELECT json_agg(f ORDER BY f.id) FROM wf.ws_files f) AS f`));
let n = 0;
const file = (w: Who = sam, dept = "sales") => f.add(w.token, dept, `doc${++n}.txt`, 20);

describe("sending", () => {
  it("shares a snapshot: what was sent stays what was sent after a rename, a move and a removal", async () => {
    const id = await file(sam);
    const name = (await api.member("ws_file_info", sam.token, id)).name;
    const before = await bytesOf(sam, id);
    const p = await sendFile(sam, id, "finance", "Please check.");
    await api.member("ws_file_rename", sam.token, id, "other.txt");
    await api.member("ws_file_move", boss.token, id, "hr");
    await api.member("ws_file_remove", boss.token, id);
    expect((await parcel(fay, p)).file).toEqual({ name, kind: "txt", size: 20 });
    const [c] = await content(fay, p);
    expect([c.name, c.blob_id, c.content.equals(before.content)]).toEqual([name, before.blob_id, true]);
  });

  it("needs the from-department, an active file, and another department of my company", async () => {
    const id = await file();
    const all = await everything();
    expect(await code(sendFile(hana, id))).toBe("WF151");
    expect(await code(sendFile(beta, id))).toBe("WF151");
    expect(await code(sendFile(sam, id, "sales"))).toBe("WF153");
    expect(await code(sendFile(sam, id, "nope"))).toBe("WF151");
    expect(await code(sendRequest(sam, "x", "finance", "hr"))).toBe("WF151");
    expect(await code(sendRequest(sam, "x", "sales", "sales"))).toBe("WF153");
    expect(await everything()).toBe(all);
    await api.member("ws_file_remove", sam.token, id);
    expect(await code(sendFile(sam, id))).toBe("WF158");
  });

  it("checks titles and notes", async () => {
    for (const title of ["", "   ", "a".repeat(201), "two\nlines", "evil\u202Etxt", null]) expect(await code(sendRequest(sam, title as string)), JSON.stringify(title)).toBe("WF153");
    for (const note of ["a".repeat(2001), "bell\u0007", "rtl\u202E"]) {
      expect(await code(sendRequest(sam, "t", "finance", "sales", note))).toBe("WF153");
      expect(await code(sendFile(sam, await file(), "finance", note))).toBe("WF153");
    }
    const p = await sendRequest(sam, "<b>/'\"", "finance", "sales", "  line one\r\nline two\t" + "a".repeat(1900));
    expect((await parcel(fay, p)).note.startsWith("line one\nline two\t")).toBe(true);
  });

  it("uses no extra space", async () => {
    const id = await file();
    const used = async () => (await rows(`SELECT count(*)::int AS n, sum(size)::int AS s FROM wf.ws_blobs`))[0];
    const before = await used();
    const p = await sendFile(sam, id);
    await accept(fay, p);
    expect(await used()).toEqual(before);
  });

  it("allows at most 500 waiting parcels per receiving department, also when an undo would add one", async () => {
    const boss2 = await api.company("full");
    const a = await api.person(boss2, "a", ["sales"]);
    const b = await api.person(boss2, "b", ["finance"]);
    const first = await sendRequest(a, "one");
    await giveBack(b, first);
    await db.pool.query(
      `INSERT INTO wf.ws_parcels (company, from_department, to_department, kind, title, note, sender) SELECT 'full', 'sales', 'finance', 'request', 'r' || i, '', $1 FROM generate_series(1, 500) i`, [a.id]);
    expect(await code(sendRequest(a, "over"))).toBe("WF172");
    expect(await code(undo(b, await last(b, first)))).toBe("WF172");
    expect(await sendRequest(a, "elsewhere", "hr")).toBeTruthy();
    const page = await courier(b, "finance");
    expect([page.more, page.parcels.length]).toEqual([true, 50]);
    const next = await courier(b, "finance", "inbox", page.parcels.at(-1)!.id);
    expect([next.parcels.length, next.parcels.some((x) => page.parcels.some((y) => y.id === x.id))]).toEqual([50, false]);
  });
});

describe("what each side can see", () => {
  it("field by field", async () => {
    const id = await file();
    const name = (await api.member("ws_file_info", sam.token, id)).name;
    const p = await sendFile(sam, id, "finance", "For you");
    const common = { id: p, kind: "file", title: name, note: "For you", from: { slug: "sales", name: "Sales" }, to: { slug: "finance", name: "Finance" }, sender: "sam", status: "new", decidedBy: null, decidedAt: null, reason: null, answer: null, file: { name, kind: "txt", size: 20 }, copy: null };
    const as = async (w: Who) => {
      const { sentAt, history, ...rest } = await parcel(w, p);
      expect(sentAt).toBeTruthy();
      expect(history.map((h: any) => [h.action, h.by, Object.keys(h).sort().join()])).toEqual([["sent", "sam", "action,at,by,id,note,undoes,undoneBy"]]);
      return rest;
    };
    expect(await as(fay)).toEqual({ ...common, receiver: true, isSender: false });
    expect(await as(sue)).toEqual({ ...common, receiver: false, isSender: true });
    expect(await as(boss)).toEqual({ ...common, receiver: true, isSender: true });
    const row = (await courier(fay, "finance")).parcels.find((x) => x.id === p)!;
    expect(Object.keys(row).sort()).toEqual(["answer", "decidedAt", "decidedBy", "from", "id", "kind", "note", "reason", "sender", "sentAt", "status", "title", "to"]);
    expect((await courier(sue, "sales", "sent")).parcels[0]).toMatchObject({ id: p, to: "Finance", status: "new" });
    expect((await courier(sue, "sales")).parcels.map((x) => x.id)).not.toContain(p);
    expect((await courier(fay, "finance", "sent")).parcels.map((x) => x.id)).not.toContain(p);
  });

  it("gives the receiver the sent content only, never the original file, its history or its neighbours", async () => {
    const id = await file();
    const p = await sendFile(sam, id);
    for (const [fn, ...args] of [["ws_file_info", id], ["ws_file_content", id], ["ws_file_history", id, null], ["ws_file_list", "sales", null, null], ["ws_file_bin", "sales", null]] as const) {
      expect(await code(api.member(fn, fay.token, ...args)), fn).toBe("WF151");
    }
    expect(JSON.stringify(await parcel(fay, p))).not.toContain(id);
    expect(await code(api.member("ws_courier", fay.token, "sales", "inbox", null))).toBe("WF151");
    expect(await code(api.member("ws_dashboard", fay.token, "sales"))).toBe("WF151");
    expect(await code(content(sam, p))).toBe("WF160"); // the sender does not open it through the parcel
  });

  it("is nothing to a third department, another company, a removed member or a dead session", async () => {
    const p = await sendRequest(sam, "secret ask");
    const gone = await api.person(boss, "gone", ["finance"]);
    expect((await parcel(gone, p)).title).toBe("secret ask");
    await api.member("ws_set_departments", boss.token, gone.id, ["it"]);
    const change = await last(sam, p);
    const all = await everything();
    for (const w of [hana, beta, gone]) {
      for (const [what, run] of Object.entries({
        get: () => parcel(w, p), content: () => content(w, p), accept: () => accept(w, p), giveBack: () => giveBack(w, p), withdraw: () => withdraw(w, p), undo: () => undo(w, change),
      })) expect(await code(run()), `${what} by ${w.email}`).toBe("WF151");
    }
    expect((await courier(hana, "hr")).parcels).toEqual([]);
    expect(await code(courier(beta, "hr", "sideways" as "inbox"))).toBe("WF153");
    const dead = await api.signIn("acme", fay.email);
    await db.pool.query(`UPDATE wf.ws_sessions SET created_at = now() - interval '9 hours' WHERE token_hash = $1`, [dead]);
    for (const [fn, args] of [["ws_parcel", [p]], ["ws_parcel_accept", [p, null]], ["ws_courier", ["finance", "inbox", null]], ["ws_parcel_counts", []], ["ws_dashboard", ["finance"]]] as const) {
      expect(await code(api.member(fn, dead, ...args)), fn).toBe("WF150");
    }
    expect(await everything()).toBe(all);
  });

  it("does not let the sender act as receiver, or the receiver as sender", async () => {
    const p = await sendRequest(sam, "ask");
    expect(await code(accept(sam, p))).toBe("WF160");
    expect(await code(giveBack(sue, p))).toBe("WF160");
    expect(await code(withdraw(fay, p))).toBe("WF160");
    await accept(fay, p);
    expect(await code(undo(sam, await last(sam, p)))).toBe("WF160");
    expect((await parcel(sam, p)).status).toBe("accepted");
  });

  it("an admin from outside is recorded, and every opening of content", async () => {
    const boss3 = await api.company("audit");
    const a = await api.person(boss3, "a", ["sales"]);
    const b = await api.person(boss3, "b", ["finance"]);
    const p = await sendFile(a, await file(a));
    const seen = async (action: string) => rows(`SELECT after FROM wf.ws_changes WHERE company = 'audit' AND who = $1 AND action = $2 ORDER BY id`, [boss3.id, action]);
    await parcel(boss3, p);
    expect((await seen("viewed_department")).map((r) => r.after.department).sort()).toEqual(["finance", "sales"]);
    await content(boss3, p);
    await content(boss3, p);
    await content(b, p);
    expect((await seen("viewed_parcel")).map((r) => r.after)).toEqual([{ department: "finance", parcel: p }, { department: "finance", parcel: p }]);
    await api.member("ws_courier", boss3.token, "hr", "inbox", null);
    await api.member("ws_dashboard", boss3.token, "it");
    await sendRequest(boss3, "from the top", "finance", "legal");
    expect((await seen("viewed_department")).map((r) => r.after.department).sort()).toEqual(["finance", "hr", "it", "legal", "sales"]);
    await accept(boss3, p);
  });

  it("an admin acting on a department they never opened is recorded", async () => {
    const b4 = await api.company("quiet");
    const a = await api.person(b4, "a", ["sales"]);
    const b = await api.person(b4, "b", ["finance"]);
    const d = async () => (await rows(`SELECT after->>'department' AS d FROM wf.ws_changes WHERE company = 'quiet' AND who = $1 AND action = 'viewed_department' ORDER BY d`, [b4.id])).map((r) => r.d);
    await accept(b4, await sendRequest(a, "one"));
    expect(await d()).toEqual(["finance"]);
    await withdraw(b4, await sendRequest(a, "two", "hr"));
    expect(await d()).toEqual(["finance", "sales"]);
    await giveBack(b4, await sendRequest(a, "three", "it"));
    expect(await d()).toEqual(["finance", "it", "sales"]);
    const p = await sendRequest(a, "four", "legal");
    await accept(await api.person(b4, "l", ["legal"]), p);
    await undo(b4, await last(a, p));
    expect(await d()).toContain("legal");
    expect(b).toBeTruthy();
  });
});

describe("accept, return, withdraw", () => {
  it("accepting a file makes a new file that shares the content; the original stays", async () => {
    const id = await file();
    const name = (await api.member("ws_file_info", sam.token, id)).name;
    const p = await sendFile(sam, id);
    const { file: copy } = await accept(fay, p);
    expect(copy).not.toBe(id);
    expect(await names(fay, "finance")).toContain(name);
    expect(await names(sam, "sales")).toContain(name);
    expect((await bytesOf(fay, copy!)).blob_id).toBe((await bytesOf(sam, id)).blob_id);
    expect(await parcel(fay, p)).toMatchObject({ status: "accepted", decidedBy: "fay", copy });
    expect(await parcel(sam, p)).toMatchObject({ status: "accepted", decidedBy: "fay", copy: null });
    expect((await content(fred, p)).length).toBe(1);
    expect(await code(api.member("ws_file_info", sam.token, copy))).toBe("WF151");
  });

  it("accepting a request takes an optional answer; a file takes none", async () => {
    const p = await sendRequest(sam, "Budget?");
    expect(await code(accept(fay, p, "a".repeat(2001)))).toBe("WF153");
    expect((await accept(fay, p, " Monday ")).file).toBeNull();
    expect(await parcel(sam, p)).toMatchObject({ status: "accepted", answer: "Monday", file: null });
    const q = await sendFile(sam, await file());
    expect(await code(accept(fay, q, "words"))).toBe("WF153");
    expect(await code(content(fay, p))).toBe("WF151");
  });

  it("returning needs a reason of 1 to 500 characters, and ends the content", async () => {
    const p = await sendFile(sam, await file());
    for (const reason of ["", "   ", "a".repeat(501), null]) expect(await code(api.member("ws_parcel_return", fay.token, p, reason))).toBe("WF153");
    await giveBack(fay, p, "Wrong month");
    expect(await parcel(sam, p)).toMatchObject({ status: "returned", decidedBy: "fay", reason: "Wrong month" });
    expect(await code(content(fay, p))).toBe("WF151");
    expect(await code(accept(fay, p))).toBe("WF170");
    expect(await code(withdraw(sam, p))).toBe("WF170");
  });

  it("withdrawing is for a waiting parcel only, and takes it away from the receiver", async () => {
    const p = await sendFile(sam, await file(), "finance", "soon gone");
    await withdraw(sue, p);
    expect((await parcel(sam, p)).status).toBe("withdrawn");
    expect(await code(parcel(fay, p))).toBe("WF151");
    expect(await code(content(fay, p))).toBe("WF151");
    expect((await courier(fay, "finance")).parcels.map((x) => x.id)).not.toContain(p);
    expect(await code(accept(fay, p))).toBe("WF171");
    expect(await code(giveBack(fay, p))).toBe("WF171");
    expect(await code(withdraw(sam, p))).toBe("WF170");
    const q = await sendRequest(sam, "x");
    await accept(fay, q);
    expect(await code(withdraw(sam, q))).toBe("WF170");
  });

  it("new parcels come first in the inbox", async () => {
    const b = await api.company("order");
    const old = await sendRequest(b, "old but new");
    const done = await sendRequest(b, "newer, accepted");
    await accept(b, done);
    expect((await courier(b, "finance")).parcels.map((x) => x.id)).toEqual([old, done]);
  });
});

describe("races", () => {
  /** Holds the first call open in its own transaction while the second is made. */
  async function race(first: [string, unknown[]], second: () => Promise<unknown>) {
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE wf_member");
      await c.query(`SELECT wf.${first[0]}(${first[1].map((_, i) => `$${i + 1}`).join(", ")})`, first[1]);
      const other = code(second());
      await sleep(300);
      await c.query("COMMIT");
      return await other;
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  }
  const copies = async (p: string) => (await rows(`SELECT count(*)::int AS n FROM wf.ws_parcel_changes WHERE parcel_id = $1 AND action IN ('accepted', 'returned', 'withdrawn')`, [p]))[0].n;

  it("withdraw against accept, both orders: exactly one wins", async () => {
    let p = await sendFile(sam, await file());
    expect(await race(["ws_parcel_withdraw", [sam.token, p]], () => accept(fay, p))).toBe("WF171");
    expect([(await parcel(sam, p)).status, await copies(p)]).toEqual(["withdrawn", 1]);
    p = await sendFile(sam, await file());
    expect(await race(["ws_parcel_accept", [fay.token, p, null]], () => withdraw(sam, p))).toBe("WF170");
    expect([(await parcel(sam, p)).status, await copies(p)]).toEqual(["accepted", 1]);
  });

  it("two people accepting, or accepting against returning, at once", async () => {
    const id = await file();
    const name = (await api.member("ws_file_info", sam.token, id)).name;
    const p = await sendFile(sam, id);
    expect(await race(["ws_parcel_accept", [fay.token, p, null]], () => accept(fred, p))).toBe("WF170");
    expect((await names(fay, "finance")).filter((x) => x === name)).toHaveLength(1);
    const q = await sendRequest(sam, "r");
    expect(await race(["ws_parcel_return", [fay.token, q, "no"]], () => accept(fred, q))).toBe("WF170");
    expect(await copies(q)).toBe(1);
  });
});

describe("undo", () => {
  it("accepting, while the copy is unchanged: the copy goes to the bin for good and the parcel is new again", async () => {
    const id = await file();
    const p = await sendFile(sam, id);
    const { file: copy } = await accept(fay, p);
    await undo(fred, await last(fay, p));
    expect(await parcel(fay, p)).toMatchObject({ status: "new", decidedBy: null, decidedAt: null, copy: null });
    expect((await api.member("ws_file_info", fay.token, copy)).state).toBe("removed");
    // Neither the bin nor the file's history brings it back: that would keep a copy of a parcel not accepted.
    const h = (await api.member("ws_file_history", fay.token, copy, null)).changes;
    expect(await code(api.member("ws_file_undo", fay.token, h[0].id))).toBe("WF175");
    await withdraw(sam, p);
    expect(await code(api.member("ws_file_undo", boss.token, h[0].id))).toBe("WF175");
  });

  it("refuses when the copy was renamed, moved or removed, and changes nothing", async () => {
    for (const change of ["rename", "move", "remove"]) {
      const both = await api.person(boss, `two-${change}`, ["finance", "it"]);
      const p = await sendFile(sam, await file());
      const { file: copy } = await accept(both, p);
      if (change === "rename") await api.member("ws_file_rename", both.token, copy, "changed.txt");
      if (change === "move") await api.member("ws_file_move", both.token, copy, "it");
      if (change === "remove") await api.member("ws_file_remove", both.token, copy);
      const all = await everything();
      expect(await code(undo(both, await last(both, p))), change).toBe("WF173");
      expect(await everything()).toBe(all);
    }
  });

  it("an answer to a request can be taken back; once only", async () => {
    const p = await sendRequest(sam, "q");
    await accept(fay, p, "yes");
    const change = await last(fay, p);
    await undo(fay, change);
    expect(await parcel(fay, p)).toMatchObject({ status: "new", answer: null });
    expect((await parcel(fay, p)).history.map((h: any) => h.action)).toEqual(["undo_accept", "accepted", "sent"]);
    await accept(fay, p);
    expect(await code(undo(fay, change))).toBe("WF173");
  });

  it("returning, while the sender has not sent it again", async () => {
    const id = await file();
    const p = await sendFile(sam, id);
    await giveBack(fay, p);
    await sendFile(sam, await file()); // another file is not acting on this one
    await sendFile(sam, id, "hr"); // nor is sending it elsewhere
    await undo(fay, await last(fay, p));
    expect(await parcel(sam, p)).toMatchObject({ status: "new", reason: null, decidedBy: null });
    await giveBack(fay, p);
    await sendFile(sam, id);
    expect(await code(undo(fay, await last(fay, p)))).toBe("WF173");
    const q = await sendRequest(sam, "again please");
    await giveBack(fay, q);
    await sendRequest(sam, "again please");
    expect(await code(undo(fay, await last(fay, q)))).toBe("WF173");
  });

  it("nothing else has an undo", async () => {
    const p = await sendRequest(sam, "n");
    expect(await code(undo(fay, await last(fay, p)))).toBe("WF173"); // sent
    await withdraw(sam, p);
    expect(await code(undo(boss, await last(boss, p)))).toBe("WF173"); // withdrawn
    expect(await code(undo(fay, 999999))).toBe("WF151");
  });

  it("the history and the parcel cannot be rewritten", async () => {
    const p = await sendFile(sam, await file());
    for (const sql of [`UPDATE wf.ws_parcel_changes SET action = 'x' WHERE parcel_id = $1`, `DELETE FROM wf.ws_parcel_changes WHERE parcel_id = $1`,
      `UPDATE wf.ws_parcels SET title = 'x' WHERE id = $1`, `UPDATE wf.ws_parcels SET to_department = 'hr' WHERE id = $1`, `UPDATE wf.ws_parcels SET note = 'x' WHERE id = $1`, `DELETE FROM wf.ws_parcels WHERE id = $1`]) {
      expect(await code(db.pool.query(sql, [p])), sql).toBe("WF159");
    }
  });
});

describe("notices and the audit log", () => {
  it("tells the receiving members of a new parcel and the sender of the answer, never the words", async () => {
    await clearNotices();
    const p = await sendRequest(sam, "TITLEWORD", "finance", "sales", "NOTEWORD");
    for (const w of [fay, fred]) expect((await notices(w)).map((x) => [x.kind, x.text])).toEqual([["parcel_new", "A parcel from Sales is waiting in the Finance Courier."]]);
    for (const w of [sam, sue, hana, boss]) expect(await notices(w)).toEqual([]);
    await sendRequest(sam, "second");
    expect(await notices(fay)).toHaveLength(1); // one waiting notice says it: they cannot crowd out others
    await giveBack(fay, p, "REASONWORD");
    expect((await notices(sam)).map((x) => [x.kind, x.text])).toEqual([["parcel_returned", "Finance returned a parcel that you sent from Sales."]]);
    expect(await notices(sue)).toEqual([]);
    await undo(fay, await last(fay, p));
    await accept(fay, p, "ANSWERWORD");
    expect((await notices(sam)).map((x) => x.kind)).toEqual(["parcel_returned", "parcel_reopened", "parcel_accepted"]);
  });

  it("does not tell a sender who has left the department", async () => {
    await clearNotices();
    const mover = await api.person(boss, "mover", ["sales"]);
    const p = await sendRequest(mover, "bye");
    await api.member("ws_set_departments", boss.token, mover.id, ["it"]);
    await accept(fay, p);
    expect(await notices(mover)).toEqual([]);
  });

  it("holds ids only", async () => {
    const p = await sendRequest(sam, "TITLEWORD2", "finance", "sales", "NOTEWORD2");
    await giveBack(fay, p, "REASONWORD2");
    const log = await rows(`SELECT detail FROM wf.audit_log WHERE action = 'workspace_parcel_change' AND detail->>'parcel' = $1 ORDER BY id`, [p]);
    expect(log.map((r) => Object.keys(r.detail).sort().join())).toEqual(["by,change,kind,parcel", "by,change,kind,parcel"]);
    expect(JSON.stringify(await rows(`SELECT * FROM wf.audit_log`))).not.toMatch(/WORD2/);
  });
});

describe("the dashboard", () => {
  it("counts this department and shows its own activity only", async () => {
    const b = await api.company("dash");
    const s = await api.person(b, "s", ["sales"]);
    const h = await api.person(b, "h", ["hr"]);
    const moved = await f.add(h.token, "hr", "HRSECRET.txt", 5);
    await api.member("ws_file_rename", h.token, moved, "shared.txt");
    await api.member("ws_file_move", b.token, moved, "sales");
    await f.add(s.token, "sales", "mine.txt", 5);
    await f.add(h.token, "hr", "stays.txt", 5);
    await sendRequest(h, "from hr", "sales", "hr");
    const out = await sendRequest(s, "to hr", "hr");
    const taken = await sendRequest(h, "TAKENBACK", "sales", "hr");
    await withdraw(h, taken);
    const d = await api.member("ws_dashboard", s.token, "sales");
    expect([d.department, d.files, d.waiting, d.sentWaiting]).toEqual([{ slug: "sales", name: "Sales" }, 2, 1, 1]);
    expect(d.activity.map((a: any) => [a.action, a.title]).reverse()).toEqual([["moved", "shared.txt"], ["added", "mine.txt"], ["parcel_sent", "from hr"], ["parcel_sent", "to hr"]]);
    expect(JSON.stringify(d)).not.toMatch(/HRSECRET|stays|TAKENBACK|renamed/);
    expect(out).toBeTruthy();
    await api.member("ws_file_remove", b.token, moved);
    const after = await api.member("ws_dashboard", s.token, "sales");
    expect([after.files, after.activity[0].action, after.activity[0].title]).toEqual([1, "removed", null]);
    expect(JSON.stringify(after)).not.toContain("shared.txt");
    expect(await api.member("ws_parcel_counts", s.token)).toEqual({ sales: 1 });
    expect(await api.member("ws_parcel_counts", b.token)).toEqual({ sales: 1, hr: 1 });
  });
});

describe("the migration", () => {
  it("goes down and up again", async () => {
    const t = await freshDb();
    try {
      const newest = Number((await t.pool.query(`SELECT max(version) AS v FROM public.wf_schema_migrations`)).rows[0].v);
      await migrateDown(t.pool, MIGRATIONS, newest - 38); // the Courier is 0039
      expect((await t.pool.query(`SELECT to_regclass('wf.ws_parcels') AS a, (SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ 'parcel|courier|dashboard') AS n`)).rows[0]).toEqual({ a: null, n: 0 });
      await migrateUp(t.pool, resolve(MIGRATIONS));
    } finally {
      await t.drop();
    }
  });
});
