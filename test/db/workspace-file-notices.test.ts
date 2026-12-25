import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { freshDb, MIGRATIONS, pgCode, type TestDb } from "./helpers.ts";
import { calls, files } from "./workspace-helpers.ts";

/** ADR-0050: everyone in a department, and every admin, is told when it gets a new file. */
let db: TestDb;
let api: ReturnType<typeof calls>;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
});
afterAll(async () => db?.drop());

type Who = { token: string; id: string; company: string };
const news = async (w: Who): Promise<string[]> => ((await api.member("ws_my_notices", w.token)) as Array<{ kind: string; text: string }>).filter((n) => n.kind === "files_new").map((n) => n.text);
const add = (w: Who, department: string, name: string) => files(api).add(w.token, department, name);
async function setup(id: string) {
  const boss = await api.company(id);
  return {
    boss,
    chief: await api.person(boss, "chief", [], true),
    sam: await api.person(boss, "sam", ["sales"]),
    sue: await api.person(boss, "sue", ["sales", "finance"]),
    fay: await api.person(boss, "fay", ["finance"]),
  };
}

describe("a new file in a department", () => {
  it("is told to its members and to every admin, not to the person who added it or to anyone else", async () => {
    const x = await setup("told");
    const y = await setup("told-other");
    await add(x.sam, "sales", "a.txt");
    for (const w of [x.sue, x.boss, x.chief]) expect(await news(w)).toEqual(["1 new file in Sales."]);
    for (const w of [x.sam, x.fay, y.boss, y.sam]) expect(await news(w)).toEqual([]);
    // Not only hidden when read: no notice is written for them at all.
    const told = await db.pool.query(`SELECT user_id FROM wf.ws_notices WHERE company = 'told'`);
    expect(told.rows.map((r) => r.user_id).sort()).toEqual([x.sue.id, x.boss.id, x.chief.id].sort());
    await add(x.boss, "sales", "b.txt"); // an admin who adds one is not told of their own
    expect(await news(x.boss)).toEqual(["1 new file in Sales."]);
    expect(await news(x.sam)).toEqual(["1 new file in Sales."]);
    expect(await news(x.chief)).toEqual(["2 new files in Sales."]);
  });

  it("many files make one notice per department, also when they arrive together", async () => {
    const x = await setup("many");
    await add(x.sam, "sales", "first.txt");
    await Promise.all(Array.from({ length: 8 }, (_, i) => add(x.sam, "sales", `f${i}.txt`)));
    await add(x.fay, "finance", "g.txt");
    expect(await news(x.boss)).toEqual(["9 new files in Sales.", "1 new file in Finance."]);
    const n = await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE user_id = $1`, [x.boss.id]);
    expect(n.rows[0].n).toBe(2);
  });

  it("opening the department ends it for that person only; the next file is news again", async () => {
    const x = await setup("open");
    await add(x.sam, "sales", "a.txt");
    await api.member("ws_files_seen", x.sue.token, "sales");
    expect(await news(x.sue)).toEqual([]);
    expect(await news(x.boss)).toEqual(["1 new file in Sales."]);
    await add(x.sam, "sales", "b.txt");
    expect(await news(x.sue)).toEqual(["1 new file in Sales."]);
    expect(await news(x.boss)).toEqual(["2 new files in Sales."]);
    expect(await pgCode(api.member("ws_files_seen", x.fay.token, "sales"))).toBe("WF151");
  });

  it("counts a file moved in, a copy, and one accepted from the Courier; not one taken out of the bin or renamed", async () => {
    const x = await setup("ways");
    const id = await add(x.sue, "finance", "m.txt");
    await api.member("ws_files_seen", x.boss.token, "finance");
    await api.member("ws_file_move", x.sue.token, id, "sales");
    expect(await news(x.sam)).toEqual(["1 new file in Sales."]);
    expect(await news(x.fay)).toEqual([]); // it left Finance again
    await api.member("ws_file_duplicate", x.sue.token, id);
    expect(await news(x.sam)).toEqual(["2 new files in Sales."]);
    await api.member("ws_files_seen", x.sam.token, "sales");
    await api.member("ws_file_rename", x.sue.token, id, "n.txt");
    await api.member("ws_file_undo", x.sue.token, await api.member("ws_file_remove", x.sue.token, id));
    expect(await news(x.sam)).toEqual([]);
    const parcel = await api.member("ws_parcel_send_file", x.sam.token, id, "finance", "");
    await api.member("ws_files_seen", x.boss.token, "finance");
    expect(await news(x.boss)).toEqual(["2 new files in Sales."]);
    await api.member("ws_parcel_accept", x.fay.token, parcel, null);
    expect(await news(x.boss)).toEqual(["2 new files in Sales.", "1 new file in Finance."]);
    expect(await news(x.fay)).toEqual([]);
  });

  it("a removed file is not counted, and at none the notice goes away", async () => {
    const x = await setup("gone");
    const [a, b] = [await add(x.sam, "sales", "a.txt"), await add(x.sam, "sales", "b.txt")];
    await api.member("ws_file_remove", x.sam.token, a);
    expect(await news(x.sue)).toEqual(["1 new file in Sales."]);
    await api.member("ws_file_remove", x.sam.token, b);
    expect(await news(x.sue)).toEqual([]);
  });

  it("someone who left the department, or was disabled, is not told; names of files are never in a notice", async () => {
    const x = await setup("left");
    await add(x.sam, "sales", "secret salary list.txt");
    expect(JSON.stringify(await api.member("ws_my_notices", x.sue.token))).not.toMatch(/secret|salary/);
    await api.member("ws_set_departments", x.boss.token, x.sue.id, ["finance"]);
    expect(await news(x.sue)).toEqual([]);
    await api.member("ws_disable_user", x.boss.token, x.chief.id);
    await db.pool.query(`UPDATE wf.ws_notices SET dismissed_at = now() WHERE user_id = $1`, [x.chief.id]);
    await add(x.sam, "sales", "more.txt");
    const n = await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_notices WHERE user_id = $1 AND dismissed_at IS NULL`, [x.chief.id]);
    expect(n.rows[0].n).toBe(0);
  });

  it("rolls back and applies again, keeping other notices", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS, 40);
      const a = calls(d.pool);
      const boss = await a.company("roll");
      const sam = await a.person(boss, "sam", ["sales"]);
      await files(a).add(sam.token, "sales", "a.txt");
      await d.pool.query(`SELECT wf._ws_notify($1, 'parcel_new', 'kept')`, [boss.id]);
      await migrateDown(d.pool, MIGRATIONS, 1);
      expect(((await a.member("ws_my_notices", boss.token)) as Array<{ text: string }>).map((n) => n.text)).toEqual(["kept"]);
      await files(a).add(sam.token, "sales", "b.txt");
      await migrateUp(d.pool, MIGRATIONS, 40);
      await files(a).add(sam.token, "sales", "c.txt");
      expect(await a.member("ws_my_notices", boss.token)).toHaveLength(2);
    } finally {
      await d.drop();
    }
  });
});
