import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, asRoleCommit, freshDb, pgCode, type TestDb } from "./helpers.ts";
import { calls, files, newHash } from "./workspace-helpers.ts";

/** The town's feed (ADR-0083, migration 0068): one function, read only, only what this person may see. Made-up data. */
let db: TestDb;
let api: ReturnType<typeof calls>;
type Who = { token: string; id: string; email: string; company: string };
let boss: Who, sam: Who, hana: Who, fin: Who, other: Who;
let salesAsk: string, hrAsk: string, bossAsk: string;

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const town = (who: { token: string }) => api.member("ws_town", who.token);
const dept = (feed: any, slug: string) => feed.departments.find((d: any) => d.slug === slug);

/** A finished result as Dash leaves it: an errand that was delivered and its one result. */
async function result(company: string, department: string, title: string, o: { adminsOnly?: boolean; status?: string; maker?: string; ref?: string } = {}): Promise<string> {
  const [e] = await rows(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ($1, $2, $3, $4, 'delivered') RETURNING id`, [company, o.maker ?? "diagnosis", o.ref ?? randomUUID(), department]);
  const [r] = await rows(
    `INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at, status)
     VALUES ($1, $2, $3, $4, 'text', $5, 'SECRET-ANSWER', 'SECRET-SAVING', 'x', '[]', '[]', 'a', 'entry', now(), $6) RETURNING id`,
    [company, department, e.id, o.adminsOnly ?? false, title, o.status ?? "new"],
  );
  return r.id;
}

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  boss = await api.company("acme");
  other = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
  hana = await api.person(boss, "hana", ["hr"]);
  fin = await api.person(boss, "fin", ["finance"]);
  salesAsk = await api.member("ws_ask_role", sam.token, "sales", "SECRET-QUESTION about Priya");
  hrAsk = await api.member("ws_ask_role", hana.token, "hr", "SECRET-QUESTION of HR");
  bossAsk = await api.member("ws_ask_advisor", boss.token, "SECRET-QUESTION to Ambrose");
});
afterAll(async () => db?.drop());

describe("who may call it", () => {
  it("is the company site's login alone, and only with a live session", async () => {
    for (const role of ["wf_runner", "wf_carrier", "wf_agent", "wf_human", "wf_worker"]) {
      expect([role, await asRole(db.pool, role, (c) => pgCode(c.query(`SELECT wf.ws_town($1)`, [boss.token])))]).toEqual([role, "42501"]);
    }
    const [f] = await rows(`SELECT p.prosecdef, p.proconfig, EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public FROM pg_proc p WHERE p.oid = 'wf.ws_town(text)'::regprocedure`);
    expect(f).toEqual({ prosecdef: true, proconfig: ["search_path=pg_catalog, wf, pg_temp"], public: false });
    expect(await pgCode(api.member("ws_town", newHash()))).toBe("WF150");
    const gone = await api.signIn("acme", sam.email);
    await api.member("ws_session_end", gone);
    expect(await pgCode(api.member("ws_town", gone))).toBe("WF150");
    const old = await api.signIn("acme", sam.email);
    await rows(`UPDATE wf.ws_sessions SET last_seen = now() - interval '31 minutes' WHERE token_hash = $1`, [old]);
    expect(await pgCode(api.member("ws_town", old))).toBe("WF150");
  });

  it("does not keep a session alive: a screen left open is signed out", async () => {
    const token = await api.signIn("acme", sam.email);
    await rows(`UPDATE wf.ws_sessions SET last_seen = now() - interval '29 minutes' WHERE token_hash = $1`, [token]);
    const seen = async () => (await rows(`SELECT last_seen FROM wf.ws_sessions WHERE token_hash = $1`, [token]))[0].last_seen.getTime();
    const before = await seen();
    await api.member("ws_town", token);
    expect(await seen()).toBe(before);
  });
});

describe("what it sends", () => {
  it("lists only my departments, and nothing of another company", async () => {
    expect((await town(sam)).departments.map((d: any) => d.slug)).toEqual(["sales"]);
    expect((await town(sam)).admin).toBe(false);
    expect((await town(boss)).departments).toHaveLength(13);
    const theirs = await town(other);
    expect([theirs.requests, theirs.results, theirs.parcels, theirs.files]).toEqual([[], [], [], []]);
    expect(Object.keys(theirs).sort()).toEqual(["admin", "aiKey", "departments", "files", "outage", "parcels", "requests", "results", "setup", "stopped", "waiting", "warnings"]);
  });

  it("says how requests stand, never what was asked, and keeps an admin's from the others", async () => {
    await rows(`UPDATE wf.ws_asks SET state = 'working', lease_until = now() + interval '5 minutes' WHERE id = $1`, [salesAsk]);
    const mine = await town(sam);
    expect(mine.requests.map((r: any) => [r.id, r.department, r.state, r.advisor])).toEqual([[salesAsk, "sales", "working", false]]);
    expect(Object.keys(mine.requests[0]).sort()).toEqual(["advisor", "at", "department", "id", "state", "why"]);
    expect(dept(mine, "sales").working).toBe(1);
    const all = await town(boss);
    expect(all.requests.map((r: any) => r.id).sort()).toEqual([salesAsk, hrAsk, bossAsk].sort());
    expect(all.requests.find((r: any) => r.id === bossAsk).advisor).toBe(true);
    expect(dept(all, "hr").waiting).toBe(1);
    expect(JSON.stringify([mine, all, await town(hana)])).not.toMatch(/SECRET|Priya|@acme/);
    expect((await town(hana)).requests.map((r: any) => r.id)).toEqual([hrAsk]);
    // Ambrose's own, asked in a department the person is in, is still the admin's.
    await rows(`UPDATE wf.ws_asks SET department = 'sales' WHERE id = $1`, [bossAsk]);
    expect((await town(sam)).requests.map((r: any) => r.id)).toEqual([salesAsk]);
  });

  it("says of each request what the Outcome page says", async () => {
    // Every way a finished one can stand, by both roads to its errand.
    const made = async (how: string | null, maker: "ask" | "role") => {
      const id = await api.member("ws_ask_role", sam.token, "sales", `made-up ${how}`);
      await rows(`UPDATE wf.ws_asks SET state = 'done' WHERE id = $1`, [id]);
      if (!how) return id;
      const ref = maker === "ask" ? `${id}/0` : randomUUID();
      await rows(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ('acme', $1, $2, 'sales', $3)`, [maker === "ask" ? "ask" : "diagnosis", ref, how]);
      if (maker === "role") await rows(`INSERT INTO wf.ws_job_made (company, maker, ref, job_id) SELECT 'acme', 'diagnosis', $1, j.id FROM wf.ws_jobs j WHERE j.ask_id = $2`, [ref, id]);
      return id;
    };
    for (const how of [null, "waiting", "delivered", "returned", "withdrawn"]) for (const maker of ["ask", "role"] as const) await made(how, maker);
    const pages = (await api.member("ws_outcome", sam.token, null, null, null, null, null, null)).asks;
    const feed = (await town(sam)).requests;
    const stands = (list: any[]) => pages.map((a: any) => { const f = list.find((r) => r.id === a.id); return [a.id, f?.state, f?.why]; });
    expect(stands(feed)).toEqual(pages.map((a: any) => [a.id, a.state, a.why]));
    expect(new Set(pages.map((a: any) => a.state))).toEqual(new Set(["working", "being_carried", "arrived", "sent_back", "cancelled"]));
    await rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE question LIKE 'made-up%'`);
  });

  it("shows a result to those who may open it, admin-only ones to admins, practice to nobody", async () => {
    const open = await result("acme", "sales", "Weekly leads");
    const secret = await result("acme", "sales", "SECRET-TITLE", { adminsOnly: true });
    await result("beta", "sales", "Beta's own");
    const practice = await api.member("ws_practice_start", boss.token, "sales");
    const [p] = await rows(`SELECT id, returns FROM wf.ws_asks WHERE company = 'acme' AND practice`);
    await result("acme", "sales", "PRACTICE", { maker: "ask", ref: `${p.id}/${p.returns}` });
    const mine = await town(sam);
    expect(mine.results.map((r: any) => r.id)).toEqual([open]);
    expect(Object.keys(mine.results[0]).sort()).toEqual(["at", "department", "id", "standIn", "status", "title"]);
    expect(dept(mine, "sales").newResults).toBe(1);
    expect(mine.requests.map((r: any) => r.id)).not.toContain(p.id);
    expect((await town(boss)).results.map((r: any) => r.id).sort()).toEqual([open, secret].sort());
    expect(dept(await town(boss), "sales").newResults).toBe(2);
    expect((await town(hana)).results).toEqual([]);
    expect(practice).toBeDefined();
  });

  it("shows parcels and file names only where the pages would, and writes no 'an admin looked' row for it", async () => {
    await files(api).add(boss.token, "sales", "price-list.txt");
    const parcel = await api.member("ws_parcel_send_request", sam.token, "sales", "hr", "Holiday list <b>please</b>", "SECRET-NOTE");
    const looked = async () => (await rows(`SELECT count(*)::int AS n FROM wf.ws_changes WHERE action LIKE 'viewed%'`))[0].n;
    const before = await looked();
    const mine = await town(sam);
    expect(mine.parcels.map((x: any) => [x.id, x.from, x.to, x.status, x.title])).toEqual([[parcel, "sales", "hr", "new", "Holiday list <b>please</b>"]]);
    expect(mine.files.map((f: any) => [f.department, f.name])).toEqual([["sales", "price-list.txt"]]);
    expect(dept(mine, "sales").files).toBe(1);
    const theirs = await town(hana);
    expect([theirs.parcels[0].title, dept(theirs, "hr").newParcels, theirs.files]).toEqual(["Holiday list <b>please</b>", 1, []]);
    expect((await town(fin)).parcels).toEqual([]);
    const all = await town(boss);
    expect(all.parcels.map((x: any) => [x.id, x.title])).toEqual([[parcel, null]]);
    expect([all.files, dept(all, "sales").files]).toEqual([[], 1]);
    expect(JSON.stringify([mine, theirs, all])).not.toContain("SECRET-NOTE");
    await api.member("ws_parcel_withdraw", sam.token, parcel);
    expect((await town(sam)).parcels).toEqual([]);
    expect(await looked()).toBe(before);
  });

  it("counts what waits: file requests, warnings and stopped agents", async () => {
    await api.member("ws_wanted_ask", sam.token, "sales", "hr", "the holiday calendar");
    expect(dept(await town(hana), "hr").wanted).toBe(1);
    await rows(`SELECT wf._ws_notify($1, 'password_reset', 'made-up warning', true)`, [sam.id]);
    expect((await town(sam)).warnings).toBe(1);
    expect((await town(sam)).stopped).toBe(false);
    await api.member("ws_stop", boss.token, "made-up reason");
    expect((await town(sam)).stopped).toBe(true);
  });

  it("stays small however much there is", async () => {
    await rows(`INSERT INTO wf.ws_asks (company, department, asked_by, question, state) SELECT 'acme', 'sales', $1, 'q', CASE WHEN g % 2 = 0 THEN 'asked' ELSE 'done' END FROM generate_series(1, 300) g`, [sam.id]);
    for (let i = 0; i < 40; i++) await result("acme", "sales", `r${i} ${"x".repeat(180)}`);
    for (let i = 0; i < 40; i++) await api.member("ws_parcel_send_request", sam.token, "sales", "hr", `p${i}`, "");
    for (let i = 0; i < 20; i++) await files(api).add(boss.token, "sales", `f${i}.txt`);
    const t = await town(sam);
    expect([t.requests.length <= 55, t.results.length, t.parcels.length, t.files.length]).toEqual([true, 24, 30, 5]);
    expect(t.requests.filter((r: any) => r.state === "working").map((r: any) => r.id)).toContain(salesAsk);
    expect(dept(t, "sales").newResults).toBe(41);
    expect(JSON.stringify(t).length).toBeLessThan(32_000);
  });

  it("says how the AI key stands in one word, and the first three things to an admin only", async () => {
    const gamma = await api.company("gamma");
    const start = async () => [(await town(gamma)).aiKey, (await town(gamma)).setup];
    expect(await start()).toEqual(["missing", { key: false, files: false, people: false }]);
    await api.member("ws_invite_user", gamma.token, "idle@gamma.test", "Idle", [], false, newHash());
    expect((await town(gamma)).setup.people).toBe(false);
    const who = await api.person(gamma, "gia", ["sales"]);
    await files(api).add(gamma.token, "sales", "first.txt");
    await rows(`INSERT INTO wf.ws_ai_keys (company, key_version, nonce, sealed, last4, set_by) VALUES ('gamma', 1, decode(repeat('00', 12), 'hex'), decode(repeat('ab', 40), 'hex'), 'Zq9x', $1)`, [gamma.id]);
    expect(await start()).toEqual(["set", { key: true, files: true, people: true }]);
    expect([(await town(who)).aiKey, (await town(who)).setup]).toEqual(["set", null]);
    for (const [status, done] of [["working", true], ["not_working", false]] as const) {
      await rows(`UPDATE wf.ws_ai_keys SET status = $1 WHERE company = 'gamma'`, [status]);
      expect(await start()).toEqual([status, { key: done, files: true, people: true }]);
    }
    expect(JSON.stringify([await town(gamma), await town(who)])).not.toMatch(/Zq9x|abab|last4/);
    await api.member("ws_checklist_dismiss", gamma.token);
    expect((await town(gamma)).setup).toBeNull();
  });

  it("refuses a disabled person at once", async () => {
    await api.confirmed(boss.token, "user_disable", fin.id);
    await api.member("ws_disable_user", boss.token, fin.id);
    expect(await pgCode(api.member("ws_town", fin.token))).toBe("WF150");
  });
});

describe("a department the owner switched off (ADR-0080)", () => {
  it("is not in the town, nor anything of it, for a member and an admin alike, and comes back as it was", async () => {
    const boss2 = await api.company("switched");
    const sue = await api.person(boss2, "sue", ["sales", "hr"]);
    await api.member("ws_ask_role", sue.token, "sales", "x");
    await result("switched", "sales", "Sales result");
    const set = (on: boolean) => asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.ws_owner_department_set('owner', 'switched', 'sales', $1, 'a test')`, [on]));
    const slugs = (feed: any) => feed.departments.map((d: any) => d.slug);
    const before = await town(sue);
    expect(slugs(before)).toEqual(["hr", "sales"]);
    expect(before.results).toHaveLength(1);
    await set(false);
    for (const who of [sue, boss2]) {
      const feed = await town(who);
      expect(slugs(feed)).not.toContain("sales");
      expect(JSON.stringify(feed)).not.toMatch(/sales/i);
    }
    await set(true);
    expect(slugs(await town(sue))).toEqual(["hr", "sales"]);
    expect((await town(sue)).results).toHaveLength(1);
  });
});
