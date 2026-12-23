import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { asRole, asRoleCommit, freshDb, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { agents, calls, files, newHash } from "./workspace-helpers.ts";

/** The Inbox, agent jobs, suggestions, permissions, questions and the Guide's search (0041, ADR-0048). */
let db: TestDb;
let api: ReturnType<typeof calls>;
let x: ReturnType<typeof agents>;
type Who = { token: string; id: string; email: string; company: string };
let boss: Who, sam: Who, sue: Who, fay: Who, hana: Who, both: Who, beta: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  x = agents(db.pool, api);
  boss = await api.company("acme");
  beta = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
  sue = await api.person(boss, "sue", ["sales"]);
  fay = await api.person(boss, "fay", ["finance"]);
  hana = await api.person(boss, "hana", ["hr"]);
  both = await api.person(boss, "both", ["finance", "invoices"]);
});
afterAll(async () => db?.drop());
beforeEach(async () => {
  await db.pool.query(`UPDATE wf.ws_agent_jobs SET state = 'cancelled', masked_text = NULL, lease_until = NULL WHERE state IN ('queued', 'running', 'asked')`);
  await db.pool.query(`UPDATE wf.ws_questions SET state = 'expired' WHERE state = 'open'`);
  await db.pool.query(`UPDATE wf.ws_questions SET released_at = released_at - interval '2 days'`);
  await db.pool.query(`UPDATE wf.ws_agent_permissions SET withdrawn_at = now() WHERE withdrawn_at IS NULL`);
  await db.pool.query(`DELETE FROM wf.ws_question_limits`);
});

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const one = async (sql: string, args: unknown[] = []) => (await rows(sql, args))[0];
const m = (fn: string, w: Who, ...args: unknown[]) => api.member(fn, w.token, ...args) as Promise<any>;
const names = async (w: Who, dept: string) => ((await m("ws_file_list", w, dept, null, null)).files as Array<{ name: string }>).map((f) => f.name);
const inbox = async (w: Who, dept: string | null = null) => (await m("ws_inbox", w, dept)).items as Array<Record<string, any>>;
const suggestions = async (w: Who, dept: string | null = null) => (await m("ws_suggestions", w, dept)) as Array<Record<string, any>>;
const questions = async (w: Who) => (await m("ws_questions", w)) as { held: number; questions: Array<Record<string, any>> };
const allow = (dept: string, on = true, who: Who = boss) => m("ws_agent_permission_set", who, dept, "file_sorter", "file_place", on);
const job = async (id: string) => one(`SELECT * FROM wf.ws_agent_jobs WHERE item_id = $1`, [id]);
let n = 0;
const fileName = () => `doc${++n}.txt`;
/** A drop, its job claimed. */
async function running(w: Who, dept: string | null = "sales", text = "text") {
  const item = await x.drop(w.token, dept, fileName(), text);
  const j = (await x.claim())!;
  return { item, j };
}
/** A drop with a waiting suggestion. */
async function suggested(w: Who, target: string, dept: string | null = "sales", o: Parameters<typeof x.suggest>[2] = {}) {
  const r = await running(w, dept);
  const s = await x.suggest(r.j, target, o);
  return { ...r, s: s.suggestion, automatic: s.automatic };
}

describe("wf_agent can call its job functions and nothing else", () => {
  it("from the catalogue: exactly the wa_ functions, no table, sequence or column", async () => {
    const fns = await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND has_function_privilege('wf_agent', oid, 'EXECUTE') ORDER BY 1`);
    expect(fns.map((r) => r.proname)).toEqual(["wa_job_ask", "wa_job_claim", "wa_job_fail", "wa_job_suggest", "wa_job_text"]);
    const callable = await rows(`SELECT proname FROM pg_proc p WHERE pronamespace = 'wf'::regnamespace AND proname ~ '^wa_' AND EXISTS (
      SELECT 1 FROM unnest(ARRAY['wf_member', 'wf_human', 'wf_worker', 'wf_orchestrator', 'wf_verifier']) r WHERE has_function_privilege(r, p.oid, 'EXECUTE'))`);
    expect(callable).toEqual([]);
    expect(await rows(`SELECT c.relname FROM pg_class c CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p(priv)
      WHERE c.relnamespace = 'wf'::regnamespace AND c.relkind IN ('r', 'v', 'm', 'p') AND has_table_privilege('wf_agent', c.oid, p.priv)`)).toEqual([]);
    expect(await rows(`SELECT relname FROM pg_class c WHERE relnamespace = 'wf'::regnamespace AND CASE WHEN relkind = 'S' THEN has_sequence_privilege('wf_agent', c.oid, 'USAGE, SELECT, UPDATE') ELSE false END`)).toEqual([]);
    expect(await rows(`SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'wf'::regnamespace AND a.attacl::text LIKE '%wf_agent%'`)).toEqual([]);
    expect(await rows(`SELECT r.rolname FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.roleid JOIN pg_roles g ON g.oid = a.member WHERE g.rolname = 'wf_agent'`)).toEqual([]);
  });

  it("is really refused the keys, passwords, sessions, files, other jobs' tables and member functions", async () => {
    for (const t of ["ws_users", "ws_sessions", "ws_file_keys", "ws_blobs", "ws_files", "ws_inbox_items", "ws_agent_jobs", "audit_log"]) {
      expect(await asRole(db.pool, "wf_agent", (c) => code(c.query(`SELECT * FROM wf.${t}`))), t).toBe("42501");
    }
    for (const sql of [`SELECT wf.ws_me('x')`, `SELECT * FROM wf.ws_file_content('x', gen_random_uuid())`, `SELECT * FROM wf.ws_inbox_content('x', gen_random_uuid())`, `SELECT * FROM wf.ws_file_key('x')`, `SELECT wf.ws_login_lookup('acme', 'a@b.c')`]) {
      expect(await asRole(db.pool, "wf_agent", (c) => code(c.query(sql))), sql).toBe("42501");
    }
  });

  it("every job function needs the job's own fence and a live lease", async () => {
    const { j } = await running(sam);
    const wrong = { ...j, fence: j.fence + 1 };
    const attempts = (v: Record<string, any>) => [
      () => x.agent("wa_job_text", v.job, v.fence), () => x.suggest(v, "sales"), () => x.ask(v, ["sales"]), () => x.agent("wa_job_fail", v.job, v.fence),
    ];
    for (const call of [...attempts(wrong), ...attempts({ ...j, job: "00000000-0000-0000-0000-000000000000" })]) expect(await code(call())).toBe("WF182");
    await db.pool.query(`UPDATE wf.ws_agent_jobs SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1`, [j.job]);
    for (const call of attempts(j)) expect(await code(call())).toBe("WF182");
    expect((await one(`SELECT count(*)::int AS n FROM wf.ws_suggestions WHERE job_id = $1`, [j.job])).n).toBe(0);
  });
});

describe("the Inbox belongs to the person who added the file", () => {
  it("nobody else sees or touches it: a colleague, the company's admin, another company", async () => {
    const id = await x.drop(sam.token, "sales", fileName());
    for (const w of [sue, fay, boss, beta]) {
      expect((await inbox(w)).map((i) => i.id), w.email).not.toContain(id);
      for (const [fn, args] of [["ws_inbox_item", [id]], ["ws_inbox_place", [id, "sales", null]], ["ws_inbox_remove", [id]], ["ws_inbox_restore", [id]]] as const) {
        expect(await code(m(fn, w, ...args)), `${w.email} ${fn}`).toBe("WF151");
      }
      expect(await code(asRoleCommit(db.pool, "wf_member", (c) => c.query(`SELECT * FROM wf.ws_inbox_content($1, $2)`, [w.token, id])))).toBe("WF151");
    }
    expect((await inbox(sam)).map((i) => i.id)).toContain(id);
    expect((await inbox(sam, "sales")).map((i) => i.id)).toContain(id);
    expect(await names(sam, "sales")).not.toContain((await inbox(sam))[0]!.name);
  });

  it("can only be added to a department of mine; a home drop needs a department", async () => {
    expect(await code(x.drop(sam.token, "hr", "a.txt"))).toBe("WF151");
    const homeless = await api.person(boss, `none${++n}`, []);
    expect(await code(x.drop(homeless.token, null, "a.txt"))).toBe("WF160");
    const id = await x.drop(both.token, null, fileName());
    expect((await m("ws_inbox_item", both, id))).toMatchObject({ department: "finance", chosen: false });
  });

  it("I can file it myself, remove it and put it back; it is filed once only", async () => {
    const id = await x.drop(sam.token, "sales", "mine.txt");
    expect(await code(m("ws_inbox_place", sam, id, "hr", null))).toBe("WF151");
    expect(await code(m("ws_inbox_place", sam, id, "sales", "mine.pdf"))).toBe("WF163");
    await m("ws_inbox_remove", sam, id);
    expect(await code(m("ws_inbox_place", sam, id, "sales", null))).toBe("WF186");
    expect((await job(id)).state).toBe("cancelled");
    await m("ws_inbox_restore", sam, id);
    const file = await m("ws_inbox_place", sam, id, "sales", null);
    expect((await m("ws_file_history", sam, file, null)).changes[0]).toMatchObject({ action: "added", by: "sam" });
    for (const [fn, args] of [["ws_inbox_place", [id, "sales", null]], ["ws_inbox_remove", [id]], ["ws_inbox_restore", [id]]] as const) expect(await code(m(fn, sam, ...args)), fn).toBe("WF186");
    expect((await rows(`SELECT id FROM wf.ws_files WHERE blob_id = (SELECT blob_id FROM wf.ws_inbox_items WHERE id = $1)`, [id])).length).toBe(1);
  });
});

describe("jobs", () => {
  it("claim gives what the job needs; company, department and person come from it", async () => {
    const id = await x.drop(both.token, null, "home.txt", "masked words");
    const j = (await x.claim())!;
    expect(j).toMatchObject({ agent: "file_sorter", company: "acme", name: "home.txt", kind: "txt", holding: "finance", chosen: false, own: ["finance", "invoices"], answer: null });
    expect(j.departments).toHaveLength(13);
    expect(await x.agent("wa_job_text", j.job, j.fence)).toBe("masked words");
    expect(await x.claim("w2")).toBeNull();
    expect((await m("ws_agent_panel", both, "finance")).working).toBe(1);
    expect((await m("ws_agent_panel", fay, "finance")).working).toBe(0); // another person's home-page drop is not shown
    await x.drop(fay.token, "finance", fileName());
    expect((await m("ws_agent_panel", both, "finance")).working).toBe(2);
    expect(id).toBeTruthy();
  });

  it("two workers claiming at once get different jobs or nothing", async () => {
    await x.drop(sam.token, "sales", fileName());
    await x.drop(sam.token, "sales", fileName());
    const got = await Promise.all([x.claim("a"), x.claim("b"), x.claim("c"), x.claim("d")]);
    const ids = got.filter(Boolean).map((j) => j!.job);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  for (const step of ["claim", "read", "suggest", "ask"] as const) {
    it(`a worker that stops after "${step}": the effect happens exactly once`, async () => {
      const item = await x.drop(sam.token, "sales", fileName(), "words");
      const first = (await x.claim("dies", 0.2))!;
      if (step === "read") await x.agent("wa_job_text", first.job, first.fence);
      if (step === "suggest") await x.suggest(first, "sales");
      if (step === "ask") await x.ask(first, ["sales", "finance"]);
      await sleep(350);
      const second = await x.claim("next");
      if (step === "claim" || step === "read") {
        expect(second).toMatchObject({ job: first.job });
        expect(second!.fence).not.toBe(first.fence);
        await x.suggest(second!, "sales");
        expect(await code(x.suggest(first, "sales"))).toBe("WF182"); // the stopped one comes back too late
      } else {
        expect(second).toBeNull();
        expect(await code(x.suggest(first, "sales"))).toBe("WF182");
      }
      const made = await one(`SELECT (SELECT count(*)::int FROM wf.ws_suggestions WHERE item_id = $1) AS s, (SELECT count(*)::int FROM wf.ws_questions WHERE item_id = $1) AS q`, [item]);
      expect([made.s + made.q, (await job(item)).masked_text]).toEqual([1, null]);
    });
  }

  it("fails after three tries, keeps the file and drops the text", async () => {
    const item = await x.drop(sam.token, "sales", fileName(), "words");
    for (let i = 0; i < 3; i++) {
      const j = (await x.claim("w", 60))!;
      expect(await x.agent("wa_job_fail", j.job, j.fence)).toBe(i === 2 ? "failed" : "queued");
    }
    expect(await x.claim()).toBeNull();
    expect(await job(item)).toMatchObject({ state: "failed", masked_text: null });
    expect((await inbox(sam))[0]).toMatchObject({ id: item, job: "failed", state: "waiting" });
    const poison = await x.drop(sam.token, "sales", fileName(), "words");
    for (let i = 0; i < 3; i++) {
      await x.claim("crash", 0.05);
      await sleep(100);
    }
    expect(await x.claim()).toBeNull();
    expect(await job(poison)).toMatchObject({ state: "failed", masked_text: null });
  });

  it("does not read for a disabled person, and records what ran", async () => {
    const gone = await api.person(boss, `gone${++n}`, ["sales"]);
    const item = await x.drop(gone.token, "sales", fileName(), "words");
    await m("ws_disable_user", boss, gone.id);
    expect(await x.claim()).toBeNull();
    expect(await job(item)).toMatchObject({ state: "cancelled", masked_text: null });
    const r = await suggested(sam, "sales");
    expect(await job(r.item)).toMatchObject({ state: "done", version: "1", model: "rules", playbooks: {}, agent: "file_sorter" });
    expect(Number((await job(r.item)).cost_usd)).toBe(0);
  });

  it("the table itself refuses to keep text on a finished job", async () => {
    const { item } = await suggested(sam, "sales");
    expect(await code(db.pool.query(`UPDATE wf.ws_agent_jobs SET masked_text = 'x' WHERE item_id = $1`, [item]))).toBe("23514");
  });
});

describe("suggestions", () => {
  it("an own-department suggestion is accepted by the person, in their name, and nobody else", async () => {
    const { item, s } = await suggested(sam, "sales", "sales", { name: "Invoice 2026-11-03.txt" });
    expect(await names(sam, "sales")).not.toContain("Invoice 2026-11-03.txt");
    expect((await suggestions(sam))[0]).toMatchObject({ id: s, kind: "file_place", state: "waiting", to: "Sales", agent: "File Sorter" });
    for (const w of [sue, fay, boss, beta]) {
      expect((await suggestions(w)).map((r) => r.id)).not.toContain(s);
      for (const fn of ["ws_suggestion_accept", "ws_suggestion_decline", "ws_suggestion_undo"]) expect(await code(m(fn, w, s)), `${w.email} ${fn}`).toBe("WF151");
    }
    const done = await m("ws_suggestion_accept", sam, s);
    expect(done).toMatchObject({ state: "accepted", decidedBy: "sam" });
    expect((await m("ws_file_history", sam, done.file, null)).changes[0]).toMatchObject({ action: "sorted", by: "sam" });
    expect((await m("ws_inbox_item", sam, item)).state).toBe("placed");
    for (const fn of ["ws_suggestion_accept", "ws_suggestion_decline"]) expect(await code(m(fn, sam, s))).toBe("WF187");
  });

  it("another department's file is only ever a send by Courier, decided by the database", async () => {
    const { item, s } = await suggested(sam, "finance");
    expect((await one(`SELECT kind, department, target FROM wf.ws_suggestions WHERE id = $1`, [s]))).toEqual({ kind: "file_send_by_courier", department: "sales", target: "finance" });
    const done = await m("ws_suggestion_accept", sam, s);
    const parcel = await m("ws_parcel", sam, done.parcel);
    expect(parcel).toMatchObject({ status: "new", from: { slug: "sales" }, to: { slug: "finance" }, note: "Suggested by the File Sorter.", sender: "sam" });
    expect(await names(sam, "sales")).toContain(done.name);
    expect(await names(fay, "finance")).not.toContain(done.name);
    expect((await m("ws_inbox_item", sam, item)).state).toBe("placed");
    // A home drop by someone in two departments: either of them is "own".
    const home = await running(both, null);
    await x.suggest(home.j, "invoices");
    expect((await suggestions(both))[0]).toMatchObject({ kind: "file_place", to: "Invoices" });
    // Added on one department's page: the other one of mine is another department.
    const chosen = await running(both, "finance");
    await x.suggest(chosen.j, "invoices");
    expect((await suggestions(both))[0]).toMatchObject({ kind: "file_send_by_courier", from: "Finance", to: "Invoices" });
  });

  it("refuses a target of another company, a wrong ending, hostile names and long words", async () => {
    await db.pool.query(`INSERT INTO wf.ws_departments (company, slug, name, position) VALUES ('beta', 'secret_lab', 'Secret lab', 99) ON CONFLICT DO NOTHING`);
    const { j } = await running(sam);
    expect(await code(x.suggest(j, "secret_lab"))).toBe("WF151");
    expect(await code(x.suggest(j, "sales", { name: "a.pdf" }))).toBe("WF163");
    for (const name of ["../a.txt", "a/b.txt", "a\u202etxt.txt", "a\nb.txt", `${"a".repeat(300)}.txt`]) expect(await code(x.suggest(j, "sales", { name })), name).toBe("WF153");
    for (const why of ["", "a\nb", "a".repeat(401)]) expect(await code(x.suggest(j, "sales", { why }))).toBe("WF153");
    expect(await code(x.suggest(j, "sales", { missing: ["a".repeat(61)] }))).toBe("WF153");
    expect(await code(x.agent("wa_job_suggest", j.job, j.fence, "sales", j.name, "why", "certain", [], "1", "rules", 0))).toBe("23514");
    expect((await job((await inbox(sam))[0]!.id)).state).toBe("running");
  });

  it("is never two placings: two accepts, and accept against filing it myself", async () => {
    for (let i = 0; i < 4; i++) {
      const { item, s } = await suggested(sam, "sales");
      const r = await Promise.all([code(m("ws_suggestion_accept", sam, s)), code(i % 2 ? m("ws_suggestion_accept", sam, s) : m("ws_inbox_place", sam, item, "sales", null))]);
      expect(r.filter((c) => c === "no-error")).toHaveLength(1);
      expect((await rows(`SELECT id FROM wf.ws_files WHERE blob_id = (SELECT blob_id FROM wf.ws_inbox_items WHERE id = $1) AND state = 'active'`, [item])).length).toBe(1);
    }
  });

  it("if applying fails the file stays in the Inbox", async () => {
    const two = await api.person(boss, `two${++n}`, ["sales", "hr"]);
    const { item, s } = await suggested(two, "hr", null);
    await m("ws_set_departments", boss, two.id, ["sales"]);
    expect(await code(m("ws_suggestion_accept", two, s))).toBe("WF160");
    expect((await m("ws_inbox_item", two, item))).toMatchObject({ state: "waiting", suggestion: s });
  });

  it("can be undone: the file waits again, and its copy in the bin stays there", async () => {
    const { item, s } = await suggested(sam, "sales");
    const done = await m("ws_suggestion_accept", sam, s);
    await m("ws_suggestion_undo", sam, s);
    expect((await m("ws_inbox_item", sam, item)).state).toBe("waiting");
    expect((await m("ws_file_info", sam, done.file)).state).toBe("removed");
    expect((await suggestions(sam)).find((r) => r.id === s)!.state).toBe("undone");
    const removal = (await m("ws_file_history", sam, done.file, null)).changes[0].id;
    expect(await code(m("ws_file_undo", sam, removal))).toBe("WF185");
    expect(await code(m("ws_suggestion_undo", sam, s))).toBe("WF187");
    await m("ws_inbox_place", sam, item, "sales", null); // it can be filed again, once
  });

  it("cannot be undone once the file was changed", async () => {
    const { item, s } = await suggested(sam, "sales");
    const done = await m("ws_suggestion_accept", sam, s);
    await m("ws_file_rename", sam, done.file, "renamed.txt");
    expect(await code(m("ws_suggestion_undo", sam, s))).toBe("WF157");
    expect((await m("ws_inbox_item", sam, item)).state).toBe("placed");
  });

  it("undoing a send withdraws the parcel while it waits, and refuses once it is answered", async () => {
    const a = await suggested(sam, "finance");
    const sent = await m("ws_suggestion_accept", sam, a.s);
    await m("ws_suggestion_undo", sam, a.s);
    expect((await m("ws_parcel", sam, sent.parcel)).status).toBe("withdrawn");
    expect(await code(m("ws_parcel", fay, sent.parcel))).toBe("WF151");
    expect((await m("ws_inbox_item", sam, a.item)).state).toBe("waiting");
    for (const answer of ["ws_parcel_accept", "ws_parcel_return"]) {
      const b = await suggested(sam, "finance");
      const p = await m("ws_suggestion_accept", sam, b.s);
      await m(answer, fay, p.parcel, answer === "ws_parcel_accept" ? null : "no");
      expect(await code(m("ws_suggestion_undo", sam, b.s)), answer).toBe("WF173");
      expect((await m("ws_inbox_item", sam, b.item)).state).toBe("placed");
    }
  });

  it("can be declined; the file stays and can still be filed", async () => {
    const { item, s } = await suggested(sam, "sales");
    await m("ws_suggestion_decline", sam, s);
    expect((await m("ws_inbox_item", sam, item))).toMatchObject({ state: "waiting", suggestion: null });
    await m("ws_inbox_place", sam, item, "sales", null);
  });
});

describe("standing permission", () => {
  it("is off by default, only an admin switches it, and it is written in Changes", async () => {
    expect((await m("ws_agent_panel", sam, "sales")).filing).toBe(false);
    expect(await code(allow("sales", true, sam))).toBe("WF152");
    await allow("sales");
    expect(await code(allow("sales"))).toBe("WF158");
    expect((await m("ws_agent_panel", sam, "sales")).filing).toBe(true);
    await allow("sales", false);
    const ch = (await m("ws_list_changes", boss, null)).slice(0, 2);
    expect(ch.map((c: any) => [c.action, c.after.department, c.after.agent, c.undoable])).toEqual([["agent_permission_off", "sales", "File Sorter", false], ["agent_permission_on", "sales", "File Sorter", false]]);
    for (const [agent, kind] of [["file_sorter", "file_send_by_courier"], ["file_sorter", "delete"], ["other", "file_place"]]) {
      expect(await code(m("ws_agent_permission_set", boss, "sales", agent, kind, true)), kind).toBe("WF153");
    }
    expect(await code(db.pool.query(`INSERT INTO wf.ws_agent_permissions (company, department, agent, kind, granted_by) VALUES ('acme', 'sales', 'file_sorter', 'file_send_by_courier', $1)`, [boss.id]))).toBe("23514");
  });

  it("files a sure, complete file of my own department at once, in my name, with a notice and undo", async () => {
    await allow("sales");
    const r = await suggested(sam, "sales");
    expect(r.automatic).toBe(true);
    const s = (await suggestions(sam)).find((v) => v.id === r.s)!;
    expect(s).toMatchObject({ state: "done", automatic: true, decidedBy: null });
    expect((await m("ws_file_history", sam, s.file, null)).changes[0]).toMatchObject({ action: "sorted", by: "sam" });
    expect((await m("ws_my_notices", sam)).map((v: any) => v.kind)).toContain("agent_filed");
    await m("ws_suggestion_undo", sam, r.s);
    expect((await m("ws_inbox_item", sam, r.item)).state).toBe("waiting");
  });

  it("never covers unsure, something missing, another department, or another department's permission", async () => {
    await allow("sales");
    await allow("finance");
    const parcels = async () => (await one(`SELECT count(*)::int AS n FROM wf.ws_parcels`)).n;
    const sentBefore = await parcels();
    expect((await suggested(sam, "sales", "sales", { sure: false })).automatic).toBe(false);
    expect((await suggested(sam, "sales", "sales", { missing: ["a GST number"] })).automatic).toBe(false);
    expect((await suggested(sam, "finance")).automatic).toBe(false); // another department: never, permission or not
    await allow("invoices"); // even for a member of the receiving department who has its permission
    expect((await suggested(both, "invoices", "finance")).automatic).toBe(false);
    expect((await suggested(hana, "hr", "hr")).automatic).toBe(false);
    expect((await suggested(boss, "it", null)).automatic).toBe(false); // an admin who is not a member
    expect((await suggested(both, "finance", null)).automatic).toBe(true);
    expect(await parcels()).toBe(sentBefore); // nothing is ever sent without asking
  });

  it("withdrawn while the job runs: nothing is done without asking", async () => {
    await allow("sales");
    const { j } = await running(sam);
    await allow("sales", false);
    expect((await x.suggest(j, "sales")).automatic).toBe(false);
  });

  it("a withdrawal and a finishing job at the same moment: the job waits for it", async () => {
    await allow("sales");
    const { j } = await running(sam);
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SET LOCAL ROLE wf_member");
      await c.query("SELECT wf.ws_agent_permission_set($1, 'sales', 'file_sorter', 'file_place', false)", [boss.token]);
      const finishing = x.suggest(j, "sales");
      await sleep(200);
      await c.query("COMMIT");
      expect((await finishing).automatic).toBe(false);
    } finally {
      c.release();
    }
  });
});

describe("questions", () => {
  const askNew = async (w: Who, o: { usefulness?: number; content?: Buffer; dept?: string } = {}) => {
    const item = await x.drop(w.token, o.dept ?? "sales", "same.txt", "words", o.content ? { content: o.content } : {});
    const j = (await x.claim())!;
    const q = await x.ask(j, ["sales", "finance"], { usefulness: o.usefulness });
    return { item, j, q };
  };

  it("are seen by the person whose file it is, with their answers marked", async () => {
    const { q } = await askNew(sam);
    expect((await questions(sam)).questions[0]).toMatchObject({ id: q, file: "same.txt", options: [{ slug: "sales", name: "Sales", mine: true }, { slug: "finance", name: "Finance", mine: false }] });
    for (const w of [sue, boss, fay, beta]) {
      expect((await questions(w)).questions.map((v) => v.id)).not.toContain(q);
      for (const [fn, args] of [["ws_question_answer", [q, "sales"]], ["ws_question_later", [q]], ["ws_question_not_needed", [q]]] as const) expect(await code(m(fn, w, ...args)), fn).toBe("WF151");
    }
  });

  it("an answer goes back to the job; only one of the offered answers; once", async () => {
    const { item, q } = await askNew(sam);
    expect((await job(item)).state).toBe("asked");
    expect(await code(m("ws_question_answer", sam, q, "hr"))).toBe("WF153");
    await m("ws_question_answer", sam, q, "finance");
    expect(await code(m("ws_question_answer", sam, q, "sales"))).toBe("WF183");
    const again = (await x.claim())!;
    expect(again).toMatchObject({ answer: "finance" });
    expect(await x.agent("wa_job_text", again.job, again.fence)).toBeNull(); // the text is gone already
  });

  it("not now comes back tomorrow; not needed ends the job and keeps the file", async () => {
    const a = await askNew(sam);
    await m("ws_question_later", sam, a.q);
    expect((await questions(sam)).questions).toEqual([]);
    await db.pool.query(`UPDATE wf.ws_questions SET snoozed_until = now() - interval '1 second' WHERE id = $1`, [a.q]);
    expect((await questions(sam)).questions.map((v) => v.id)).toEqual([a.q]);
    await m("ws_question_not_needed", sam, a.q);
    expect((await job(a.item)).state).toBe("done");
    expect((await m("ws_inbox_item", sam, a.item))).toMatchObject({ state: "waiting", question: null });
  });

  it("the same question about the same content is asked once and answers both", async () => {
    const content = randomBytes(40);
    const a = await askNew(sam, { content });
    const b = await askNew(sam, { content });
    expect(b.q).toBe(a.q);
    const c = await askNew(sam);
    expect(c.q).not.toBe(a.q);
    await m("ws_question_answer", sam, a.q, "sales");
    expect([(await job(a.item)).state, (await job(b.item)).state, (await job(c.item)).state]).toEqual(["queued", "queued", "asked"]);
  });

  it("filing the file myself closes its question, not one shared with another file", async () => {
    const content = randomBytes(40);
    const a = await askNew(sam, { content });
    const b = await askNew(sam, { content });
    await m("ws_inbox_place", sam, a.item, "sales", null);
    expect((await questions(sam)).questions.map((v) => v.id)).toEqual([a.q]);
    await m("ws_inbox_remove", sam, b.item);
    expect((await questions(sam)).questions).toEqual([]);
  });

  it("at most the department's limit a day, also with jobs in parallel; the most useful first next day", async () => {
    await m("ws_question_limit_set", boss, "sales", 3);
    const jobs: Array<Record<string, any>> = [];
    for (let i = 0; i < 8; i++) await x.drop(sam.token, "sales", fileName(), "words", { content: randomBytes(40) });
    for (let i = 0; i < 8; i++) jobs.push((await x.claim())!);
    await Promise.all(jobs.map((j, i) => x.ask(j, ["sales"], { usefulness: i * 10 })));
    let v = await questions(sam);
    expect([v.questions.length, v.held]).toEqual([3, 5]);
    expect((await m("ws_agent_counts", sam)).questions).toBe(3);
    // Answering one does not make room today.
    await m("ws_question_not_needed", sam, v.questions[0]!.id);
    v = await questions(sam);
    expect([v.questions.length, v.held]).toEqual([2, 5]);
    await db.pool.query(`UPDATE wf.ws_questions SET released_at = released_at - interval '1 day'`);
    const held = (await rows(`SELECT id, usefulness FROM wf.ws_questions WHERE state = 'open' AND released_at IS NULL ORDER BY usefulness DESC`)).slice(0, 3);
    v = await questions(sam);
    expect(v.held).toBe(2);
    for (const h of held) expect(v.questions.map((q) => q.id)).toContain(h.id);
    expect(await code(m("ws_question_answer", sam, (await one(`SELECT id FROM wf.ws_questions WHERE state = 'open' AND released_at IS NULL LIMIT 1`)).id, "sales"))).toBe("WF183");
  });

  it("the limit is 10 unless an admin changes it, 0 to 100, and written in Changes", async () => {
    expect((await m("ws_agent_panel", sam, "sales")).questionLimit).toBe(10);
    expect(await code(m("ws_question_limit_set", sam, "sales", 5))).toBe("WF152");
    for (const bad of [-1, 101, null]) expect(await code(m("ws_question_limit_set", boss, "sales", bad))).toBe("WF153");
    await m("ws_question_limit_set", boss, "sales", 0);
    expect((await m("ws_list_changes", boss, null))[0]).toMatchObject({ action: "question_limit", before: { limit: 10 }, after: { limit: 0 } });
    const a = await askNew(sam, { content: randomBytes(40) });
    expect((await questions(sam))).toEqual({ held: 1, questions: [] });
    expect(a.q).toBeTruthy();
  });

  it("may not ask for a password, key or full card, account or ID number", async () => {
    const { j } = await running(sam);
    for (const text of ["What is the password?", "Send me the Pass-Word", "Which PIN opens it?", "What is the OTP?", "Paste the API key here", "Give the secret", "What is the card number?", "Your account no?", "Your A/C number?",
      "What is the Aadhaar?", "Enter PAN number", "Passport no?", "पासवर्ड क्या है?", "પાસવર્ડ શું છે?", "Is it 4111 1111 1111 1111?", "Is it for 501001234567?"]) {
      expect(await code(x.ask(j, ["sales"], { text })), text).toBe("WF184");
    }
    await x.ask(j, ["sales"], { text: "Is this a bank statement or an invoice without a GST number?" });
    expect(await code(x.ask(j, ["sales"]))).toBe("WF182");
    for (const options of [[], ["sales", "hr", "it", "legal"], ["nowhere"]]) {
      const r = await running(sam);
      expect(await code(x.ask(r.j, options)), String(options)).toBe("WF153");
    }
  });
});

describe("the Guide's search sees what the person sees", () => {
  const find = async (w: Who, ...words: string[]) => (await m("ws_guide_search", w, words)) as Record<string, Array<Record<string, any>>>;
  const all = (r: Record<string, unknown[]>) => Object.values(r).flat() as Array<{ title: string }>;

  it("never another department's files, parcels, suggestions, questions or Inbox files, not even a count", async () => {
    await files(api).add(fay.token, "finance", "zebra-finance.txt");
    await files(api).add(sam.token, "sales", "zebra-sales.txt");
    await m("ws_parcel_send_request", hana, "hr", "finance", "zebra request", "");
    await x.drop(sue.token, "sales", "zebra-inbox.txt");
    const r = await running(sue);
    await x.suggest(r.j, "sales", { name: "zebra-suggested.txt" });
    expect(all(await find(sam, "zebra")).map((v) => v.title)).toEqual(["zebra-sales.txt"]);
    expect((await find(sam, "zebra"))).toEqual({ files: expect.any(Array), parcels: [], suggestions: [], questions: [], inbox: [] });
    expect(all(await find(fay, "zebra")).map((v) => v.title).sort()).toEqual(["zebra request", "zebra-finance.txt"]);
    expect(all(await find(sue, "zebra")).map((v) => v.title).sort()).toEqual(["zebra-inbox.txt", "zebra-sales.txt", "zebra-suggested.txt"]);
    expect(all(await find(beta, "zebra"))).toEqual([]);
  });

  it("records an admin's look into a department they are not in; wildcards are just letters", async () => {
    const admin = await api.person(boss, `adm${++n}`, ["sales"], true);
    expect(all(await find(admin, "zebra-finance"))).toHaveLength(1);
    expect((await rows(`SELECT 1 FROM wf.ws_changes WHERE who = $1 AND action = 'viewed_department' AND after->>'department' = 'finance'`, [admin.id])).length).toBe(1);
    expect(all(await find(sam, "%", "__", "x".repeat(50)))).toEqual([]);
    expect(await find(sam)).toEqual({ files: [], parcels: [], suggestions: [], questions: [], inbox: [] });
  });
});

describe("a token that is not alive", () => {
  it("adds nothing and reads nothing", async () => {
    expect(await code(api.member("ws_suggestions", newHash(), null))).toBe("WF150");
  });
});

describe("news of a new file", () => {
  it("a file the Sorter files, asked or not, is told to the department's other people and the admin; an Inbox file is not", async () => {
    const news = async (w: Who) => ((await m("ws_my_notices", w)) as Array<{ kind: string; department: string; text: string }>).filter((k) => k.kind === "files_new" && k.department === "sales").map((k) => k.text);
    for (const w of [sam, sue, boss]) await m("ws_files_seen", w, "sales");
    const r = await suggested(sam, "sales");
    expect([await news(sue), await news(boss)]).toEqual([[], []]); // still only in sam's Inbox
    await m("ws_suggestion_accept", sam, r.s);
    expect([await news(sue), await news(boss), await news(sam)]).toEqual([["1 new file in Sales."], ["1 new file in Sales."], []]);
    await allow("sales");
    expect((await suggested(sam, "sales")).automatic).toBe(true);
    expect(await news(sue)).toEqual(["2 new files in Sales."]);
  });
});

describe("rollback", () => {
  it("0041 goes down and up again, keeping filed files", async () => {
    const before = (await one(`SELECT count(*)::int AS n FROM wf.ws_files`)).n;
    // Found by name: later migrations sit on top of it.
    const all = await loadMigrations(MIGRATIONS);
    await migrateDown(db.pool, MIGRATIONS, all.length - all.findIndex((m) => m.name === "workspace_agents"));
    expect((await one(`SELECT to_regclass('wf.ws_inbox_items') AS t`)).t).toBeNull();
    expect((await one(`SELECT count(*)::int AS n FROM wf.ws_files`)).n).toBe(before);
    expect((await one(`SELECT has_schema_privilege('wf_agent', 'wf', 'USAGE') AS u`)).u).toBe(false);
    await migrateUp(db.pool, MIGRATIONS);
    expect((await one(`SELECT has_schema_privilege('wf_agent', 'wf', 'USAGE') AS u`)).u).toBe(true);
  });
});
