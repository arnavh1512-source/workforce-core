import { readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkFile, type Checked, type FileCheck } from "../../src/workspace/file-check.ts";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { freshDb, MIGRATIONS, pgCode, type TestDb } from "./helpers.ts";
import { agents, calls, files, newHash } from "./workspace-helpers.ts";

/** What the file check found (0075, ADR-0093): who may see and store it, and which files are said to be alike. */
let db: TestDb;
let api: ReturnType<typeof calls>, f: ReturnType<typeof files>, g: ReturnType<typeof agents>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, sam: Who, hana: Who, bSid: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  f = files(api);
  g = agents(db.pool, api);
  a = await api.company("acme");
  const b = await api.company("beta");
  sam = await api.person(a, "sam", ["sales"]);
  hana = await api.person(a, "hana", ["hr"]);
  bSid = await api.person(b, "sid", ["sales"]);
});
afterAll(async () => db?.drop());

const key = Buffer.alloc(32, 1);
const sheet = (from: number, to: number) => Buffer.from("Bill,Amount\n" + Array.from({ length: to - from }, (_, i) => `B${from + i},${from + i + 100}\n`).join(""));
const get = (w: Who, id: string) => api.member("ws_file_check", w.token, id) as Promise<Checked>;
const set = (w: Who, id: string, c: FileCheck, over: Partial<FileCheck> = {}) => {
  const x = { ...c, ...over };
  return api.member("ws_file_check_set", w.token, id, x.version, x.readable, x.rows, JSON.stringify(x.findings), x.period && JSON.stringify(x.period), x.head, x.sketch, x.columns && JSON.stringify(x.columns)) as Promise<Checked>;
};
const added = async (w: Who, dept: string, name: string, data: Buffer) => {
  const id = await f.add(w.token, dept, name);
  return { id, checked: await set(w, id, checkFile("csv", data, key)) };
};
const names = (c: Checked) => c.alike.map((x) => x.name).sort();

describe("the check of a file", () => {
  it("is seen by its department and admins, and by nobody else", async () => {
    const id = await f.add(sam.token, "sales", "one.csv");
    expect(await get(sam, id)).toEqual({ check: null, alike: [], mayCheck: true });
    const c = checkFile("csv", Buffer.from("Bill,Amount\nB1,5\nB2,6\nB3,7\nB3,7\n"), key);
    expect((await set(sam, id, c)).check).toMatchObject({ readable: true, rows: 4, findings: [{ kind: "twice" }] });
    expect((await get(a, id)).mayCheck).toBe(false);
    for (const w of [hana, bSid]) {
      expect(await pgCode(get(w, id))).toBe("WF151");
      expect(await pgCode(set(w, id, c))).toBe("WF151");
      expect(await api.member("ws_file_checks", w.token, [id])).toEqual({});
    }
    expect(await pgCode(api.member("ws_file_check", newHash(), id))).toBe("WF150");
    expect(await api.member("ws_file_checks", sam.token, [id])).toEqual({ [id]: 1 });
    // The hashes stay in the database.
    expect(JSON.stringify(await get(sam, id))).not.toContain(c.sketch[0]);
  });
  it("is not changed by a second one, only by a newer version; a copy has the same one", async () => {
    const id = await f.add(sam.token, "sales", "two.csv"), c = checkFile("csv", sheet(5000, 5004), key);
    await set(sam, id, c);
    expect((await set(sam, id, c, { rows: 99 })).check!.rows).toBe(4);
    expect((await set(sam, id, c, { rows: 98, version: c.version + 1 })).check!.rows).toBe(98);
    const copy = await api.member("ws_file_duplicate", sam.token, id);
    expect(await get(sam, copy)).toMatchObject({ check: { rows: 98 }, alike: [{ name: "two.csv", share: 100 }] });
  });
  it("refuses one that is not well formed, and a file in the bin", async () => {
    const id = await f.add(sam.token, "sales", "three.csv"), c = checkFile("csv", sheet(6000, 6004), key);
    for (const over of [{ sketch: ["Ravi, 9876543210"] }, { head: "Bill" }, { rows: -1 }, { version: 0 }, { findings: {} as never }, { sketch: Array.from({ length: 257 }, () => "0".repeat(16)) }])
      expect(await pgCode(set(sam, id, c, over)), JSON.stringify(over).slice(0, 60)).toBe("WF153");
    await api.member("ws_file_remove", sam.token, id);
    expect(await pgCode(get(sam, id))).toBe("WF151");
  });
  it("finds a file with the same rows, however long, in the same department only", async () => {
    await added(sam, "sales", "jan.csv", sheet(0, 100));
    expect(names((await added(sam, "sales", "jan v2.csv", sheet(0, 103))).checked)).toEqual(["jan.csv"]);
    expect(names((await added(sam, "sales", "feb.csv", sheet(200, 300))).checked)).toEqual([]);
    expect(names((await added(hana, "hr", "jan.csv", sheet(0, 100))).checked)).toEqual([]);
    await added(sam, "sales", "year.csv", sheet(10_000, 13_000));
    expect(names((await added(sam, "sales", "year v2.csv", sheet(10_000, 13_050))).checked)).toEqual(["year.csv"]);
    // One quarter, all of it inside the year; and two years that share a few days.
    expect(names((await added(sam, "sales", "quarter.csv", sheet(10_000, 10_750))).checked)).toEqual(["year v2.csv", "year.csv"]);
    expect(names((await added(sam, "sales", "next.csv", sheet(12_900, 15_900))).checked)).toEqual([]);
  });
  it("is there for one's own Inbox file, and stays when the file is filed", async () => {
    const item = await g.drop(sam.token, "sales", "in.csv");
    const c = await set(sam, item, checkFile("csv", sheet(0, 100), key));
    expect(names(c)).toContain("jan.csv");
    expect(await pgCode(get(a, item))).toBe("WF151");
    const file = await api.member("ws_inbox_place", sam.token, item, "sales", "in.csv");
    const id = (await db.pool.query(`SELECT id FROM wf.ws_files WHERE name = 'in.csv'`)).rows[0].id;
    expect(file).toBeTruthy();
    expect((await get(sam, id)).check).toMatchObject({ rows: 100 });
  });
  it("what the tables hold is told for one's own departments, without naming a file or opening it (0076)", async () => {
    const tables = (w: Who, d: string | null) => api.member("ws_file_questions", w.token, d) as Promise<Array<Record<string, unknown>>>;
    await added(hana, "hr", "leave.csv", Buffer.from("Employee,Days\nAsha,3\nOm,2\n"));
    const hr = await tables(hana, null);
    expect(hr[0]).toEqual({ department: "hr", columns: [{ name: "Employee", type: "text" }, { name: "Days", type: "number" }], period: null });
    expect(new Set(hr.map((t) => t.department))).toEqual(new Set(["hr"]));
    expect(await pgCode(tables(sam, "hr"))).toBe("WF151");
    const views = async () => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_changes WHERE who = $1`, [a.id])).rows[0].n;
    const before = await views();
    expect(new Set((await tables(a, null)).map((t) => t.department))).toEqual(new Set(["hr", "sales"]));
    expect(await views()).toBe(before);
    expect(await pgCode(set(sam, await f.add(sam.token, "sales", "bad.csv"), checkFile("csv", sheet(0, 5), key), { columns: {} as never }))).toBe("WF153");
  });
  it("an admin looking in from outside is written down, as for the file itself", async () => {
    const { id } = await added(hana, "hr", "pay.csv", sheet(0, 9));
    await get(a, id);
    const seen = (await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_changes WHERE who = $1 AND action = 'viewed_department' AND after->>'department' = 'hr'`, [a.id])).rows[0].n;
    expect(seen).toBe(1);
  });
});

describe("rollback of 0075", () => {
  it("takes the checks away with data in place, keeps the files, and applies again", async () => {
    const count = async () => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_files`)).rows[0].n;
    const before = await count();
    // Every later one first: the file check is the 75th.
    await migrateDown(db.pool, MIGRATIONS, readdirSync(MIGRATIONS).filter((f) => f.endsWith(".up.sql")).length - 74);
    expect((await db.pool.query(`SELECT to_regclass('wf.ws_file_checks') AS t, (SELECT count(*)::int FROM pg_proc WHERE proname ~ '^(_fc_|ws_file_check|ws_file_questions)') AS n`)).rows[0]).toEqual({ t: null, n: 0 });
    expect(await count()).toBe(before);
    await migrateUp(db.pool, MIGRATIONS);
    expect((await added(sam, "sales", "again.csv", sheet(0, 5))).checked.check).toMatchObject({ rows: 5 });
  });
});
