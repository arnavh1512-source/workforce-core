import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holdAfterRestore } from "../../src/backup/hold.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { fetchOnce } from "../../src/workspace/messenger.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";
import { asRole, asRoleCommit, baseConfig, freshDb, migrateDownThrough, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { calls, files } from "./workspace-helpers.ts";
import pg from "pg";

/** Dash, the messenger: asking another department for a file (0062, ADR-0074). Made-up names only. */
let db: TestDb;
let api: ReturnType<typeof calls>;
let f: ReturnType<typeof files>;
let dash: pg.Pool;
type Who = { token: string; id: string; email: string; company: string };
let boss: Who, sam: Who, sue: Who, mia: Who, mo: Who, hana: Who, beta: Who;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  f = files(api);
  dash = new pg.Pool({ ...baseConfig(), database: db.name, max: 2, options: "-c role=wf_carrier" });
  dash.on("error", () => {}); // the database is dropped WITH (FORCE) at teardown
  boss = await api.company("acme");
  beta = await api.company("beta");
  sam = await api.person(boss, "sam", ["sales"]);
  sue = await api.person(boss, "sue", ["sales"]);
  mia = await api.person(boss, "mia", ["marketing"]);
  mo = await api.person(boss, "mo", ["marketing"]);
  hana = await api.person(boss, "hana", ["hr"]);
});
afterAll(async () => {
  await dash?.end();
  await db?.drop();
});

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const ask = (w: Who, what: string, to: string | null = "marketing", from = "sales") => api.member("ws_wanted_ask", w.token, from, to, what) as Promise<string>;
const mine = async (w: Who, dept = "sales") => (await api.member("ws_wanted_mine", w.token, dept)) as Array<Record<string, any>>;
const one = async (w: Who, id: string, dept = "sales") => (await mine(w, dept)).find((x) => x.id === id)!;
const incoming = async (w: Who, dept = "marketing") => (await api.member("ws_wanted_incoming", w.token, dept)) as { waiting: Array<Record<string, any>>; sent: Array<Record<string, any>> };
const waiting = async (w: Who, dept = "marketing") => (await incoming(w, dept)).waiting.map((x) => x.id as string);
const unplaced = async (w: Who) => ((await api.member("ws_wanted_unplaced", w.token)) as Array<{ id: string }>).map((x) => x.id);
const pool = async (w: Who, dept: string) => (await api.member("ws_wanted_files", w.token, dept)) as Array<Record<string, any>>;
const send = (w: Who, id: string, file: string) => api.member("ws_wanted_send", w.token, id, file) as Promise<{ sent: boolean }>;
const answer = (w: Who, id: string, how: "no" | "none", dept: string | null = "marketing", reason: string | null = how === "no" ? "Not for you" : null) => api.member("ws_wanted_answer", w.token, id, dept, how, reason);
const withdraw = (w: Who, id: string) => api.member("ws_wanted_withdraw", w.token, id);
const undo = (w: Who, id: string) => api.member("ws_wanted_undo", w.token, id);
const allow = (w: Who, file: string, yes = true) => api.member("ws_wanted_allow", w.token, file, yes);
/** Only Dash's: files that arrive are also counted as "new files". */
const notices = async (w: Who) => ((await api.member("ws_my_notices", w.token)) as Array<{ kind: string; text: string; department: string | null }>).filter((n) => n.kind !== "files_new");
const texts = async (w: Who) => (await notices(w)).map((n) => n.text);
const clearNotices = () => rows(`UPDATE wf.ws_notices SET dismissed_at = now() WHERE dismissed_at IS NULL`);
const names = async (w: Who, dept: string) => ((await api.member("ws_file_list", w.token, dept, null, null)).files as Array<{ name: string }>).map((x) => x.name);
const add = (w: Who, dept: string, name: string) => f.add(w.token, dept, name, 20);
/** Nothing left open, so one test's requests and files do not decide the next one's. */
const fresh = async () => {
  await rows(`UPDATE wf.ws_wanted SET state = 'withdrawn' WHERE state = 'open'`);
  await rows(`DELETE FROM wf.ws_wanted_open`);
  await rows(`UPDATE wf.ws_files SET state = 'removed' WHERE state = 'active'`);
  await clearNotices();
};

describe("asking", () => {
  it("is recorded for that person and department, and the other department's people are told, without words or names", async () => {
    await fresh();
    await add(mia, "marketing", "Secret launch logo.png");
    const id = await ask(sam, "the SECRETWORD logo please");
    expect(await mine(sam)).toMatchObject([{ id, to: "Marketing", what: "the SECRETWORD logo please", state: "open", byAgent: false, reason: null, file: null, parcel: null }]);
    expect(await mine(sue)).toEqual([]); // a colleague's requests are their own
    for (const w of [mia, mo]) expect(await notices(w)).toMatchObject([{ kind: "file_wanted", text: "Sales asked Marketing for a file. Open Marketing.", department: "marketing" }]);
    expect(await texts(sue)).toEqual([]);
    expect(await texts(hana)).toEqual([]);
    await ask(sam, "a second one");
    expect((await notices(mia)).length).toBe(1); // one waiting per person and department
    expect((await incoming(mia)).waiting).toMatchObject([{ id, from: "Sales", asker: "sam", what: "the SECRETWORD logo please", byAgent: false, around: false }, { what: "a second one" }]);
    const audit = JSON.stringify(await rows(`SELECT detail FROM wf.audit_log WHERE action LIKE 'workspace_wanted%'`));
    expect(audit).not.toMatch(/SECRETWORD|logo|sam@/);
  });

  it("tells the asker the same whether the other department has the file or not", async () => {
    await fresh();
    const withFile = await ask(sam, "salary sheet", "hr");
    await add(hana, "hr", "Salary sheet.xlsx");
    const again = await ask(sam, "salary sheet", "hr");
    const strip = (x: Record<string, any>) => ({ ...x, id: "", at: "" });
    expect(strip(await one(sam, again))).toEqual(strip(await one(sam, withFile)));
    expect(JSON.stringify(await mine(sam))).not.toContain("Salary sheet.xlsx");
    for (const fn of ["ws_wanted_incoming", "ws_wanted_files"]) expect(await code(api.member(fn, sam.token, "hr")), fn).toBe("WF151");
  });

  it("checks the department and the words", async () => {
    await fresh();
    for (const what of ["", "   ", null, "a".repeat(501), "rtl\u202E"]) expect(await code(ask(sam, what as string)), JSON.stringify(what)).toBe("WF153");
    expect(await code(ask(sam, "x", "sales"))).toBe("WF153");
    for (const to of ["nope", "outcome"]) expect(await code(ask(sam, "x", to))).toBe("WF151");
    expect(await code(ask(sam, "x", "marketing", "hr"))).toBe("WF151");
    expect(await code(ask(sam, "x", "marketing", "outcome"))).toBe("WF151");
    expect(await code(ask(beta, "x", "marketing", "nope"))).toBe("WF151");
    expect(await ask(sam, "a".repeat(500), "")).toBeTruthy(); // "" is "I do not know which"
  });

  it("allows 20 open requests for a department and 50 a day for a person", async () => {
    const co = await api.company("busy");
    const a = await api.person(co, "a", ["sales", "it"]);
    for (let i = 0; i < 20; i++) await ask(a, `file ${i}`);
    expect(await code(ask(a, "one more"))).toBe("WF313");
    for (const x of await mine(a)) await withdraw(a, x.id);
    for (let i = 0; i < 20; i++) await ask(a, `it ${i}`, "marketing", "it");
    await rows(`UPDATE wf.ws_wanted SET state = 'withdrawn' WHERE company = 'busy'`);
    for (let i = 0; i < 10; i++) await ask(a, `more ${i}`);
    expect(await code(ask(a, "the 51st"))).toBe("WF314");
  });
});

describe("who may see and answer", () => {
  it("only the asked department or an admin; others, other companies and disabled people are refused", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Logo.png");
    const hrFile = await add(hana, "hr", "Rules.pdf");
    const id = await ask(sam, "the logo");
    for (const w of [hana, sue, beta]) {
      for (const p of [() => send(w, id, file), () => answer(w, id, "none"), () => undo(w, id), () => withdraw(w, id)]) expect(await code(p())).toBe("WF151");
    }
    expect(await code(send(hana, id, hrFile))).toBe("WF151");
    expect(await code(send(sam, id, file))).toBe("WF151"); // not a file of Sales
    expect(await code(send(boss, id, hrFile))).toBe("WF153"); // an admin too sends only the asked department's
    expect(await code(answer(boss, id, "no", "hr"))).toBe("WF151");
    expect(await code(answer(mia, id, "no", null))).toBe("WF151");
    expect(await code(answer(mia, id, "no", "marketing", ""))).toBe("WF153");
    expect(await code(withdraw(mia, id))).toBe("WF151");
    await api.member("ws_disable_user", boss.token, mo.id);
    expect(await code(send(mo, id, file))).toBe("WF150");
    await api.member("ws_enable_user", boss.token, mo.id);
    mo.token = await api.signIn("acme", mo.email);
    await rows(`UPDATE wf.ws_companies SET disabled_at = now() WHERE project_id = 'acme'`);
    expect(await code(ask(sam, "x"))).toBe("WF150");
    await rows(`UPDATE wf.ws_companies SET disabled_at = NULL WHERE project_id = 'acme'`);
    expect((await one(sam, id)).state).toBe("open");
    expect(await names(sam, "sales")).toEqual([]);
  });

  it("the roles: members call ws_, the runner wr_, Dash wc_, and nobody reads the tables", async () => {
    const can = async (role: string) => (await rows(`SELECT proname FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '^(_ws|ws|wr|wc|workspace)_wanted' AND has_function_privilege($1, oid, 'EXECUTE') ORDER BY 1`, [role])).map((r) => r.proname);
    expect(await can("wf_member")).toEqual(["ws_wanted_allow", "ws_wanted_allowed", "ws_wanted_answer", "ws_wanted_ask", "ws_wanted_files", "ws_wanted_incoming", "ws_wanted_mine", "ws_wanted_send", "ws_wanted_undo", "ws_wanted_unplaced", "ws_wanted_withdraw"]);
    expect(await can("wf_runner")).toEqual(["wr_wanted_ask", "wr_wanted_can"]);
    expect(await can("wf_carrier")).toEqual(["wc_wanted_close", "wc_wanted_next", "wc_wanted_place"]);
    for (const role of ["wf_human", "wf_agent", "wf_worker", "wf_orchestrator", "wf_verifier"]) expect(await can(role), role).toEqual([]);
    expect(await rows(`SELECT 1 FROM pg_proc p WHERE p.pronamespace = 'wf'::regnamespace AND p.proname ~ '^(_ws|ws|wr|wc|workspace)_wanted' AND (p.proacl IS NULL OR p.proacl::text LIKE '%{=X/%' OR p.proacl::text LIKE '%,=X/%')`)).toEqual([]);
    for (const role of ["wf_member", "wf_runner", "wf_carrier"]) {
      for (const t of ["ws_wanted", "ws_wanted_targets", "ws_wanted_open", "ws_wanted_log"]) expect(await asRole(db.pool, role, (c) => code(c.query(`SELECT * FROM wf.${t}`))), `${role} ${t}`).toBe("42501");
    }
    await expect(db.pool.query(`UPDATE wf.ws_wanted_log SET action = 'x'`)).rejects.toMatchObject({ code: "WF159" });
  });
});

describe("the yes", () => {
  it("a copy arrives at once, both histories say so, the asker is told and can open it", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Company logo.png");
    const id = await ask(sam, "the logo");
    expect(await send(mia, id, file)).toEqual({ sent: true, from: "Sales" });
    const got = await one(sam, id);
    expect(got).toMatchObject({ state: "arrived", to: "Marketing", from: "Marketing" });
    expect(await names(sam, "sales")).toEqual(["Company logo.png"]);
    expect(await names(mia, "marketing")).toEqual(["Company logo.png"]);
    expect(await api.member("ws_file_info", sam.token, got.file)).toMatchObject({ department: "sales", name: "Company logo.png" });
    expect(await api.member("ws_parcel", sam.token, got.parcel)).toMatchObject({ status: "accepted", sender: "mia", decidedBy: "sam" });
    expect(await texts(sam)).toEqual(["The file you asked Marketing for has arrived in Sales."]);
    expect((await notices(sam))[0]!.department).toBe("sales");
    expect(await texts(mia)).toEqual([]); // nothing waits any more
    expect(await waiting(mia)).toEqual([]);
    expect((await incoming(mia)).sent).toMatchObject([{ id, name: "Company logo.png", asker: "sam", undo: true }]);
    expect(await code(send(mo, id, file))).toBe("WF315");
    expect(await code(answer(mo, id, "none"))).toBe("WF315");
    expect(await code(withdraw(sam, id))).toBe("WF315");
  });

  it("is undone by the sending department while the copy is as it arrived: the copy goes to the bin", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Banner.png");
    const id = await ask(sam, "banner");
    await send(mia, id, file);
    const copy = (await one(sam, id)).file;
    const parcel = (await one(sam, id)).parcel;
    for (const w of [sam, hana, beta]) expect(await code(undo(w, id))).toBe("WF151");
    await undo(mo, id);
    expect(await names(sam, "sales")).toEqual([]);
    expect((await one(sam, id))).toMatchObject({ state: "open", file: null, parcel: null });
    expect(await code(api.member("ws_parcel", sue.token, parcel))).not.toBe("no-error");
    const change = (await rows(`SELECT max(id) AS id FROM wf.ws_file_changes WHERE file_id = $1`, [copy]))[0].id;
    expect(await code(api.member("ws_file_undo", sam.token, Number(change)))).toBe("WF175");
    expect(await texts(sam)).toEqual(["Marketing took back the file it sent you. Open Sales."]);
    expect(await waiting(mia)).toEqual([id]);
    expect(await code(undo(mo, id))).toBe("WF318");

    await send(mia, id, file);
    await api.member("ws_file_rename", sam.token, (await one(sam, id)).file, "Ours.png");
    expect((await incoming(mia)).sent[0]!.undo).toBe(false);
    expect(await code(undo(mia, id))).toBe("WF318");
    expect(await names(sam, "sales")).toEqual(["Ours.png"]);
  });

  it("\"we do not have it\" and \"no\" reach the asker in those words", async () => {
    await fresh();
    const a = await ask(sam, "old logo"), b = await ask(sam, "new logo");
    await answer(mia, a, "none");
    await answer(mia, b, "no", "marketing", "  Ask again after Friday  ");
    expect(await one(sam, a)).toMatchObject({ state: "none", reason: null });
    expect(await one(sam, b)).toMatchObject({ state: "declined", reason: "Ask again after Friday" });
    expect(await texts(sam)).toEqual(["Marketing answered your request for a file. Open Sales."]);
    expect(await texts(mia)).toEqual([]);
  });

  it("can be withdrawn by the asker while open; then nothing waits", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Logo.png");
    const id = await ask(sam, "logo");
    await withdraw(sam, id);
    expect((await one(sam, id)).state).toBe("withdrawn");
    expect(await waiting(mia)).toEqual([]);
    expect(await texts(mia)).toEqual([]);
    expect(await code(send(mia, id, file))).toBe("WF315");
  });

  it("sends nothing to somebody who left the department or was disabled, and says why", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Logo.png");
    const lea = await api.person(boss, "lea", ["sales"]);
    const a = await ask(lea, "logo");
    await api.member("ws_set_departments", boss.token, lea.id, ["it"]);
    expect(await send(mia, a, file)).toEqual({ sent: false, from: "Sales" });
    const ned = await api.person(boss, "ned", ["sales"]);
    const b = await ask(ned, "logo");
    await api.member("ws_disable_user", boss.token, ned.id);
    expect(await send(mia, b, file)).toEqual({ sent: false, from: "Sales" });
    expect(await names(sam, "sales")).toEqual([]);
    expect(await rows(`SELECT state FROM wf.ws_wanted WHERE id = ANY ($1) ORDER BY asked_at`, [[a, b]])).toEqual([{ state: "gone" }, { state: "gone" }]);
  });

  it("is closed after 14 days without an answer, and the asker is told", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Logo.png");
    const id = await ask(sam, "logo");
    await rows(`UPDATE wf.ws_wanted SET open_since = now() - interval '14 days 1 minute' WHERE id = $1`, [id]);
    expect(await code(send(mia, id, file))).toBe("WF315");
    await fetchOnce(dash);
    expect((await one(sam, id)).state).toBe("expired");
    expect(await texts(sam)).toEqual(["Nobody answered your request for a file in 14 days, so it is closed. Open Sales."]);
    expect(await waiting(mia)).toEqual([]);
  });
});

describe("when the asker does not know which department", () => {
  it("goes to at most two departments with the best files; the asker sees neither names nor which", async () => {
    await fresh();
    await add(mia, "marketing", "Company logo.png");
    await add(hana, "hr", "Logo rules.pdf");
    await add(boss, "it", "Passwords.txt");
    const id = await ask(sam, "our logo", null);
    expect(await one(sam, id)).toMatchObject({ to: null, state: "open" });
    expect(await unplaced(boss)).toEqual([id]); // until Dash has looked
    await fetchOnce(dash);
    expect(await unplaced(boss)).toEqual([]);
    expect(await waiting(mia)).toEqual([id]);
    expect(await waiting(hana, "hr")).toEqual([id]);
    expect((await incoming(mia)).waiting[0]).toMatchObject({ around: true });
    expect(await texts(mia)).toEqual(["Sales asked Marketing for a file. Open Marketing."]);
    expect(await texts(boss)).toEqual([]);
    const seen = JSON.stringify([await one(sam, id), await notices(sam)]);
    expect(seen).not.toMatch(/Marketing|HR|Company logo|Logo rules/);
    await answer(hana, id, "no", "hr", "HR keeps its own");
    expect(await one(sam, id)).toMatchObject({ state: "open", reason: null }); // Marketing has not answered
    await answer(mia, id, "none");
    expect(await one(sam, id)).toMatchObject({ state: "declined", reason: "HR keeps its own", to: null, from: null });
    expect(await texts(sam)).toEqual(["Your request for a file was answered. Open Sales."]);
  });

  it("goes to the admins when no department has anything that fits, and an admin answers", async () => {
    await fresh();
    const id = await ask(sam, "the zebra survey", null);
    await fetchOnce(dash);
    expect(await texts(boss)).toEqual(["Sales asked for a file and no department was found for it. Open Files asked for."]);
    expect(await unplaced(boss)).toEqual([id]);
    expect(await code(unplaced(mia))).toBe("WF152");
    const file = await add(mia, "marketing", "Animals.pdf");
    expect(await code(send(mia, id, file))).toBe("WF151");
    expect(await send(boss, id, file)).toEqual({ sent: true, from: "Sales" });
    expect(await one(sam, id)).toMatchObject({ state: "arrived", from: "Marketing", to: null });
    expect(await texts(sam)).toEqual(["The file you asked Marketing for has arrived in Sales."]);
    const other = await ask(sam, "the yak survey", null);
    await answer(boss, other, "none", null);
    expect((await one(sam, other)).state).toBe("none");
  });
});

describe("without asking each time", () => {
  it("only an admin marks a file, never one of HR, Finance, Legal/Compliance or Invoices; it is written in Changes and can be undone", async () => {
    await fresh();
    const price = await add(sam, "sales", "Price list.pdf");
    expect(await code(allow(sam, price))).toBe("WF152");
    expect(await code(allow(beta, price))).toBe("WF151");
    for (const dept of ["hr", "finance", "legal", "invoices"]) {
      const id = await add(boss, dept, "Price list.pdf");
      expect(await code(allow(boss, id)), dept).toBe("WF317");
      expect(await api.member("ws_wanted_allowed", boss.token, id)).toEqual({ allowed: false, possible: false });
    }
    await allow(boss, price);
    expect(await code(allow(boss, price))).toBe("WF158");
    expect(await api.member("ws_wanted_allowed", boss.token, price)).toEqual({ allowed: true, possible: true });
    await allow(boss, price, false);
    expect(await api.member("ws_wanted_allowed", boss.token, price)).toEqual({ allowed: false, possible: true });
    const changes = (await api.member("ws_list_changes", boss.token, null)) as Array<{ action: string }>;
    expect(changes.slice(0, 2).map((c) => c.action)).toEqual(["wanted_closed", "wanted_open"]);
    // Moved, the mark goes: it was given for the file where it was.
    await allow(boss, price);
    await api.member("ws_file_move", boss.token, price, "marketing");
    expect(await api.member("ws_wanted_allowed", boss.token, price)).toEqual({ allowed: false, possible: true });
  });

  it("is sent at once when the request clearly means exactly that file, and both sides are told", async () => {
    await fresh();
    const logo = await add(mia, "marketing", "Company logo.png");
    await add(mia, "marketing", "Logo ideas secret.png"); // not marked: it must change nothing
    await allow(boss, logo);
    const id = await ask(sam, "our company logo");
    expect((await one(sam, id)).state).toBe("open");
    await fetchOnce(dash);
    expect((await one(sam, id)).state).toBe("arrived");
    expect(await names(sam, "sales")).toEqual(["Company logo.png"]);
    expect(await texts(sam)).toEqual(["The file you asked Marketing for has arrived in Sales."]);
    expect(await texts(mia)).toContain("Sales asked Marketing for a file, and one that goes without asking was sent. Open Marketing.");
    expect((await incoming(mia)).sent[0]).toMatchObject({ id, undo: true });
    await undo(mia, id);
    await fetchOnce(dash); // taken back: not sent again by itself
    expect((await one(sam, id)).state).toBe("open");
    // With no department named, too.
    const around = await ask(sue, "company logo", null);
    await fetchOnce(dash);
    expect((await one(sue, around)).state).toBe("arrived");
  });

  it("is not sent when two files fit about as well, the words fit badly, the file is marked but in the bin, or HR's", async () => {
    await fresh();
    const a = await add(mia, "marketing", "Logo blue.png"), b = await add(mia, "marketing", "Logo red.png");
    await allow(boss, a);
    await allow(boss, b);
    const two = await ask(sam, "logo");
    const badly = await ask(sam, "blue");
    const hr = await add(hana, "hr", "Holiday list.pdf");
    await rows(`INSERT INTO wf.ws_wanted_open (file_id, company, set_by) VALUES ($1, 'acme', $2)`, [hr, boss.id]); // even if a row said so
    const salary = await ask(sam, "holiday list", "hr");
    await fetchOnce(dash);
    for (const id of [two, badly, salary]) expect((await one(sam, id)).state).toBe("open");
    await api.member("ws_file_remove", mia.token, a);
    await api.member("ws_file_remove", mia.token, b);
    const gone = await ask(sam, "logo blue");
    await fetchOnce(dash);
    expect((await one(sam, gone)).state).toBe("open");
    // Even Dash cannot name a file that may not go.
    const c = await add(mia, "marketing", "Flyer.pdf");
    const flyer = await ask(sam, "flyer");
    await asRoleCommit(db.pool, "wf_carrier", (x) => x.query(`SELECT wf.wc_wanted_place($1, '{}', $2)`, [flyer, c]));
    await asRoleCommit(db.pool, "wf_carrier", (x) => x.query(`SELECT wf.wc_wanted_place($1, '{}', $2)`, [salary, hr]));
    for (const id of [flyer, salary]) expect((await one(sam, id)).state).toBe("open");
  });

  it("is taken back by a restore: an admin may have undone it since the backup", async () => {
    await fresh();
    const logo = await add(mia, "marketing", "Company logo.png");
    await allow(boss, logo);
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      const { held } = await holdAfterRestore(c, "2026-12-01T00:00:00.000Z", "test");
      expect(held.filter((h) => h.what.includes("without asking"))).toEqual([{ what: "file that went to other departments without asking, check that it still may", company: "acme", id: logo }]);
      expect((await c.query(`SELECT count(*)::int AS n FROM wf.ws_wanted_open`)).rows[0].n).toBe(0);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("waits while the company is stopped; asking and sending by hand go on", async () => {
    await fresh();
    const logo = await add(mia, "marketing", "Company logo.png");
    const other = await add(mia, "marketing", "Banner.png");
    await allow(boss, logo);
    await api.member("ws_stop", boss.token, "made-up reason");
    const id = await ask(sam, "company logo");
    const around = await ask(sam, "banner", null);
    await fetchOnce(dash);
    expect((await one(sam, id)).state).toBe("open");
    expect(await waiting(mia)).toEqual([id, around]);
    expect(await send(mia, around, other)).toEqual({ sent: true, from: "Sales" });
    await api.member("ws_start", boss.token, "made-up note");
    await fetchOnce(dash);
    expect((await one(sam, id)).state).toBe("arrived");
  });
});

describe("two at once", () => {
  /** Holds the company as a change does, starts both, lets go. */
  async function race(a: () => Promise<unknown>, b: () => Promise<unknown>): Promise<string[]> {
    const holder = await db.pool.connect();
    await holder.query("BEGIN");
    await holder.query(`SELECT 1 FROM wf.ws_companies WHERE project_id = 'acme' FOR NO KEY UPDATE`);
    const first = code(a());
    await sleep(100);
    const second = code(b());
    await sleep(100);
    await holder.query("COMMIT");
    holder.release();
    return Promise.all([first, second]);
  }

  it("two people answering: one wins and the other is told", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Logo.png");
    const id = await ask(sam, "logo");
    expect(await race(() => send(mia, id, file), () => send(mo, id, file))).toEqual(["no-error", "WF315"]);
    expect(await names(sam, "sales")).toEqual(["Logo.png"]);
    const again = await ask(sam, "logo");
    expect(await race(() => answer(mia, again, "none"), () => send(mo, again, file))).toEqual(["no-error", "WF315"]);
  });

  it("withdraw against send, and the file removed while sending", async () => {
    await fresh();
    const file = await add(mia, "marketing", "Logo.png");
    const a = await ask(sam, "logo");
    expect(await race(() => withdraw(sam, a), () => send(mia, a, file))).toEqual(["no-error", "WF315"]);
    const b = await ask(sam, "logo");
    expect(await race(() => send(mia, b, file), () => withdraw(sam, b))).toEqual(["no-error", "WF315"]);
    const c = await ask(sam, "logo");
    expect(await race(() => api.member("ws_file_remove", mo.token, file), () => send(mia, c, file))).toEqual(["no-error", "WF158"]);
    expect((await one(sam, c)).state).toBe("open");
    const other = await add(mia, "marketing", "Logo two.png");
    expect(await race(() => send(mia, c, other), () => api.member("ws_file_remove", mo.token, other))).toEqual(["no-error", "no-error"]);
    expect(await names(sam, "sales")).toContain("Logo two.png"); // what arrived stays
  });
});

describe("the migration", () => {
  it("rolls back with data in place and applies again", async () => {
    const d = await freshDb();
    try {
      const a = calls(d.pool);
      const co = await a.company("acme");
      const s = await a.person(co, "sam", ["sales"]);
      await a.person(co, "mia", ["marketing"]);
      await a.member("ws_wanted_ask", s.token, "sales", "marketing", "logo");
      await migrateDownThrough(d.pool, "messenger");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '^(_ws|ws|wr|wc|workspace)_wanted'`)).rows[0].n).toBe(0);
      await migrateUp(d.pool, MIGRATIONS);
      expect(await a.member("ws_wanted_mine", s.token, "sales")).toEqual([]);
      expect(await a.member("ws_wanted_ask", s.token, "sales", "marketing", "logo")).toBeTruthy();
    } finally {
      await d.drop();
    }
  });
});

describe("the department's agent asks in the asker's name", () => {
  let w: RunnerWorld;
  beforeAll(async () => {
    w = await runnerWorld();
    await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
  });
  afterAll(async () => w?.close());

  /** A scripted model: it asks as told, then answers. `offered` collects the tools it was given. */
  const agent = (wishes: Array<{ department: string | null; what: string }>, offered: string[][] = []) => (): ModelProvider => {
    const act: FakeBehavior = (t) => {
      if ("files" in t.input) return { submit: { size: "normal", why: "made up" } };
      if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
      if ("answer" in t.input) return { submit: { mistakes: [] } };
      if (t.turn === 0 && offered.at(-1)!.includes("request_file")) return { call: wishes.map((x) => ({ name: "request_file", input: x as never })) };
      return { submit: { kind: "delivered", title: "Banner", short: { answer: { text: "I need the logo to finish this.", cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } };
    };
    return { id: "scripted", live: false, generate: async (r, o) => (offered.push((r.tools ?? []).map((x) => x.name)), new FakeAgentProvider(act).generate(r, o)) };
  };
  async function world(id: string) {
    const boss = await w.company(id);
    await w.setKey(boss);
    const join = async (name: string, dept: string) => {
      const p = await w.api.person({ token: tokenHash(boss.token), company: boss.company }, name, [dept]);
      return w.session(boss.company, p.email);
    };
    return { boss, sam: await join("sam", "sales"), mia: await join("mia", "marketing") };
  }
  const run = (provider: () => ModelProvider) => w.runner({ realAi: true, providerWithKey: provider }).runOnce();
  const requests = (company: string) => w.rows<{ what: string; by_agent: boolean; chosen: string | null; asker: string }>(`SELECT what, by_agent, chosen, asker FROM wf.ws_wanted WHERE company = $1 ORDER BY asked_at`, [company]);

  it("records the request with the answer, says so in it, and the other department sees that the agent asked", async () => {
    const { sam, mia } = await world("msg-a");
    const ask = await w.store.askRole(sam.token, "sales", "Make a banner with our logo.");
    await run(agent([{ department: "marketing", what: "the company logo" }, { department: null, what: "a price list" }]));
    await w.carry();
    expect(await requests("msg-a")).toEqual([{ what: "the company logo", by_agent: true, chosen: "marketing", asker: sam.id }, { what: "a price list", by_agent: true, chosen: null, asker: sam.id }]);
    const r = await w.store.result(sam.token, (await w.line(sam, ask)).result!);
    expect(r.sections.find((x) => x.heading === "Asked for you")!.text).toBe("I asked Marketing for a file in your name; you will be told when it arrives.\nI asked around for a file in your name; you will be told when it arrives.");
    expect((await w.store.wantedIncoming(mia.token, "marketing")).waiting).toMatchObject([{ asker: "sam", byAgent: true, what: "the company logo" }]);
    expect(await w.store.wantedMine(sam.token, "sales")).toHaveLength(2);
  });

  it("does not have the tool for an admin's own request or for regular work", async () => {
    const { boss } = await world("msg-b");
    const offered: string[][] = [];
    await w.store.askRole(boss.token, "sales", "Make a banner.");
    await run(agent([{ department: "marketing", what: "logo" }], offered));
    expect(offered.flat()).toContain("list_files");
    expect(offered.flat()).not.toContain("request_file");
    expect(await requests("msg-b")).toEqual([]);
    await w.api.member("ws_schedule_set", tokenHash(boss.token), "sales", "Make a banner every week.", "week", 1);
    await w.rows(`SELECT wf.wc_schedules(now() + interval '8 days')`);
    offered.length = 0;
    await run(agent([{ department: "marketing", what: "logo" }], offered));
    expect(offered.flat()).not.toContain("request_file");
    expect(await requests("msg-b")).toEqual([]);
  });

  it("the answer arrives also when no more can be asked, and says so; a lost job asks nothing", async () => {
    const { sam } = await world("msg-c");
    for (let i = 0; i < 20; i++) await w.store.wantedAsk(sam.token, "sales", "marketing", `file ${i}`);
    const ask = await w.store.askRole(sam.token, "sales", "Make a banner.");
    await run(agent([{ department: "marketing", what: "logo" }]));
    await w.carry();
    const r = await w.store.result(sam.token, (await w.line(sam, ask)).result!);
    expect(r.sections.find((x) => x.heading === "Asked for you")!.text).toContain("could not be made");
    expect(await requests("msg-c")).toHaveLength(20);
    expect(await pgCode(w.pool.query(`SELECT wf.wr_wanted_ask(gen_random_uuid(), 1, 'marketing', 'x')`))).toBe("WF272");
    expect(await pgCode(w.pool.query(`SELECT wf.wr_wanted_can(gen_random_uuid(), 1)`))).toBe("WF272");
  });
});
