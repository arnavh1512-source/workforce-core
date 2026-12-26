import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyRemovals } from "../../src/backup/hold.ts";
import { merge, removalsIn, type Removal } from "../../src/backup/removals.ts";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { askedFor, certificate, countRows, eraseAgain, eraseCompany, NotYet } from "../../src/leaving/erase.ts";
import { erased, TABLES } from "../../src/leaving/tables.ts";
import { asRole, freshDb, MIGRATIONS, pgCode, type TestDb } from "./helpers.ts";
import { calls, files } from "./workspace-helpers.ts";

/** A company takes its data with it, and is erased (ADR-0099). Everything here is made up. */
const own = async <T>(d: TestDb, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> => {
  const c = await d.pool.connect();
  try { return await fn(c); } finally { c.release(); }
};
const past = (d: TestDb, company: string) => d.pool.query(`UPDATE wf.ws_leaving SET asked_at = asked_at - interval '15 days', erase_from = erase_from - interval '15 days' WHERE company = $1`, [company]);

describe("every table", () => {
  let d: TestDb;
  beforeAll(async () => { d = await freshDb(); });
  afterAll(async () => d?.drop());

  it("is either erased or kept for a written reason, and none is forgotten", async () => {
    const real = (await d.pool.query(`SELECT relname AS t FROM pg_class WHERE relnamespace = 'wf'::regnamespace AND relkind IN ('r', 'p') ORDER BY 1`)).rows.map((r) => r.t);
    expect(Object.keys(TABLES).sort()).toEqual(real);
    for (const [t, r] of Object.entries(TABLES)) if ("keep" in r) expect(r.keep.length, t).toBeGreaterThan(15);
  });

  /**
   * One row in every erased table for each of two companies, each pointing at its own company's rows. The
   * throwaway database gives up its checks and triggers for this, so that no table can be left out for being
   * hard to fill; foreign keys are back on before anything is erased.
   */
  async function fillEverything(c: pg.PoolClient, companies: readonly string[]): Promise<void> {
    for (const r of (await c.query(`SELECT conrelid::regclass AS t, conname FROM pg_constraint WHERE contype = 'c' AND connamespace = 'wf'::regnamespace`)).rows) await c.query(`ALTER TABLE ${r.t} DROP CONSTRAINT "${r.conname}"`);
    const cols = (await c.query(
      `SELECT r.relname AS t, a.attname AS col, format_type(a.atttypid, NULL) AS type, (SELECT e.enumlabel FROM pg_enum e WHERE e.enumtypid = a.atttypid ORDER BY e.enumsortorder LIMIT 1) AS label
         FROM pg_class r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped AND a.attgenerated = '' WHERE r.relnamespace = 'wf'::regnamespace AND r.relkind = 'r' ORDER BY 1, a.attnum`)).rows;
    const fks = (await c.query(
      `SELECT r.relname AS t, p.relname AS parent, a.attname AS col, b.attname AS pcol FROM pg_constraint k JOIN pg_class r ON r.oid = k.conrelid JOIN pg_class p ON p.oid = k.confrelid
         CROSS JOIN LATERAL unnest(k.conkey, k.confkey) AS x(ck, pk) JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum = x.ck JOIN pg_attribute b ON b.attrelid = p.oid AND b.attnum = x.pk
        WHERE k.contype = 'f' AND k.connamespace = 'wf'::regnamespace`)).rows;
    const n = (s: string) => parseInt(createHash("sha256").update(s).digest("hex").slice(0, 7), 16) + 1000;
    const uuid = (s: string) => { const h = createHash("sha256").update(s).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`; };
    const value = (company: string, t: string, col: string, type: string, label: string | null, depth = 0): unknown => {
      const up = fks.filter((f) => f.t === t && f.col === col && (f.parent !== t)).sort((a) => (a.pcol === "company" || a.pcol === "project_id" ? 1 : -1))[0];
      if (up && depth < 9) {
        const p = cols.find((x) => x.t === up.parent && x.col === up.pcol)!;
        if (p) return value(company, up.parent, up.pcol, p.type, p.label, depth + 1);
      }
      if (fks.some((f) => f.t === t && f.col === col && f.parent === t)) return null; // points at a row of its own kind
      if (col === "company" || col === "project_id") return company;
      if (t === "ws_fresh" || t === "ws_challenges") { if (col === "binding") return value(company, "ws_sessions", "token_hash", "text", null); }
      if (t === "ws_access_requests" && col === "email") return value(company, "ws_users", "email", "text", null);
      if (t === "audit_log" && col === "subject") return value(company, "tasks", "id", "uuid", null);
      if (col === "time_zone") return "Asia/Kolkata";
      if (label) return label;
      const key = `${company} ${t} ${col}`;
      if (type.endsWith("[]")) return type.startsWith("text") ? [`secret-${company}`] : [];
      switch (type) {
        case "uuid": return uuid(key);
        case "boolean": return false;
        case "smallint": return 1;
        case "integer": case "bigint": return n(key);
        case "numeric": case "double precision": case "real": return 1;
        case "date": return "2026-12-01";
        case "bytea": return Buffer.from(`secret-${company}`);
        case "json": case "jsonb": return JSON.stringify({ words: `secret-${company}` });
        case "interval": return "1 hour";
        case "xid8": case "xid": return String(n(key));
        case "int8multirange": case "int4multirange": return "{}";
        case "time without time zone": return "10:00";
        default: return type.startsWith("timestamp") ? "2026-12-01T10:00:00Z" : `secret-${company} ${t} ${col}`;
      }
    };
    await c.query(`SET session_replication_role = replica`);
    for (const company of companies) for (const [t] of erased()) {
      const mine = cols.filter((x) => x.t === t);
      await c.query(`INSERT INTO wf.${t} (${mine.map((x) => `"${x.col}"`).join(", ")}) OVERRIDING SYSTEM VALUE VALUES (${mine.map((_, i) => `$${i + 1}`).join(", ")})`,
        mine.map((x) => value(company, t, x.col, x.type, x.label))).catch((e: Error) => { throw new Error(`${t}: ${e.message}`); });
    }
    await c.query(`SET session_replication_role = origin`);
  }
  const everything = async (c: pg.PoolClient, like: string): Promise<string[]> => {
    const out: string[] = [];
    for (const t of Object.keys(TABLES)) if ((await c.query(`SELECT 1 FROM wf.${t} AS x WHERE x::text LIKE $1 OR x::text LIKE $2 LIMIT 1`, [`%${like}%`, `%${Buffer.from(like).toString("hex")}%`])).rowCount) out.push(t);
    return out;
  };
  const picture = async (c: pg.PoolClient, company: string) => {
    const out: Record<string, string> = {};
    for (const [t, where] of erased()) out[t] = (await c.query(`SELECT COALESCE(string_agg(md5(x::text), ',' ORDER BY x::text), '') AS v FROM (SELECT * FROM wf.${t} WHERE ${where}) x`, [company])).rows[0].v;
    return out;
  };

  it("holds nothing of an erased company any more, and everything of the other one, unchanged", async () => {
    await own(d, async (c) => {
      await fillEverything(c, ["acme", "beta"]);
      const before = await countRows(c, "acme");
      expect(Object.keys(before).sort()).toEqual(erased().map(([t]) => t).sort()); // every table has a row to lose
      const beta = await picture(c, "beta");
      expect(Object.values(beta).filter((v) => v === "")).toEqual([]);
      await c.query(`UPDATE wf.ws_leaving SET asked_by = NULL, asked_at = clock_timestamp() - interval '20 days', erase_from = clock_timestamp() - interval '6 days' WHERE company = 'acme'`);
      // Nothing is at work: what a lease of the filler says is long over, except one, which is refused below.
      const e = await eraseCompany(c, "acme", "test");
      expect(e.counts).toEqual(before);
      expect(await countRows(c, "acme")).toEqual({ removals: 1 });
      expect(await everything(c, "secret-acme")).toEqual(["ws_erasures"]); // its name, on purpose
      expect(await picture(c, "beta")).toEqual(beta);
      // The guards are back.
      expect(await pgCode(c.query(`DELETE FROM wf.ws_changes WHERE company = 'beta'`))).not.toBe("no-error");
      expect((await c.query(`SELECT count(*)::int AS n FROM pg_trigger g JOIN pg_class r ON r.oid = g.tgrelid WHERE r.relnamespace = 'wf'::regnamespace AND g.tgenabled = 'D'`)).rows[0].n).toBe(0);
    });
  }, 120_000);
});

describe("asking and erasing", () => {
  let d: TestDb;
  let api: ReturnType<typeof calls>;
  let a: Awaited<ReturnType<ReturnType<typeof calls>["company"]>>, b: typeof a, sam: typeof a, second: typeof a, aFile: string, bFile: string;
  const blob = async (file: string) => (await d.pool.query(`SELECT blob_id AS v FROM wf.ws_files WHERE id = $1`, [file])).rows[0].v as string;
  const notices = async (user: string) => (await d.pool.query(`SELECT kind FROM wf.ws_notices WHERE user_id = $1 AND kind ~ '^(erase|data)_' ORDER BY id`, [user])).rows.map((r) => r.kind);
  beforeAll(async () => {
    d = await freshDb();
    api = calls(d.pool);
    [a, b] = [await api.company("acme"), await api.company("beta")];
    sam = await api.person(a, "sam", ["sales"]);
    second = await api.person(a, "second", [], true);
    aFile = await files(api).add(sam.token, "sales", "a.txt");
    bFile = await files(api).add(b.token, "sales", "b.txt");
  });
  afterAll(async () => d?.drop());

  it("a copy is for an admin who has just confirmed it is them, and the others are told", async () => {
    expect(await pgCode(api.member("ws_leave_state", sam.token))).toBe("WF152");
    expect(await pgCode(api.member("ws_leave_take", sam.token))).toBe("WF152");
    expect(await pgCode(api.member("ws_leave_take", a.token))).toBe("WF245");
    // Nor a file or a result without it.
    expect(await pgCode(api.member("ws_leave_file", a.token, await blob(aFile)))).toBe("WF245");
    await api.confirmed(a.token, "take_data");
    const t = await api.member("ws_leave_take", a.token);
    expect(t.files.map((f: any) => f.name)).toEqual(["a.txt"]);
    expect(t.people.map((p: any) => p.email).sort()).toEqual(["boss@acme.test", "sam@acme.test", "second@acme.test"]);
    expect(JSON.stringify(t)).not.toMatch(/scrypt|beta/);
    expect(await pgCode(api.member("ws_leave_file", a.token, await blob(aFile)))).toBe("no-error");
    // Another company's file is not there; another admin has not confirmed; and it ends after two hours.
    expect(await pgCode(api.member("ws_leave_file", a.token, await blob(bFile)))).toBe("WF151");
    expect(await pgCode(api.member("ws_leave_file", second.token, await blob(aFile)))).toBe("WF245");
    expect(await pgCode(api.member("ws_leave_file", sam.token, await blob(aFile)))).toBe("WF152");
    expect([await notices(a.id), await notices(second.id), await notices(sam.id)]).toEqual([[], ["data_taken"], []]);
    await d.pool.query(`ALTER TABLE wf.ws_changes DISABLE TRIGGER USER; UPDATE wf.ws_changes SET at = at - interval '3 hours' WHERE action = 'data_taken'; ALTER TABLE wf.ws_changes ENABLE TRIGGER USER`);
    expect(await pgCode(api.member("ws_leave_file", a.token, await blob(aFile)))).toBe("WF245");
  });

  it("asking needs an admin, the company's id and a fresh confirmation; any admin takes it back", async () => {
    expect(await pgCode(api.member("ws_leave_ask", sam.token, "acme"))).toBe("WF152");
    expect(await pgCode(api.member("ws_leave_ask", a.token, "beta"))).toBe("WF153");
    expect(await pgCode(api.member("ws_leave_ask", a.token, "acme"))).toBe("WF245");
    await api.confirmed(a.token, "erase_company", "acme");
    await api.member("ws_leave_ask", a.token, "acme");
    expect(await pgCode(api.member("ws_leave_ask", a.token, "acme"))).toBe("WF158");
    const s = await api.member("ws_leave_state", second.token);
    expect(Math.round((Date.parse(s.leaving.from) - Date.parse(s.leaving.at)) / 86_400_000)).toBe(14);
    expect(await pgCode(api.member("ws_leave_cancel", sam.token))).toBe("WF152");
    await api.member("ws_leave_cancel", second.token);
    expect((await api.member("ws_leave_state", a.token)).leaving).toBeNull();
    expect(await notices(second.id)).toEqual(["data_taken", "erase_asked"]);
    expect(await notices(a.id)).toEqual(["erase_taken_back"]);
    expect(await pgCode(api.member("ws_leave_cancel", second.token))).toBe("WF158");
  });

  it("is not done unless somebody asked, the fourteen days are over and nothing is at work", async () => {
    await own(d, async (c) => {
      await expect(eraseCompany(c, "nobody", "t")).rejects.toThrow(NotYet);
      await expect(eraseCompany(c, "acme", "t")).rejects.toThrow(/nobody asked/);
      await api.owner("ws_owner_leave_ask", "AK", "acme", "letter of 3 January");
      expect((await askedFor(c, "acme"))!.how).toBe("owner");
      expect((await api.owner("ws_owner_leaving")).leaving).toMatchObject([{ company: "acme", due: false }]);
      await expect(eraseCompany(c, "acme", "t")).rejects.toThrow(/waiting time/);
      await past(d, "acme");
      await d.pool.query(`INSERT INTO wf.ws_errands (company, maker, ref, department, state, lease_until) VALUES ('acme', 'department_agent', 'x', 'sales', 'carrying', clock_timestamp() + interval '1 minute')`).catch(() => {});
      if ((await d.pool.query(`SELECT 1 FROM wf.ws_errands WHERE company = 'acme'`)).rowCount) {
        await expect(eraseCompany(c, "acme", "t")).rejects.toThrow(/being carried/);
        await d.pool.query(`UPDATE wf.ws_errands SET lease_until = clock_timestamp() - interval '1 minute'`);
      }
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.ws_users WHERE company = 'acme'`)).rows[0].n).toBe(3);
    });
  });

  it("no login of the site, the console or the agents can erase", async () => {
    for (const role of ["wf_member", "wf_human", "wf_agent", "wf_worker", "wf_orchestrator", "wf_verifier"]) {
      expect(await asRole(d.pool, role, (c) => pgCode(c.query(`DELETE FROM wf.ws_companies WHERE project_id = 'acme'`))), role).toBe("42501");
      expect(await asRole(d.pool, role, (c) => pgCode(c.query(`INSERT INTO wf.removals (kind, project_id) VALUES ('company', 'acme')`))), role).toBe("42501");
      expect(await asRole(d.pool, role, (c) => pgCode(c.query(`UPDATE wf.ws_leaving SET erase_from = now()`))), role).toBe("42501");
    }
  });

  it("a row that was forgotten stops all of it, and nothing is lost", async () => {
    await d.pool.query(`CREATE TABLE wf.later_table (id int, file uuid REFERENCES wf.ws_files (id))`);
    await d.pool.query(`INSERT INTO wf.later_table VALUES (1, $1)`, [aFile]);
    const before = await own(d, (c) => countRows(c, "acme"));
    await own(d, async (c) => { await expect(eraseCompany(c, "acme", "t")).rejects.toThrow(/later_table/); });
    expect(await own(d, (c) => countRows(c, "acme"))).toEqual(before);
    expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgenabled = 'D'`)).rows[0].n).toBe(0);
    await d.pool.query(`DROP TABLE wf.later_table`);
  });

  it("erases, writes the confirmation, ends the sign-ins, leaves the other company, and gives the id to nobody again", async () => {
    const e = await own(d, (c) => eraseCompany(c, "acme", "AK"));
    const paper = certificate(e, "AK");
    expect(paper).toContain("Company acme (id acme)");
    expect(paper).toContain("  - 1 files");
    expect(paper).not.toMatch(/sam|boss|a\.txt|letter of/);
    expect(await pgCode(api.member("ws_me", a.token))).toBe("WF150");
    expect(JSON.stringify(await api.member("ws_file_list", b.token, "sales", null, null))).toContain("b.txt");
    expect(await pgCode(api.owner("ws_owner_create_company", "AK", "acme", "New one"))).toBe("WF154");
    expect(await pgCode(api.owner("ws_owner_create_company", "AK", "acme2", "New one"))).toBe("no-error");
    const kept = (await d.pool.query(`SELECT detail::text AS d FROM wf.audit_log WHERE subject = 'acme'`)).rows.map((r) => r.d).join();
    expect(kept).not.toMatch(/@|sam|second|a\.txt/i);
    expect((await api.owner("ws_owner_leaving")).erased).toMatchObject([{ company: "acme" }]);
  });
});

describe("an older backup", () => {
  it("does not bring an erased company back, whether it was made before or after", async () => {
    const d = await freshDb();
    try {
      const api = calls(d.pool), a = await api.company("acme"), b = await api.company("beta");
      await files(api).add(a.token, "sales", "a.txt");
      await files(api).add(b.token, "sales", "b.txt");
      const gone: Removal[] = [{ at: new Date().toISOString(), kind: "company", project: "acme", ref: "" }];
      const run = () => own(d, async (c) => { await c.query("BEGIN"); const r = await applyRemovals(c, gone, "2026-01-01T00:00:00Z"); await c.query("COMMIT"); return r.companies; });
      expect(await run()).toBe(1);
      expect(await run()).toBe(0); // nothing left to do
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.ws_companies WHERE project_id = 'acme'`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.ws_files WHERE company = 'beta'`)).rows[0].n).toBe(1);
      expect((await removalsIn(d.pool)).map((r) => [r.kind, r.project])).toEqual([["company", "acme"]]);
      expect(await pgCode(api.owner("ws_owner_create_company", "AK", "acme", "New one"))).toBe("WF154");
    } finally { await d.drop(); }
  });

  it("is applied to a database that is older than this step, too", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      const count = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".up.sql")).length;
      await migrateUp(d.pool, MIGRATIONS);
      await calls(d.pool).company("acme");
      await migrateDown(d.pool, MIGRATIONS, count - 77);
      expect((await d.pool.query(`SELECT to_regclass('wf.ws_leaving') AS t`)).rows[0].t).toBeNull();
      expect(await own(d, async (c) => { await c.query("BEGIN"); const r = await eraseAgain(c, "acme", new Date().toISOString()); await c.query("COMMIT"); return r; })).toBe(true);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.ws_companies`)).rows[0].n).toBe(0);
      await migrateUp(d.pool, MIGRATIONS);
    } finally { await d.drop(); }
  });

  it("keeps one line for an erased company in the list beside the backups, and drops the numbers and addresses it held", () => {
    const at = (n: number) => `2026-12-0${n}T00:00:00.000Z`;
    const list = merge([{ at: at(1), kind: "dnc", project: "acme", ref: "phone:made-up" }, { at: at(1), kind: "dnc", project: "beta", ref: "phone:other" }, { at: at(2), kind: "lead", project: "acme", ref: "x" }],
      [{ at: at(3), kind: "company", project: "acme", ref: "" }, { at: at(4), kind: "company", project: "acme", ref: "" }]);
    expect(list).toEqual([{ at: at(1), kind: "dnc", project: "beta", ref: "phone:other" }, { at: at(3), kind: "company", project: "acme", ref: "" }]);
  });
});
