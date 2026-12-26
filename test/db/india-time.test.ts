import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { freshDb, migrateDownThrough, MIGRATIONS, type TestDb } from "./helpers.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { calls } from "./workspace-helpers.ts";

/** 0073, ADR-0091: month and day start at midnight in India, and times are read in India time. */
let db: TestDb;
let api: ReturnType<typeof calls>;
beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
});
afterAll(async () => db?.drop());

const one = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows[0] as Record<string, any>;
/** 23:50 on 31 December and 00:10 on 1 January, in India. */
const BEFORE = "2026-12-31T18:20:00Z", AFTER = "2026-12-31T18:40:00Z";
const DECEMBER = "2026-11-30T18:30:00.000Z", JANUARY = "2026-12-31T18:30:00.000Z";

describe("the month starts at India's midnight, everywhere it is counted", () => {
  it("for any instant, and for now", async () => {
    const r = await one(`SELECT wf._month_of($1) AS before, wf._month_of($2) AS after, wf._month_start() AS now, wf._month_of(clock_timestamp()) AS same`, [BEFORE, AFTER]);
    expect([r.before.toISOString(), r.after.toISOString()]).toEqual([DECEMBER, JANUARY]);
    expect(r.now).toEqual(r.same);
  });

  it("the limit, the AI money page and the worth page count the same spend in the same month", async () => {
    const boss = await api.company("indiamonth");
    for (const [at, micro] of [[BEFORE, 1_000_000], [AFTER, 2_000_000]] as const) {
      // The record of a call: the AI money page's own table is filled from it.
      await db.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd, created_at) VALUES ('indiamonth', 'a', 'm', 0, 0, $1, $2)`, [micro / 1e6, at]);
    }
    for (const [month, micro] of [["2026-12-01", 1_000_000], ["2027-01-01", 2_000_000]] as const) {
      const m = (await api.member("ws_money", boss.token, month)) as any;
      expect(m.total.monthMicro, month).toBe(micro);
      expect(m.months).toEqual(expect.arrayContaining(["2026-12", "2027-01"]));
    }
    const worth = (await api.member("ws_worth", boss.token)) as any;
    expect(worth.costs.ai).toEqual([{ month: "2027-01", micro: 2_000_000 }, { month: "2026-12", micro: 1_000_000 }]);
    // The limit's own sum, with "now" held at 00:10 on 1 January in India, then put back.
    const real = (await one(`SELECT pg_get_functiondef('wf._month_start()'::regprocedure) AS d`)).d as string;
    await db.pool.query(`CREATE OR REPLACE FUNCTION wf._month_start() RETURNS timestamptz LANGUAGE sql STABLE SET search_path = pg_catalog, wf, pg_temp AS $$ SELECT wf._month_of('${AFTER}') $$`);
    try {
      expect(Number((await one(`SELECT wf._month_spent('indiamonth') AS s`)).s)).toBe(2);
    } finally {
      await db.pool.query(real);
    }
  });

  it("no function is left counting or writing a day or month by UTC", async () => {
    const r = await db.pool.query(`SELECT p.oid::regprocedure::text AS f FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.prosrc ~ '''UTC''|"UTC"| UTC\\$'`);
    expect(r.rows).toEqual([]);
  });
});

describe("days and times are India's", () => {
  it("a day, and a notice's time", async () => {
    const r = await one(`SELECT wf._ws_day($1) AS a, wf._ws_day($2) AS b, wf._ws_time($2) AS t`, [BEFORE, AFTER]);
    expect(r).toEqual({ a: "2026-12-31", b: "2027-01-01", t: "1 Jan 2027, 00:10 (India time)" });
  });

  it("a help message carries an IST time; a UTC one is no longer taken", async () => {
    const at = (v: string) => db.pool.query(`SELECT wf._wh_context($1)`, [JSON.stringify({ at: v })]);
    await expect(at("2026-12-26 13:16 IST")).resolves.toBeDefined();
    await expect(at("2026-12-26 07:46 UTC")).rejects.toThrow(/page's facts/);
  });

  it("a message stored with a UTC time before 0073 still opens", async () => {
    const boss = await api.company("oldhelp");
    const sent = (await api.member("ws_help_send", boss.token, "annoying", "made-up trouble", "other", "other", null, [], "{}")) as { thread: string };
    await db.pool.query(`UPDATE wf.ws_help_threads SET context = '{"at": "2026-12-23 10:00 UTC"}' WHERE id = $1`, [sent.thread]);
    expect(((await api.member("ws_help_thread", boss.token, sent.thread)) as any).context.at).toBe("2026-12-23 10:00 UTC");
  });

  it("files are kept by India's calendar months", async () => {
    // 00:00 on 1 March in India is still 28 February by UTC; one month on from it is 1 April, not 28 March.
    const r = await one(`SELECT wf._diag_older($1, 1, $2) AS early, wf._diag_older($1, 1, $3) AS due`, ["2027-02-28T18:30:00Z", "2027-03-31T18:29:00Z", "2027-03-31T18:30:00Z"]);
    expect(r).toEqual({ early: false, due: true });
  });
});

describe("0073 down", () => {
  it("puts UTC back, and up again", async () => {
    await migrateDownThrough(db.pool, "india_time");
    expect((await one(`SELECT wf._ws_time($1) AS t`, [AFTER])).t).toBe("2026-12-31 18:40 UTC");
    await migrateUp(db.pool, MIGRATIONS);
    expect((await one(`SELECT wf._ws_time($1) AS t`, [AFTER])).t).toBe("1 Jan 2027, 00:10 (India time)");
  });
});
