import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";
import { PRACTICE } from "../../src/workspace/practice.ts";
import { freshDb, MIGRATIONS, migrateDownThrough } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";
import { calls, sha } from "./workspace-helpers.ts";

/** The tour, "Getting started" and practice tasks (0052, ADR-0061), against the real adapters and runner. */
let w: RunnerWorld;
beforeAll(async () => {
  process.env.WF_SALES_CONTACT_KEY = randomBytes(32).toString("hex"); // for this test only
  w = await runnerWorld();
});
afterAll(async () => w?.close());

type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const code = (p: Promise<unknown>) => p.then(() => "no error", (e: { code?: string }) => e.code);
const count = async (sql: string, args: unknown[] = []) => (await w.rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, args))[0]!.n;
async function person(boss: Who, name: string, departments: string[]) {
  const made = await w.api.person({ token: sha(boss.token), company: boss.company }, name, departments);
  return w.session(boss.company, made.email);
}
const WORKS = Object.keys(PRACTICE);

describe("practice", () => {
  it("in every department that works: no key, no files, stand-in, marked, carried, at no cost, and nothing of the company's is written", async () => {
    const boss = await w.company("prac");
    for (const slug of WORKS) await w.store.practiceStart(boss.token, slug);
    for (const slug of WORKS) expect((await w.store.outcome(boss.token, { department: slug })).asks[0]).toMatchObject({ practice: true, state: "asked", why: "queued" });
    let made = 0;
    // Real AI on changes nothing for practice.
    for (let n; (n = await w.runner({ realAi: false }).runOnce()); ) made += n;
    expect(made).toBe(4);
    for (let i = 0; i < 4; i++) await w.carry();
    const results = await w.results(boss);
    expect(results.map((r) => r.department).sort()).toEqual([...WORKS].sort());
    for (const r of results) {
      expect([r.department, r.practice, r.standIn, r.title.startsWith("Practice: "), r.kind]).toEqual([r.department, true, true, true, DEPARTMENTS[r.department]!.result]);
      expect((await w.store.result(boss.token, r.id)).answer).toMatch(/^Made-up data\./);
    }
    for (const table of ["diag_reports", "diag_records", "sales_leads", "sales_drafts", "project_documents"]) expect([table, await count(`wf.${table} WHERE project_id = 'prac'`)]).toEqual([table, 0]);
    expect(await count("wf.usage_records WHERE project_id = 'prac'")).toBe(0);
    expect(await count("wf.ws_files WHERE company = 'prac'")).toBe(0);
    // Nobody is told that practice arrived.
    expect((await w.store.myNotices(boss.token)).filter((n) => n.kind.startsWith("result"))).toEqual([]);
  });

  it("stays a stand-in with real AI switched on: the key is not opened", async () => {
    await w.db.pool.query(`UPDATE wf.gates SET mode = 'enforce' WHERE id = 'spend_caps'`);
    const boss = await w.company("prac-real");
    await w.setKey(boss);
    await w.store.practiceStart(boss.token, "reports");
    expect(await w.runner({ realAi: true, providerWithKey: () => { throw new Error("a provider was made"); } }).runOnce()).toBe(1);
    await w.carry();
    expect((await w.results(boss))[0]).toMatchObject({ practice: true, standIn: true });
  });

  it("is one per department, only where an agent works, only in my own departments", async () => {
    const boss = await w.company("prac-a");
    const other = await w.company("prac-b");
    const hana = await person(boss, "hana", ["hr", "finance"]);
    await w.store.practiceStart(hana.token, "finance");
    expect(await code(w.store.practiceStart(hana.token, "finance"))).toBe("WF291");
    expect(await code(w.store.practiceStart(boss.token, "finance"))).toBe("WF291");
    expect(await code(w.store.practiceStart(boss.token, "hr"))).toBe("WF290");
    for (const fn of ["practiceStart", "practiceRemove"] as const) {
      expect(await code(w.store[fn](hana.token, "sales"))).toBe(await code(w.store.department(hana.token, "sales")));
    }
    await w.store.practiceStart(other.token, "finance");
    expect((await w.store.tour(boss.token)).practice).toEqual([{ department: "finance", mine: true }]);
    await w.store.practiceStart(boss.token, "sales");
    // hana hears only about departments she may open.
    expect((await w.store.tour(hana.token)).practice).toEqual([{ department: "finance", mine: true }]);
    await w.store.practiceRemove(boss.token, "finance");
    expect(await count("wf.ws_asks WHERE company = 'prac-b' AND practice")).toBe(1);
  });

  it("is removed with one call by who started it or an admin, leaving real work alone", async () => {
    const boss = await w.company("rem");
    await w.setKey(boss);
    const sam = await person(boss, "sam", ["front_desk"]);
    const tia = await person(boss, "tia", ["front_desk"]);
    const real = await w.ask(boss, "front_desk", "made-up question");
    await w.choose(boss, "front_desk", [], "Business: Made Cafe\nKind: cafe\nAddress: 1 Made Road\nOpen: mon 09:00-18:00\nService: Tea | 20\nA person answers: Monday\nEmergency: call 112");
    await w.store.practiceStart(sam.token, "front_desk");
    while (await w.runner().runOnce());
    await w.carry();
    await w.carry();
    expect((await w.results(sam)).length).toBe(2);
    expect((await w.store.tour(tia.token)).practice).toEqual([{ department: "front_desk", mine: false }]);
    expect(await code(w.store.practiceRemove(tia.token, "front_desk"))).toBe("WF152");
    const practice = (await w.results(sam)).find((r) => r.practice)!;
    await w.store.resultNotRight(sam.token, practice.id, "made-up reason");
    await w.store.practiceRemove(sam.token, "front_desk");
    expect((await w.results(sam)).map((r) => r.practice)).toEqual([false]);
    expect(await code(w.store.result(sam.token, practice.id))).toBe("WF151");
    expect((await w.store.outcome(sam.token, {})).asks.map((a) => a.id)).toEqual([real]);
    expect(await count("wf.ws_results WHERE company = 'rem' AND removed_at IS NOT NULL AND title = '' AND answer = ''")).toBe(1);
    expect(await count("wf.ws_jobs WHERE company = 'rem' AND kind = 'front_desk'")).toBe(1);
    expect(await count("wf.ws_result_changes WHERE company = 'rem' AND note IS NOT NULL")).toBe(0);
    expect(await count("wf.ws_result_lessons WHERE company = 'rem'")).toBe(0);
    expect(await code(w.store.practiceRemove(sam.token, "front_desk"))).toBe("WF292");
    await w.store.practiceStart(sam.token, "front_desk"); // and it can be done again
    await w.store.practiceRemove(boss.token, "front_desk");
  });

  it("removed before or while it runs, nothing arrives", async () => {
    const boss = await w.company("gone");
    await w.store.practiceStart(boss.token, "sales");
    await w.store.practiceRemove(boss.token, "sales");
    expect(await w.runner().runOnce()).toBe(0);
    await w.store.practiceStart(boss.token, "sales");
    let removing: Promise<unknown> = Promise.resolve();
    await w.runner({ crash: (p) => { if (p === "finish") removing = w.store.practiceRemove(boss.token, "sales"); } }).runOnce();
    await removing;
    await w.carry();
    expect(await w.results(boss)).toEqual([]);
    expect(await count("wf.ws_asks WHERE company = 'gone'")).toBe(0);
  });

  it("is not saved, sent or asked about, and a stopped company's waits", async () => {
    const boss = await w.company("keep");
    await w.store.practiceStart(boss.token, "reports");
    await w.store.stopAgents(boss.token, "made-up");
    expect(await w.runner().runOnce()).toBe(0);
    expect((await w.store.outcome(boss.token, {})).asks[0]).toMatchObject({ why: "stopped" });
    await w.store.startAgents(boss.token, "");
    await w.runner().runOnce();
    await w.carry();
    const [r] = await w.results(boss);
    expect(await code(w.store.resultTaken(boss.token, r!.id, "saved"))).toBe("WF294");
    expect(await code(w.store.resultTaken(boss.token, r!.id, "sent"))).toBe("WF294");
    expect(await code(w.store.resultAsk(boss.token, r!.id, "why?"))).toBe("WF294");
    await w.store.resultAccept(boss.token, r!.id); // trying the buttons is the point
  });
});

describe("the tour and the first things", () => {
  it("starts for a new person, keeps where they are, and is each person's own", async () => {
    const boss = await w.company("tour");
    const sam = await person(boss, "sam", ["sales"]);
    expect(await w.store.tour(boss.token)).toMatchObject({ state: "active", step: "home", dismissed: false });
    expect((await w.store.tour(sam.token)).checklist).toBeNull();
    await w.store.tourSet(boss.token, "skipped", "ask");
    expect(await w.store.tour(boss.token)).toMatchObject({ state: "skipped", step: "ask" });
    expect(await w.store.tour(sam.token)).toMatchObject({ state: "active", step: "home" });
    expect(await code(w.store.tourSet(boss.token, "nonsense" as never, "home"))).toBe("WF293");
    expect(await code(w.store.tourSet(boss.token, "active", "nonsense"))).toBe("WF293");
    expect(await code(w.store.checklistDismiss(sam.token))).toBe("WF152");
  });

  it("ticks what is really done, for this company only", async () => {
    const boss = await w.company("list");
    const other = await w.company("list-b");
    const none = { people: false, key: false, files: false, task: false, decision: false };
    expect((await w.store.tour(boss.token)).checklist).toEqual(none);
    await person(other, "olga", ["sales"]);
    await w.setKey(other);
    await w.finance(other);
    await w.store.practiceStart(other.token, "reports");
    await w.runner().runOnce();
    await w.carry();
    await w.store.resultAccept(other.token, (await w.results(other))[0]!.id);
    expect((await w.store.tour(other.token)).checklist).toEqual({ people: true, key: true, files: true, task: true, decision: true });
    expect((await w.store.tour(boss.token)).checklist).toEqual(none);
    await w.store.checklistDismiss(boss.token);
    expect(await w.store.tour(boss.token)).toMatchObject({ dismissed: true, state: "active" });
    expect(await w.store.tour(other.token)).toMatchObject({ dismissed: false });
  });
});

describe("the migration", () => {
  it("does not show the tour to people who were already here, goes down with practice in it, and up again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS, 50);
      const api = calls(d.pool);
      const old = await api.company("old");
      await migrateUp(d.pool, MIGRATIONS);
      expect(await api.member("ws_tour", old.token)).toMatchObject({ state: "done" });
      const fresh = await api.person(old, "nia", ["sales"]);
      expect(await api.member("ws_tour", fresh.token)).toMatchObject({ state: "active" });
      await api.member("ws_practice_start", old.token, "sales");
      await migrateDownThrough(d.pool, "tour");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.ws_asks`)).rows[0].n).toBe(0);
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE proname ~ '^(_tr_|ws_tour|ws_practice_|ws_checklist_|workspace_practice_)'`)).rows[0].n).toBe(0);
      await migrateUp(d.pool, MIGRATIONS);
    } finally {
      await d.drop();
    }
  });
});
