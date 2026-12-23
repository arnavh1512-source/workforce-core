import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asRole, freshDb, pgCode, type TestDb } from "./helpers.ts";
import { agents, calls } from "./workspace-helpers.ts";

/** Files left waiting in a person's Inbox (ADR-0051): an admin sees counts, then names only after "Show", and hands them over. */
let db: TestDb;
let api: ReturnType<typeof calls>;
let x: ReturnType<typeof agents>;
type Who = Awaited<ReturnType<ReturnType<typeof calls>["company"]>>;
let boss: Who, second: Who, sam: Who, sue: Who, fay: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  x = agents(db.pool, api);
  boss = await api.company("acme");
  second = await api.person(boss, "two", [], true);
  sam = await api.person(boss, "sam", ["sales"]);
  sue = await api.person(boss, "sue", ["sales"]);
  fay = await api.person(boss, "fay", ["finance"]);
});
afterAll(async () => db?.drop());
beforeEach(async () => {
  await db.pool.query(`TRUNCATE wf.ws_inbox_items, wf.ws_notices CASCADE`);
  await db.pool.query(`UPDATE wf.ws_users SET status = 'active' WHERE company = 'acme'`);
  await db.pool.query(`ALTER TABLE wf.ws_changes DISABLE TRIGGER USER; UPDATE wf.ws_changes SET at = at - interval '1 day'; ALTER TABLE wf.ws_changes ENABLE TRIGGER USER`);
});

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const code = (p: Promise<unknown>) => pgCode(p);
const person = (who: Who, of: Who) => api.member("ws_left_person", who.token, of.id);
const handover = (who: Who, from: Who, to: Who) => api.member("ws_left_handover", who.token, from.id, to.id) as Promise<string>;
const undo = (who: Who, change: string) => api.member("ws_undo", who.token, Number(change));
const content = (who: Who, item: string) => api.member("ws_left_content", who.token, item);
const notices = async (who: Who) => (await api.member("ws_my_notices", who.token) as Array<{ kind: string; text: string }>).filter((n) => /^(left_|files_handed)/.test(n.kind));
const items = () => rows(`SELECT u.email, i.department, i.chosen, i.state FROM wf.ws_inbox_items i JOIN wf.ws_users u ON u.id = i.owner ORDER BY i.added_at`);
const disable = (who: Who) => db.pool.query(`UPDATE wf.ws_users SET status = 'disabled' WHERE id = $1`, [who.id]);

describe("what an admin sees", () => {
  it("how many, kinds and dates; names and contents only after Show, which is recorded and told", async () => {
    const one = await x.drop(sam.token, "sales", "secret-name.txt");
    await x.drop(sam.token, null, "other-secret.csv");
    expect(await api.member("ws_left", boss.token)).toMatchObject([{ email: sam.email, count: 2, status: "active" }]);
    const before = await person(boss, sam);
    expect(before).toMatchObject({ count: 2, shown: false, files: [{ kind: "csv", id: null, name: null }, { kind: "txt", id: null, name: null }] });
    expect(JSON.stringify(before)).not.toContain("secret");
    expect(await code(content(boss, one))).toBe("WF198");
    expect(await notices(sam)).toEqual([]);
    await api.member("ws_left_show", boss.token, sam.id);
    await api.member("ws_left_show", boss.token, sam.id);
    expect((await person(boss, sam)).files.map((f: { name: string }) => f.name)).toEqual(["other-secret.csv", "secret-name.txt"]);
    expect(await notices(sam)).toMatchObject([{ kind: "left_shown" }]);
    const changes = await api.member("ws_list_changes", boss.token, null) as Array<{ action: string; target: string; undoable: boolean; after: unknown }>;
    expect(changes.filter((c) => c.action === "left_shown")).toHaveLength(1);
    expect(changes[0]).toMatchObject({ action: "left_shown", target: `sam (${sam.email})`, undoable: false, after: { files: 2 } });
    expect(JSON.stringify(changes)).not.toContain("secret");
    // Another admin has pressed nothing.
    expect(await code(content(second, one))).toBe("WF198");
    expect((await person(second, sam)).shown).toBe(false);
  });

  it("Show covers the files that were there, for an hour; a disabled person is not told", async () => {
    const old = await x.drop(sam.token, "sales", "old.txt");
    await disable(sam);
    await api.member("ws_left_show", boss.token, sam.id);
    expect(await rows(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE kind = 'left_shown'`)).toEqual([{ n: 0 }]);
    await db.pool.query(`UPDATE wf.ws_users SET status = 'active' WHERE id = $1`, [sam.id]);
    const token = await api.signIn("acme", sam.email);
    const fresh = await x.drop(token, "sales", "new.txt");
    expect((await content(boss, old))).toBeTruthy();
    expect(await code(content(boss, fresh))).toBe("WF198");
    expect((await person(boss, sam)).files.map((f: { name: string | null }) => f.name)).toEqual([null, "old.txt"]);
    await db.pool.query(`ALTER TABLE wf.ws_changes DISABLE TRIGGER USER; UPDATE wf.ws_changes SET at = at - interval '61 minutes'; ALTER TABLE wf.ws_changes ENABLE TRIGGER USER`);
    expect(await code(content(boss, old))).toBe("WF198");
    sam = { ...sam, token };
  });
});

describe("handing over", () => {
  it("moves every waiting file, ends what agents had pending, and tells both", async () => {
    await x.drop(sam.token, "sales", "a.txt");
    const job = (await x.claim())!;
    await x.suggest(job, "sales");
    await x.drop(sam.token, "sales", "b.txt");
    const asked = (await x.claim())!;
    await x.ask(asked, ["sales"]);
    await x.drop(sam.token, "sales", "c.txt");
    const running = (await x.claim())!;
    const removed = await x.drop(sam.token, "sales", "d.txt");
    await api.member("ws_inbox_remove", sam.token, removed);
    const id = await handover(boss, sam, fay);
    // Fay is not in Sales: the files are in her Inbox, under her own department.
    expect(await items()).toEqual([
      ...Array(3).fill({ email: fay.email, department: "finance", chosen: false, state: "waiting" }),
      { email: sam.email, department: "sales", chosen: true, state: "removed" },
    ]);
    expect(await code(x.suggest(running, "sales"))).toBe("WF182");
    expect(await rows(`SELECT (SELECT count(*)::int FROM wf.ws_suggestions WHERE state = 'waiting') s, (SELECT count(*)::int FROM wf.ws_questions WHERE state = 'open') q, (SELECT count(*)::int FROM wf.ws_agent_jobs WHERE state IN ('queued', 'running', 'asked')) j`)).toEqual([{ s: 0, q: 0, j: 0 }]);
    expect((await api.member("ws_inbox", fay.token, null)).items).toHaveLength(3);
    expect((await api.member("ws_inbox", sam.token, null)).items.map((i: { name: string }) => i.name)).toEqual(["d.txt"]);
    expect((await notices(fay))[0]!.text).toContain("handed 3 waiting file(s) to your Inbox");
    expect((await notices(sam))[0]!.text).toContain(fay.email);
    expect((await api.member("ws_list_changes", boss.token, null))[0]).toMatchObject({ id: Number(id), action: "left_handover", undoable: true, after: { files: 3, to: `fay (${fay.email})` } });

    const undone = await undo(second, id);
    expect(await items()).toEqual([
      ...Array(3).fill({ email: sam.email, department: "sales", chosen: true, state: "waiting" }),
      { email: sam.email, department: "sales", chosen: true, state: "removed" },
    ]);
    expect(await code(undo(boss, id))).toBe("WF157");
    expect(await code(undo(boss, String(undone)))).toBe("WF157");
  });

  it("cannot be undone once something was done with a file, or it went on to someone else", async () => {
    for (const act of [
      async (item: string) => api.member("ws_inbox_place", fay.token, item, "finance", null),
      async (item: string) => api.member("ws_inbox_remove", fay.token, item),
      async () => handover(boss, fay, sue),
    ]) {
      await db.pool.query(`TRUNCATE wf.ws_inbox_items CASCADE`);
      const item = await x.drop(sam.token, "sales", "a.txt");
      await x.drop(sam.token, "sales", "b.txt");
      const id = await handover(boss, sam, fay);
      await act(item);
      expect(await code(undo(boss, id))).toBe("WF197");
      expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_inbox_items WHERE owner = $1`, [sam.id]))[0].n).toBe(0);
    }
  });

  it("only to an active person in a department, never to the same one; taking them oneself needs Show", async () => {
    await x.drop(sam.token, "sales", "a.txt");
    expect(await code(handover(boss, sam, sam))).toBe("WF196");
    expect(await code(handover(boss, fay, sue))).toBe("WF196");
    await disable(sue);
    expect(await code(handover(boss, sam, sue))).toBe("WF196");
    await db.pool.query(`DELETE FROM wf.ws_memberships WHERE user_id = $1`, [fay.id]);
    expect(await code(handover(boss, sam, fay))).toBe("WF196");
    await db.pool.query(`INSERT INTO wf.ws_memberships (user_id, company, department) VALUES ($1, 'acme', 'finance')`, [fay.id]);
    expect(await code(handover(boss, sam, boss))).toBe("WF198");
    expect(await code(api.member("ws_left_show", boss.token, boss.id))).toBe("WF196");
    await api.member("ws_left_show", boss.token, sam.id);
    await handover(boss, sam, boss);
    expect((await items())[0]).toMatchObject({ email: boss.email, department: "sales", chosen: true });
  });

  it("is refused to everyone but an admin of that company, in the database", async () => {
    const item = await x.drop(sam.token, "sales", "a.txt");
    const other = await api.company(`zeta${Date.now() % 100000}`);
    for (const [fn, args] of [["ws_left", []], ["ws_left_person", [sam.id]], ["ws_left_show", [sam.id]], ["ws_left_content", [item]], ["ws_left_handover", [sam.id, fay.id]]] as const) {
      expect(await code(api.member(fn, sue.token, ...args)), fn).toBe("WF152");
    }
    expect(await api.member("ws_left", other.token)).toEqual([]);
    expect(await code(api.member("ws_left_content", other.token, item))).toBe("WF151");
    expect(await code(api.member("ws_left_handover", other.token, sam.id, other.id))).toBe("WF151");
    expect(await code(api.member("ws_left_handover", boss.token, sam.id, other.id))).toBe("WF151");
    for (const role of ["wf_member", "wf_worker", "wf_human", "wf_agent"]) expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT * FROM wf.ws_handover_items`)))).toBe("42501");
    expect(await items()).toMatchObject([{ email: sam.email }]);
  });
});
