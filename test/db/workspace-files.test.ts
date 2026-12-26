import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { asRole, asRoleCommit, baseConfig, freshDb, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { calls, files, newHash } from "./workspace-helpers.ts";

/** Company files (0037, ADR-0043): who may do what, limits, undo and what is written down. */
let db: TestDb;
let api: ReturnType<typeof calls>;
let f: ReturnType<typeof files>;
type Who = { token: string; id: string; email: string; company: string };
let a: Who, b: Who, sam: Who, hana: Who, both: Who, bSid: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  f = files(api);
  a = await api.company("acme");
  b = await api.company("beta");
  sam = await api.person(a, "sam", ["sales"]);
  hana = await api.person(a, "hana", ["hr"]);
  both = await api.person(a, "both", ["sales", "hr"]);
  bSid = await api.person(b, "sid", ["sales"]);
});
afterAll(async () => db?.drop());

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const list = async (w: Who, dept: string, q: string | null = null, before: string | null = null) => api.member("ws_file_list", w.token, dept, q, before) as Promise<{ more: boolean; files: Array<Record<string, any>> }>;
const names = async (w: Who, dept: string) => (await list(w, dept)).files.map((x) => x.name).sort();
const bin = async (w: Who, dept: string) => (await api.member("ws_file_bin", w.token, dept, null)).files as Array<Record<string, any>>;
const info = (w: Who, id: string) => api.member("ws_file_info", w.token, id) as Promise<Record<string, any>>;
const history = async (w: Who, id: string) => (await api.member("ws_file_history", w.token, id, null)).changes as Array<Record<string, any>>;
const last = async (w: Who, id: string) => Number((await history(w, id))[0]!.id);
const undo = (w: Who, change: number) => api.member("ws_file_undo", w.token, change) as Promise<string>;
const content = (w: Who, id: string) =>
  asRoleCommit(db.pool, "wf_member", async (c) => (await c.query(`SELECT * FROM wf.ws_file_content($1, $2)`, [w.token, id])).rows);
const everything = async () =>
  JSON.stringify(await rows(`SELECT (SELECT json_agg(x ORDER BY x.id) FROM wf.ws_files x) AS f, (SELECT count(*) FROM wf.ws_blobs) AS b, (SELECT count(*) FROM wf.ws_file_changes) AS c`));

describe("adding and reading", () => {
  it("stores what it was given, and lists it for the department only", async () => {
    const nonce = randomBytes(12), bytes = randomBytes(116), blob = randomUUID();
    await f.key(sam.token);
    const id = await api.member("ws_file_add", sam.token, "sales", "  Price list.pdf ", "pdf", blob, 1, nonce, bytes) as string;
    expect(await info(sam, id)).toMatchObject({ department: "sales", name: "Price list.pdf", kind: "pdf", size: 100, addedBy: "sam", state: "active" });
    const [c] = await content(sam, id);
    expect(c).toMatchObject({ company: "acme", blob_id: blob, key_version: 1, master_version: 1, name: "Price list.pdf", kind: "pdf" });
    expect([c.content.equals(bytes), c.nonce.equals(nonce), c.wrapped.length]).toEqual([true, true, 60]);
    expect((await rows(`SELECT sha256 = encode(sha256(content), 'hex') AS ok FROM wf.ws_blobs WHERE id = $1`, [blob]))[0].ok).toBe(true);
    expect((await list(sam, "sales")).files.map((x) => x.id)).toContain(id);
    expect((await list(hana, "hr")).files).toEqual([]);
  });

  it("each company has its own data key, and can only fetch its own", async () => {
    const key = async (w: Who) => asRoleCommit(db.pool, "wf_member", async (c) => (await c.query(`SELECT * FROM wf.ws_file_key($1)`, [w.token])).rows);
    expect(await key(b)).toEqual([]);
    await f.key(a.token);
    await f.key(b.token);
    const [ka] = await key(a), [kb] = await key(b);
    expect([ka.company, kb.company, ka.wrapped.equals(kb.wrapped)]).toEqual(["acme", "beta", false]);
    // The first key stays: a second one is dropped.
    await f.key(a.token);
    expect((await key(a))[0].wrapped.equals(ka.wrapped)).toBe(true);
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_file_keys WHERE company = 'acme'`))[0].n).toBe(1);
  });

  it("is newest first, in pages, and the name filter takes text as it is", async () => {
    const p = await api.company("pages");
    for (let i = 0; i < 53; i++) await f.add(p.token, "it", `n${String(i).padStart(2, "0")}.txt`, 1);
    await f.add(p.token, "it", "100%_Done.txt", 1);
    const one = await list(p, "it");
    expect([one.more, one.files.length, one.files[0]!.name, one.files[1]!.name]).toEqual([true, 50, "100%_Done.txt", "n52.txt"]);
    const two = await list(p, "it", null, one.files.at(-1)!.id);
    expect([two.more, two.files.map((x) => x.name)]).toEqual([false, ["n03.txt", "n02.txt", "n01.txt", "n00.txt"]]);
    const find = async (q: string) => (await list(p, "it", q)).files.map((x) => x.name);
    expect(await find("%_done")).toEqual(["100%_Done.txt"]);
    expect(await find("%")).toEqual(["100%_Done.txt"]);
    expect(await find("N5")).toEqual(["n52.txt", "n51.txt", "n50.txt"]);
  });
});

describe("another company, another department, a removed member", () => {
  let mine: string, theirs: string, hr: string, hrChange: number, theirChange: number;
  beforeAll(async () => {
    mine = await f.add(sam.token, "sales", "mine.txt");
    theirs = await f.add(bSid.token, "sales", "theirs.txt");
    hr = await f.add(hana.token, "hr", "salaries.csv");
    hrChange = await last(hana, hr);
    theirChange = await last(bSid, theirs);
  });
  const attempts = (id: string, change: number): Array<[string, unknown[]]> => [
    ["ws_file_info", [id]], ["ws_file_content", [id]], ["ws_file_rename", [id, "x.txt"]], ["ws_file_move", [id, "sales"]],
    ["ws_file_duplicate", [id]], ["ws_file_remove", [id]], ["ws_file_history", [id, null]], ["ws_file_undo", [change]],
  ];
  const notFound = async (w: Who, fn: string, args: unknown[]) => {
    const err = await api.member(fn, w.token, ...args).then(() => null, (e: { code: string; message: string }) => e);
    expect({ fn, code: err?.code, message: err?.message }).toEqual({ fn, code: "WF151", message: "not found" });
  };

  it("another company's files are not found, exactly like missing ones, even for an admin", async () => {
    const before = await everything();
    for (const w of [a, sam]) for (const [fn, args] of attempts(theirs, theirChange)) await notFound(w, fn, args);
    for (const [fn, args] of attempts(randomUUID(), 999999)) await notFound(sam, fn, args);
    for (const [fn, args] of attempts(mine, await last(sam, mine))) await notFound(bSid, fn, args);
    expect(await everything()).toBe(before);
  });

  it("another department's files are not found, and it cannot be listed or added to", async () => {
    const before = await everything();
    for (const [fn, args] of attempts(hr, hrChange)) await notFound(sam, fn, args);
    await notFound(sam, "ws_file_list", ["hr", null, null]);
    await notFound(sam, "ws_file_bin", ["hr", null]);
    await f.key(sam.token);
    await notFound(sam, "ws_file_add", ["hr", "a.txt", "txt", randomUUID(), 1, randomBytes(12), randomBytes(20)]);
    expect(await everything()).toBe(before);
  });

  it("paging with another department's or company's file as the mark shows nothing of it", async () => {
    expect((await list(sam, "sales", null, theirs)).files).toEqual([]);
  });

  it("a person taken out of a department loses its files on the next call", async () => {
    const w = await api.person(a, "gone", ["sales"]);
    const id = await f.add(w.token, "sales", "g.txt");
    const change = await last(w, id);
    await api.member("ws_set_departments", a.token, w.id, ["it"]);
    for (const [fn, args] of attempts(id, change)) await notFound(w, fn, args);
    await notFound(w, "ws_file_list", ["sales", null, null]);
  });

  it("the database refuses to point a file at another company's content, department or person", async () => {
    const insert = (company: string, dept: string, blob: string, by: string) =>
      code(db.pool.query(`INSERT INTO wf.ws_files (company, department, name, kind, size, blob_id, added_by) SELECT $1, $2, 'x.txt', 'txt', b.size, b.id, $4 FROM wf.ws_blobs b WHERE b.id = $3`, [company, dept, blob, by]));
    const blobOf = async (id: string) => (await rows(`SELECT blob_id FROM wf.ws_files WHERE id = $1`, [id]))[0].blob_id as string;
    await db.pool.query(`INSERT INTO wf.ws_departments (company, slug, name, position) VALUES ('beta', 'secret_lab', 'Secret lab', 99)`);
    expect(await insert("acme", "sales", await blobOf(theirs), sam.id)).toBe("23503");
    expect(await insert("acme", "secret_lab", await blobOf(mine), sam.id)).toBe("23503");
    expect(await insert("acme", "sales", await blobOf(mine), bSid.id)).toBe("23503");
  });
});

describe("rename, move, duplicate, remove and undo", () => {
  const state = async (id: string) => (await rows(`SELECT name, department, state FROM wf.ws_files WHERE id = $1`, [id]))[0];

  it("each is logged, can be undone once, and the undo can be undone", async () => {
    const id = await f.add(both.token, "sales", "plan.md");
    const steps: Array<[string, unknown[], Record<string, string>]> = [
      ["ws_file_rename", ["plan v2.md"], { name: "plan v2.md" }],
      ["ws_file_move", ["hr"], { department: "hr" }],
      ["ws_file_remove", [], { state: "removed" }],
    ];
    for (const [fn, args, changed] of steps) {
      const before = await state(id);
      const change = Number(await api.member(fn, both.token, id, ...args));
      const after = await state(id);
      expect(after).toEqual({ ...before, ...changed });
      const u = Number(await undo(both, change));
      expect(await state(id)).toEqual(before);
      expect(await code(undo(both, change))).toBe("WF157");
      const redo = Number(await undo(both, u));
      expect(await state(id)).toEqual(after);
      expect(await code(undo(both, change))).toBe("WF157"); // the file looks as it did, but that change was used
      const h = await history(both, id);
      expect(h.find((c) => c.id === u)).toMatchObject({ action: "undo", undoes: change, undoneBy: redo, by: "both" });
      expect(h.find((c) => c.id === change)).toMatchObject({ undoneBy: u });
      await undo(both, redo);
      expect(await state(id)).toEqual(before);
    }
    expect((await history(both, id)).at(-1)).toMatchObject({ action: "added", after: { name: "plan.md", department: "sales", state: "active" } });
  });

  it("undo is refused once the file has changed since", async () => {
    const id = await f.add(both.token, "sales", "u.txt");
    const added = await last(both, id);
    const renamed = Number(await api.member("ws_file_rename", both.token, id, "u2.txt"));
    await api.member("ws_file_rename", both.token, id, "u3.txt");
    expect(await code(undo(both, renamed))).toBe("WF157");
    expect(await code(undo(both, added))).toBe("WF157"); // renamed since it was added
    const third = await last(both, id);
    await api.member("ws_file_remove", both.token, id);
    expect(await code(undo(both, third))).toBe("WF157"); // nothing is renamed in the bin
    expect((await state(id)).name).toBe("u3.txt");
  });

  it("undoing an add or a copy puts it in the bin; the bin's Put back undoes that", async () => {
    const id = await f.add(both.token, "sales", "orig.txt");
    const copy = await api.member("ws_file_duplicate", both.token, id) as string;
    expect(await info(both, copy)).toMatchObject({ name: "Copy of orig.txt", department: "sales", state: "active" });
    expect((await rows(`SELECT count(DISTINCT blob_id)::int AS n FROM wf.ws_files WHERE id = ANY($1)`, [[id, copy]]))[0].n).toBe(1);
    for (const x of [copy, id]) {
      await undo(both, await last(both, x));
      expect((await state(x)).state).toBe("removed");
      const entry = (await bin(both, "sales")).find((e) => e.id === x)!;
      expect(Number(entry.removeChange)).toBe(await last(both, x));
      await undo(both, Number(entry.removeChange));
      expect((await state(x)).state).toBe("active");
    }
  });

  it("a copy's name keeps the ending and stays within 200 characters", async () => {
    const long = `${"é".repeat(196)}.pdf`;
    const id = await f.add(both.token, "sales", long);
    const copy = await api.member("ws_file_duplicate", both.token, id) as string;
    const name = (await info(both, copy)).name as string;
    expect([[...name].length, name.startsWith("Copy of é"), name.endsWith("é.pdf")]).toEqual([200, true, true]);
  });

  it("a removed file is in the bin, not destroyed; it cannot be opened or changed there", async () => {
    const id = await f.add(both.token, "sales", "bin me.txt");
    await api.member("ws_file_remove", both.token, id);
    expect(await names(both, "sales")).not.toContain("bin me.txt");
    expect((await bin(both, "sales")).map((x) => x.name)).toContain("bin me.txt");
    expect(await code(content(both, id))).toBe("WF151");
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_blobs b JOIN wf.ws_files x ON x.blob_id = b.id WHERE x.id = $1`, [id]))[0].n).toBe(1);
    for (const [fn, args] of [["ws_file_rename", ["y.txt"]], ["ws_file_move", ["hr"]], ["ws_file_duplicate", []], ["ws_file_remove", []]] as const) {
      expect(await code(api.member(fn, both.token, id, ...args)), fn).toBe("WF158");
    }
    expect((await info(both, id)).state).toBe("removed");
  });

  it("move needs both departments, unless admin; the refusal says so", async () => {
    const id = await f.add(sam.token, "sales", "offer.txt");
    expect(await code(api.member("ws_file_move", sam.token, id, "hr"))).toBe("WF160");
    expect(await code(api.member("ws_file_move", sam.token, id, "nowhere"))).toBe("WF151");
    expect(await code(api.member("ws_file_move", sam.token, id, null))).toBe("WF151");
    expect(await code(api.member("ws_file_move", sam.token, id, "sales"))).toBe("WF158");
    expect((await state(id)).department).toBe("sales");
    await api.member("ws_file_move", a.token, id, "hr");
    expect((await state(id)).department).toBe("hr");
  });

  it("undoing a move needs both departments", async () => {
    const id = await f.add(sam.token, "sales", "back.txt");
    const moved = Number(await api.member("ws_file_move", both.token, id, "hr"));
    expect(await code(undo(sam, moved))).toBe("WF151"); // it is no longer in a department of his
    expect(await code(undo(hana, moved))).toBe("WF160"); // it is, but where it came from is not
    expect((await state(id)).department).toBe("hr");
    await undo(both, moved);
    expect((await state(id)).department).toBe("sales");
  });

  it("another member of the department may undo a colleague's change; an admin anyone's", async () => {
    const id = await f.add(sam.token, "sales", "shared.txt");
    await undo(both, Number(await api.member("ws_file_rename", sam.token, id, "s2.txt")));
    await undo(a, Number(await api.member("ws_file_rename", sam.token, id, "s3.txt")));
    expect((await state(id)).name).toBe("shared.txt");
  });

  it("bad input and changes that change nothing are refused and not logged", async () => {
    const id = await f.add(sam.token, "sales", "same.txt");
    const n = (await history(sam, id)).length;
    expect(await code(api.member("ws_file_rename", sam.token, id, "same.txt"))).toBe("WF158");
    expect(await code(api.member("ws_file_rename", sam.token, id, " same.txt "))).toBe("WF158");
    expect(await code(api.member("ws_file_rename", sam.token, id, "same.pdf"))).toBe("WF163");
    expect(await code(api.member("ws_file_rename", sam.token, id, "same"))).toBe("WF163");
    for (const bad of ["", "   ", null, `${"x".repeat(197)}.txt`, "a/b.txt", "..\\b.txt", "a\nb.txt", "a\rb.txt", "a\tb.txt", "a\x7fb.txt", "a\u0085b.txt", "a\u2028b.txt", "gpj\u202eexe.txt", "a\u2066b.txt"]) {
      expect(await code(api.member("ws_file_rename", sam.token, id, bad)), JSON.stringify(bad)).toBe("WF153");
    }
    expect((await history(sam, id)).length).toBe(n);
    // Allowed: quotes, markup, spaces, right-to-left letters and marks, 200 characters.
    for (const ok of [`"quoted" <b> & 'x'.txt`, "\u05d3\u05d5\u05d7\u200f 2026.txt", `${"x".repeat(196)}.TXT`]) await api.member("ws_file_rename", sam.token, id, ok);
    await api.member("ws_file_rename", sam.token, id, "same.txt");
  });

  it("the history and the content cannot be edited or deleted, even by the database owner", async () => {
    for (const sql of [`UPDATE wf.ws_file_changes SET action = 'x'`, `DELETE FROM wf.ws_file_changes`, `UPDATE wf.ws_blobs SET content = content`, `DELETE FROM wf.ws_blobs`]) {
      expect(await code(db.pool.query(sql)), sql).toBe("WF159");
    }
  });
});

describe("limits", () => {
  let c: Who;
  beforeAll(async () => {
    c = await api.company("limits");
    await f.key(c.token);
  });
  const add = (name: string, kind: string, size: number, o: { blob?: string; nonce?: Buffer; version?: number } = {}) =>
    api.member("ws_file_add", c.token, "it", name, kind, o.blob ?? randomUUID(), o.version ?? 1, o.nonce ?? randomBytes(12), Buffer.alloc(size + 16)) as Promise<string>;

  it("20 MB a file, not a byte more, and not empty", async () => {
    await add("big.pdf", "pdf", 20 * 1024 * 1024);
    expect(await code(add("bigger.pdf", "pdf", 20 * 1024 * 1024 + 1))).toBe("WF162");
    expect(await code(add("empty.pdf", "pdf", 0))).toBe("WF153");
    expect((await list(c, "it")).files.map((x) => x.name)).toEqual(["big.pdf"]);
  });

  it("the name, kind and content shape are checked; no refusal repeats the content", async () => {
    expect(await code(add("a.exe", "exe", 5))).toBe("WF153");
    expect(await code(add("a.txt", "pdf", 5))).toBe("WF163");
    expect(await code(add("a/b.txt", "txt", 5))).toBe("WF153");
    expect(await code(add("a.txt", "txt", 5, { nonce: randomBytes(11) }))).toBe("WF153");
    expect(await code(add("a.txt", "txt", 5, { version: 2 }))).toBe("WF153");
    const blob = randomUUID(), nonce = randomBytes(12);
    await add("first.txt", "txt", 5, { blob, nonce });
    expect(await code(add("a.txt", "txt", 5, { blob }))).toBe("WF154");
    expect(await code(add("a.txt", "txt", 5, { nonce }))).toBe("WF154");
    await add("ok.jpeg", "jpg", 5);
  });

  it("the table itself holds the limits, whoever writes", async () => {
    const id = await add("t.txt", "txt", 5);
    for (const sql of [`UPDATE wf.ws_files SET name = 'a/b.txt' WHERE id = $1`, `UPDATE wf.ws_files SET name = 'a.pdf' WHERE id = $1`, `UPDATE wf.ws_files SET size = 6 WHERE id = $1`]) {
      expect(await code(db.pool.query(sql, [id])), sql).toMatch(/^23/);
    }
  });

  it("the company has a total, 2 GB unless set, counting stored content; a copy costs nothing", async () => {
    const q = await api.company("quota");
    await db.pool.query(`INSERT INTO wf.ws_file_quota (company, max_bytes) VALUES ('quota', 100)`);
    const id = await f.add(q.token, "it", "a.txt", 60);
    expect(await code(f.add(q.token, "it", "b.txt", 41))).toBe("WF161");
    await api.member("ws_file_duplicate", q.token, id);
    await f.add(q.token, "it", "c.txt", 40);
    await api.member("ws_file_remove", q.token, id);
    expect(await code(f.add(q.token, "it", "d.txt", 1))).toBe("WF161"); // the bin still takes space
    expect((await rows(`SELECT sum(size)::int AS n FROM wf.ws_blobs WHERE company = 'quota'`))[0].n).toBe(100);
    // Another company is not affected.
    await f.add(sam.token, "sales", "free.txt", 200);
    const def = (await rows(`SELECT pg_get_functiondef('wf.workspace_blobs_guard'::regproc) AS d`))[0].d as string;
    expect(def).toContain("2147483648");
  });

  it("two uploads racing for the last space: one gets it", async () => {
    const r = await api.company("racer");
    await db.pool.query(`INSERT INTO wf.ws_file_quota (company, max_bytes) VALUES ('racer', 100)`);
    await f.key(r.token);
    const args = () => [r.token, "it", "r.txt", "txt", randomUUID(), 1, randomBytes(12), Buffer.alloc(76)];
    const call = `SELECT wf.ws_file_add($1, $2, $3, $4, $5, $6, $7, $8)`;
    const one = new pg.Client({ ...baseConfig(), database: db.name });
    const two = new pg.Client({ ...baseConfig(), database: db.name });
    await one.connect();
    await two.connect();
    try {
      for (const c of [one, two]) await c.query("BEGIN; SET LOCAL ROLE wf_member");
      await one.query(call, args());
      const second = code(two.query(call, args()));
      await sleep(300);
      await one.query("COMMIT");
      expect(await second).toBe("WF161");
      await two.query("ROLLBACK");
    } finally {
      await one.end();
      await two.end();
    }
  });

  it("the space check holds even for a writer that did not take the lock first", async () => {
    const r = await api.company("racer2");
    await db.pool.query(`INSERT INTO wf.ws_file_quota (company, max_bytes) VALUES ('racer2', 100)`);
    await f.key(r.token);
    const sql = `INSERT INTO wf.ws_blobs (id, company, key_version, nonce, content) VALUES ($1, 'racer2', 1, $2, $3)`;
    const args = () => [randomUUID(), randomBytes(12), Buffer.alloc(76)];
    const one = await db.pool.connect();
    try {
      await one.query("BEGIN");
      await one.query(sql, args());
      const second = code(db.pool.query(sql, args()));
      await sleep(300);
      await one.query("COMMIT");
      expect(await second).toBe("WF161");
    } finally {
      one.release();
    }
  });
});

describe("an admin looking into a department they are not in", () => {
  const events = async (who: string) => rows(`SELECT action, after FROM wf.ws_changes WHERE who = $1 AND action IN ('viewed_department', 'viewed_file') ORDER BY id`, [who]);

  it("listing is recorded once an hour per department, every opening of content each time", async () => {
    const boss = await api.company("watch");
    const w = await api.person(boss, "worker", ["hr"]);
    const id = await f.add(w.token, "hr", "private.txt");
    await list(boss, "hr");
    await list(boss, "hr");
    await bin(boss, "hr");
    await info(boss, id);
    await history(boss, id);
    expect(await events(boss.id)).toEqual([{ action: "viewed_department", after: { department: "hr" } }]);
    await content(boss, id);
    await content(boss, id);
    expect((await events(boss.id)).slice(1)).toEqual([{ action: "viewed_file", after: { department: "hr", file: id } }, { action: "viewed_file", after: { department: "hr", file: id } }]);
    const seen = await api.member("ws_list_changes", boss.token, null) as Array<Record<string, any>>;
    expect(seen[0]).toMatchObject({ action: "viewed_file", undoable: false, by: "Boss (boss@watch.test)" });
    // The person whose department it is leaves no such line.
    await list(w, "hr");
    await content(w, id);
    expect(await events(w.id)).toEqual([]);
  });

  it("each way in records it on its own", async () => {
    let n = 0;
    for (const look of [(boss: Who, id: string) => list(boss, "hr"), (boss: Who) => bin(boss, "hr"), (boss: Who, id: string) => info(boss, id), (boss: Who, id: string) => history(boss, id)]) {
      const boss = await api.company(`way${n++}`);
      const id = await f.add(boss.token, "hr", "x.txt"); // adding is logged as a change, not as a view
      expect(await events(boss.id)).toEqual([]);
      await look(boss, id);
      expect((await events(boss.id)).map((e) => e.action)).toEqual(["viewed_department"]);
    }
  });

  it("an admin who is a member of the department is not recorded", async () => {
    const boss = await api.company("member");
    await api.member("ws_set_departments", boss.token, boss.id, ["hr"]);
    const id = await f.add(boss.token, "hr", "x.txt");
    await list(boss, "hr");
    await content(boss, id);
    expect(await events(boss.id)).toEqual([]);
  });
});

describe("what is written down, and who else can see", () => {
  it("names and content are not in the audit log; it has ids", async () => {
    const id = await f.add(sam.token, "sales", "Ravi Kumar salary 9876543210.pdf");
    await api.member("ws_file_rename", sam.token, id, "Ravi Kumar exit.pdf");
    await api.member("ws_file_remove", sam.token, id);
    await content(a, await f.add(sam.token, "sales", "Ravi Kumar second.txt"));
    const log = JSON.stringify(await rows(`SELECT * FROM wf.audit_log`));
    expect(log).not.toMatch(/Ravi|salary|9876543210|\.pdf|\.txt/);
    expect(log).toContain(id);
    expect(log).toContain("workspace_file_change");
    expect(log).toContain("workspace_admin_viewed_file");
  });

  it("the operator gets per-company totals and nothing else", async () => {
    const t = await api.owner("ws_owner_file_totals") as Array<Record<string, any>>;
    const acme = t.find((x) => x.company === "acme")!;
    expect(Object.keys(acme).sort()).toEqual(["bytes", "company", "files"]);
    expect(acme.files).toBeGreaterThan(0);
    expect(acme.bytes).toBeGreaterThan(0);
    for (const role of ["wf_human", "wf_worker", "wf_orchestrator", "wf_verifier", "wf_member"]) {
      for (const table of ["ws_files", "ws_blobs", "ws_file_keys", "ws_file_changes", "ws_file_quota"]) {
        expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT * FROM wf.${table}`))), `${role} ${table}`).toBe("42501");
      }
    }
    for (const role of ["wf_member", "wf_worker", "wf_orchestrator", "wf_verifier"]) expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT wf.ws_owner_file_totals()`)))).toBe("42501");
  });

  it("an ended or expired session opens nothing", async () => {
    const id = await f.add(sam.token, "sales", "late.txt");
    const token = await api.signIn("acme", sam.email);
    await db.pool.query(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - interval '31 minutes' WHERE token_hash = $1`, [token]);
    expect(await code(content({ ...sam, token }, id))).toBe("WF150");
    expect(await code(content({ ...sam, token: newHash() }, id))).toBe("WF150");
  });
});

describe("a caller's temporary schema", () => {
  it("is searched last by every function of this step, so it cannot stand in for a type or table", async () => {
    const fns = await rows(`SELECT p.proname, p.proconfig FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace
      AND p.proname ~ '^(_fc_|ws_file|ws_owner_file|workspace_blobs|_ws_(file|copy_name|outsider))' ORDER BY 1`);
    expect(fns.length).toBe(37); // 29, 7 of the file check (0075) and 1 of the easy start (0076)
    for (const fn of fns) expect({ fn: fn.proname, config: fn.proconfig }).toEqual({ fn: fn.proname, config: ["search_path=pg_catalog, wf, pg_temp"] });
  });
});

describe("rollback of 0037", () => {
  it("removes files with data in place, keeps the company, and applies again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS, 37);
      const x = calls(d.pool);
      const boss = await x.company("roll");
      await files(x).add(boss.token, "it", "a.txt");
      await migrateDown(d.pool, MIGRATIONS, 1);
      const left = await d.pool.query(`SELECT proname AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND (proname ~ 'ws_file|ws_blobs|workspace_blobs|ws_copy_name|ws_outsider')
        UNION ALL SELECT relname FROM pg_class WHERE relnamespace = 'wf'::regnamespace AND relname ~ '^ws_(file|blob)'`);
      expect(left.rows).toEqual([]);
      await x.member("ws_me", boss.token);
      await migrateUp(d.pool, MIGRATIONS, 37);
      expect((await x.member("ws_file_list", boss.token, "it", null, null)).files).toEqual([]);
      await files(x).add(boss.token, "it", "b.txt");
    } finally {
      await d.drop();
    }
  });
});
