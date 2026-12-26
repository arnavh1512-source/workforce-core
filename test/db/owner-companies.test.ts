import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { holdAfterRestore } from "../../src/backup/hold.ts";
import { fetchOnce } from "../../src/workspace/messenger.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { asRole, baseConfig, migrateDownThrough, MIGRATIONS, pgCode, sleep } from "./helpers.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { agents, newHash } from "./workspace-helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** The owner runs the companies (0067, ADR-0080): departments off and on, and counts only. Made-up names. */
let w: RunnerWorld;
let dash: pg.Pool;
beforeAll(async () => {
  w = await runnerWorld();
  await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
  dash = new pg.Pool({ ...baseConfig(), database: w.db.name, max: 2, options: "-c role=wf_carrier" });
});
afterAll(async () => { await dash?.end(); await w?.close(); });

type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const owner = (fn: string, ...args: unknown[]) => w.api.owner(fn, ...args);
const set = (company: string, department: string, on: boolean, reason = "Not needed now") =>
  owner("ws_owner_department_set", "owner", company, department, on, reason);
const off = (company: string, department: string) => set(company, department, false);
const on = (company: string, department: string) => set(company, department, true);
const n = async (sql: string, args: unknown[] = []) => Number((await w.rows(sql, args))[0]!.n);
const h = (who: Who) => tokenHash(who.token);
const slugs = async (who: Who) => (await w.store.me(who.token)).departments.map((d) => d.slug);
const notices = async (who: Who) => (await w.store.myNotices(who.token)).map((x) => x.text);

async function world(id: string) {
  const boss = await w.company(id);
  await w.setKey(boss);
  const join = async (name: string, departments: string[], admin = false) => {
    const p = await w.api.person({ token: tokenHash(boss.token), company: id }, name, departments, admin);
    return w.session(id, p.email);
  };
  return { id, boss, join, sam: await join("sam", ["sales"]), mia: await join("mia", ["marketing"]), fay: await join("fay", ["finance", "sales"]) };
}
const txt = (name: string) => [name, Buffer.from(`made up ${name}`)] as const;
const runAll = async () => {
  while (await w.runner().runOnce()) await w.carry();
  await w.carry();
};

describe("who may", () => {
  it("only the owner: member, runner, carrier and agent logins cannot call any of it", async () => {
    await world("who-a");
    const calls: Array<[string, unknown[]]> = [
      ["ws_owner_overview", []], ["ws_owner_company_work", ["who-a"]], ["ws_owner_department_set", ["owner", "who-a", "sales", false, "x"]],
      ["ws_owner_create_company_with", ["owner", "who-x", "X", "clinic", ["finance"], "a@who-x.test", "A", newHash(), false]],
    ];
    for (const role of ["wf_member", "wf_runner", "wf_carrier", "wf_agent", "wf_worker"]) {
      for (const [fn, args] of calls) {
        const code = await asRole(w.db.pool, role, (c) => pgCode(c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")})`, args)));
        expect([role, fn, code]).toEqual([role, fn, "42501"]);
      }
    }
    expect(await n(`SELECT count(*) AS n FROM wf.ws_departments WHERE off_at IS NOT NULL`)).toBe(0);
  });

  it("wants a reason, a real department, a change; Outcome stays; at least one stays on", async () => {
    await w.company("who-b");
    for (const reason of ["", "  ", "a".repeat(501), "two\nlines", null]) expect(await pgCode(set("who-b", "sales", false, reason as string))).toBe("WF153");
    expect(await pgCode(off("who-b", "nope"))).toBe("WF151");
    expect(await pgCode(off("no-company", "sales"))).toBe("WF151");
    expect(await pgCode(off("who-b", "outcome"))).toBe("WF258");
    expect(await pgCode(on("who-b", "sales"))).toBe("WF158");
    expect(await pgCode(owner("ws_owner_department_set", "", "who-b", "sales", false, "x"))).toBe("WF153");
    const all = (await w.rows(`SELECT slug FROM wf.ws_departments WHERE company = 'who-b' AND slug <> 'outcome' ORDER BY position`)).map((r) => r.slug as string);
    for (const d of all.slice(1)) await off("who-b", d);
    expect(await pgCode(off("who-b", all[0]!))).toBe("WF330");
    expect(await n(`SELECT count(*) AS n FROM wf.ws_departments WHERE company = 'who-b' AND off_at IS NULL`)).toBe(2);
  });

  it("is in the company's Changes and the admins' notices, and the audit log holds no words", async () => {
    const a = await world("who-c");
    await set("who-c", "legal", false, "SECRETREASON here");
    const change = (await w.store.listChanges(a.boss.token, null))[0]!;
    expect(change).toMatchObject({ action: "department_off", by: null, after: { department: "legal", reason: "SECRETREASON here" }, undoable: false });
    expect((await notices(a.boss)).join(" ")).toContain("Legal/Compliance is switched off");
    expect((await notices(a.boss)).join(" ")).toContain("SECRETREASON here");
    expect(await notices(a.sam)).toEqual([]);
    expect(JSON.stringify(await w.rows(`SELECT detail FROM wf.audit_log WHERE action LIKE 'workspace_department%'`))).not.toMatch(/SECRETREASON|legal/);
    await on("who-c", "legal");
    expect((await w.store.listChanges(a.boss.token, null))[0]).toMatchObject({ action: "department_on" });
  });
});

describe("a department that is off", () => {
  it("is gone from the menu and every file action, also by id typed by hand; its files come back", async () => {
    const a = await world("off-files");
    const id = await w.files.add(a.boss.token, "sales", ...txt("plan.txt"));
    const mine = await w.files.add(a.boss.token, "finance", ...txt("money.txt"));
    await w.files.add(a.boss.token, "sales", ...txt("other.txt"));
    await off("off-files", "sales");

    for (const who of [a.boss, a.sam, a.fay]) expect(await slugs(who)).not.toContain("sales");
    expect(await w.store.me(a.sam.token)).toMatchObject({ departments: [], offDepartments: [{ slug: "sales", name: "Sales", mine: true }] });
    expect((await w.store.me(a.fay.token)).departments.map((d) => d.slug)).toEqual(["finance"]);
    for (const who of [a.boss, a.sam]) {
      for (const f of [
        () => w.store.department(who.token, "sales"), () => w.store.dashboard(who.token, "sales"), () => w.files.list(who.token, "sales"),
        () => w.files.add(who.token, "sales", ...txt("new.txt")), () => w.files.open(who.token, id), () => w.store.courier(who.token, "sales", "inbox"),
        () => w.store.parcelTargets(who.token, "sales"), () => w.store.agentPanel(who.token, "sales"), () => w.store.tools(who.token, "sales"),
      ]) expect(await pgCode(f())).toBe("WF151");
    }
    for (const fn of ["ws_file_info", "ws_file_duplicate", "ws_file_history", "ws_file_remove"]) {
      expect([fn, await pgCode(w.api.member(fn, h(a.boss), id, ...(fn === "ws_file_history" ? [null] : [])))]).toEqual([fn, "WF151"]);
    }
    expect(await pgCode(w.api.member("ws_file_move", h(a.boss), mine, "sales"))).toBe("WF151");
    expect((await w.store.guideSearch(a.boss.token, ["plan", "money"]) as { files: unknown[] }).files).toHaveLength(1);
    expect((await w.store.parcelTargets(a.boss.token, "finance")).targets.map((t: { slug: string }) => t.slug)).not.toContain("sales");
    expect(await pgCode(w.store.sendFile(a.boss.token, mine, "sales", ""))).toBe("WF151");
    expect(await pgCode(w.store.sendRequest(a.boss.token, "finance", "sales", "A list", ""))).toBe("WF151");
    expect((await w.api.member("ws_business", h(a.boss))).filled).toEqual(["finance"]);
    expect((await w.store.listUsers(a.boss.token)).find((u) => u.id === a.sam.id)!.departments).toEqual([]);
    // Kept in the database, not deleted.
    expect(await n(`SELECT count(*) AS n FROM wf.ws_files WHERE company = 'off-files' AND department = 'sales' AND state = 'active'`)).toBe(2);
    expect(await n(`SELECT count(*) AS n FROM wf.ws_memberships WHERE company = 'off-files' AND department = 'sales'`)).toBe(2);

    await on("off-files", "sales");
    expect(await slugs(a.sam)).toEqual(["sales"]);
    expect((await w.files.list(a.sam.token, "sales")).files.map((f) => f.name).sort()).toEqual(["other.txt", "plan.txt"]);
    expect((await w.files.open(a.boss.token, id)).data.toString()).toBe("made up plan.txt");
  });

  it("is refused when people are invited or moved, and the membership kept while it is off", async () => {
    const a = await world("off-people");
    await off("off-people", "sales");
    expect(await pgCode(w.store.inviteUser(a.boss.token, "new@off-people.test", "New", ["sales"], false, "x".repeat(43)))).toBe("WF151");
    expect(await pgCode(w.store.setDepartments(a.boss.token, a.mia.id, ["sales"]))).toBe("WF151");
    // The form shows only what is on; saving it must not drop what is off.
    await w.store.setDepartments(a.boss.token, a.fay.id, ["finance", "hr"]);
    await on("off-people", "sales");
    expect((await slugs(a.fay)).sort()).toEqual(["finance", "hr", "sales"]);
  });

  it("cancels what waits, keeps results, and lets work under way finish with the department", async () => {
    const a = await world("off-work");
    const done = await w.ask(a.sam, "sales", "First piece of work");
    await runAll();
    const result = (await w.line(a.sam, done)).result!;
    expect(result).toBeTruthy();
    const running = await w.ask(a.sam, "sales", "Under way");
    await w.rows(`UPDATE wf.ws_jobs SET state = 'working', fence = 9000001, lease_until = clock_timestamp() + interval '5 minutes' WHERE ask_id = $1`, [running]);
    await w.rows(`UPDATE wf.ws_asks SET state = 'working', lease_until = clock_timestamp() + interval '5 minutes' WHERE id = $1`, [running]);
    const waiting = await w.ask(a.boss, "sales", "Still waiting");

    await off("off-work", "sales");
    expect((await w.rows(`SELECT state FROM wf.ws_asks WHERE id = $1`, [waiting]))[0]!.state).toBe("cancelled");
    expect((await w.rows(`SELECT state, reason FROM wf.ws_jobs WHERE ask_id = $1`, [waiting]))[0]).toEqual({ state: "failed", reason: "cancelled" });
    expect((await w.rows(`SELECT state FROM wf.ws_jobs WHERE ask_id = $1`, [running]))[0]!.state).toBe("working");
    for (const who of [a.sam, a.boss]) {
      expect(await pgCode(w.store.result(who.token, result))).toBe("WF151");
      expect(await pgCode(w.store.resultAccept(who.token, result))).toBe("WF151");
      expect(await pgCode(w.store.resultAsk(who.token, result, "why?"))).toBe("WF151");
      expect(await pgCode(w.store.askRole(who.token, "sales", "more"))).toBe("WF151");
      expect(await pgCode(w.api.member("ws_ask", h(who), "sales", "more"))).toBe("WF151");
      expect(await pgCode(w.store.askCancel(who.token, running))).toBe("WF151");
      expect(await pgCode(w.store.outcome(who.token, { department: "sales" }))).toBe("WF151");
      expect(await w.results(who)).toEqual([]);
      const page = await w.store.outcome(who.token, {});
      expect(page.asks).toEqual([]);
      expect(page.departments.map((d) => d.slug)).not.toContain("sales");
    }
    await on("off-work", "sales");
    expect((await w.results(a.sam)).map((r) => r.id)).toContain(result);
    expect((await w.store.outcome(a.sam.token, {})).asks.map((x) => x.id)).toContain(done);
  });

  it("is not taken up by the runner, and Ambrose reads none of its files", async () => {
    const a = await world("off-read");
    await w.files.add(a.boss.token, "sales", ...txt("sales-only.txt"));
    await w.files.add(a.boss.token, "finance", ...txt("finance-only.txt"));
    const held = await w.store.askAdvisor(a.boss.token, "What do we have?");
    await off("off-read", "sales");
    const job = (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v as { job: string; fence: number; scope: string };
    expect(job.scope).toBe("*");
    const names = (await w.pool.query(`SELECT name FROM wf.wr_files($1, $2)`, [job.job, job.fence])).rows.map((r) => r.name);
    expect(names).toEqual(["finance-only.txt"]);
    await w.rows(`UPDATE wf.ws_jobs SET state = 'failed', lease_until = NULL WHERE ask_id = $1`, [held]);
    await w.rows(`UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL WHERE id = $1`, [held]);
    await on("off-read", "sales");
    await w.store.askAdvisor(a.boss.token, "Again");
    const again = (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v as { job: string; fence: number };
    expect((await w.pool.query(`SELECT name FROM wf.wr_files($1, $2)`, [again.job, again.fence])).rows.map((r) => r.name).sort()).toEqual(["finance-only.txt", "sales-only.txt"]);
    await w.rows(`UPDATE wf.ws_jobs SET state = 'failed', lease_until = NULL WHERE id = $1`, [again.job]);
  });

  it("pauses regular work and it goes on when on again; with Reports off, Ambrose is off", async () => {
    const a = await world("off-regular");
    const weekly = await w.store.scheduleSet(a.boss.token, "sales", "The weekly list", "day", 1);
    await w.api.member("ws_schedule_set_advisor", h(a.boss), "The report", "day", 1);
    await off("off-regular", "sales");
    await off("off-regular", "reports");
    expect(await w.store.schedules(a.boss.token)).toEqual([]);
    expect(await pgCode(w.store.scheduleEnd(a.boss.token, weekly))).toBe("WF151");
    expect(await pgCode(w.store.scheduleSet(a.boss.token, "sales", "x", "day", 1))).toBe("WF151");
    expect(await pgCode(w.store.askAdvisor(a.boss.token, "x"))).toBe("WF151");
    expect(await pgCode(w.api.member("ws_schedule_set_advisor", h(a.boss), "x", "day", 1))).toBe("WF151");
    expect((await w.api.member("ws_advisor_schedules", h(a.boss))).schedules).toEqual([]);
    // 10 in the morning in India, two days on: a daily report never comes before 6, so "now + 36 hours" failed on afternoons.
    const later = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 + 2 * 86_400_000 + 4.5 * 3600_000).toISOString();
    const asked = () => n(`SELECT count(*) AS n FROM wf.ws_asks WHERE company = 'off-regular'`);
    await w.rows(`SELECT wf.wc_schedules($1::timestamptz)`, [later]);
    expect(await asked()).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM wf.ws_schedules WHERE company = 'off-regular' AND ended_at IS NULL`)).toBe(2);
    await on("off-regular", "sales");
    await on("off-regular", "reports");
    await w.rows(`SELECT wf.wc_schedules($1::timestamptz)`, [later]);
    expect(await asked()).toBe(2);
    await w.rows(`UPDATE wf.ws_schedules SET ended_at = clock_timestamp() WHERE company = 'off-regular'`);
    await w.rows(`UPDATE wf.ws_jobs SET state = 'failed' WHERE company = 'off-regular' AND state = 'waiting'`);
    await w.rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE company = 'off-regular' AND state = 'asked'`);
  });

  it("is gone from goals: not given, not listed, its task cancelled; the split does not propose it", async () => {
    const a = await world("off-goals");
    const goal = await w.store.goalCreate(a.boss.token, "Sell more before the festival", null, false);
    await w.store.goalGive(a.boss.token, goal, [{ department: "sales", task: "Plan." }, { department: "finance", task: "Budget." }]);
    const part = (await w.store.goal(a.boss.token, goal)).parts.find((p) => p.department === "sales")!;
    await off("off-goals", "sales");
    const g = await w.store.goal(a.boss.token, goal);
    expect(g.parts.map((p) => p.department)).toEqual(["finance"]);
    expect((await w.store.goals(a.boss.token))[0]).toMatchObject({ total: 1 });
    for (const f of [
      () => w.store.goalTasks(a.sam.token, "sales"), () => w.store.goalDone(a.sam.token, part.id, ""), () => w.store.goalTakeBack(a.boss.token, part.id),
      () => w.store.goalSendAgain(a.boss.token, part.id), () => w.store.goalAdd(a.boss.token, goal, "sales", "More."),
    ]) expect(await pgCode(f())).toBe("WF151");
    const second = await w.store.goalCreate(a.boss.token, "Another goal", null, true);
    const job = (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v as { job: string; fence: number; kind: string };
    // The finance task of the first goal waits too: take jobs until the split comes.
    let split = job;
    while (split && split.kind !== "goal_split") {
      await w.rows(`UPDATE wf.ws_jobs SET state = 'failed', lease_until = NULL WHERE id = $1`, [split.job]);
      split = (await w.pool.query(`SELECT wf.wr_claim('t', 60, false) AS v`)).rows[0].v;
    }
    const given = (await w.pool.query(`SELECT wf.wr_goal($1, $2) AS v`, [split.job, split.fence])).rows[0].v as { departments: Array<{ slug: string }> };
    expect(given.departments.map((d) => d.slug)).not.toContain("sales");
    await w.pool.query(`SELECT wf.wr_goal_split($1, $2, $3)`, [split.job, split.fence, JSON.stringify({ parts: [{ department: "sales", task: "x" }, { department: "finance", task: "y" }], left: "" })]);
    expect((await w.store.goal(a.boss.token, second)).proposal!.parts.map((p) => p.department)).toEqual(["finance"]);
    expect(await pgCode(w.store.goalGive(a.boss.token, second, [{ department: "sales", task: "x" }]))).toBe("WF151");
    await on("off-goals", "sales");
    expect((await w.store.goal(a.boss.token, goal)).parts.find((p) => p.department === "sales")).toMatchObject({ state: "stuck" });
  });

  it("is not asked for files, its files are not found or sent, and waiting requests are closed", async () => {
    const a = await world("off-wanted");
    const logo = await w.files.add(a.boss.token, "marketing", ...txt("logo.txt"));
    await w.api.member("ws_wanted_allow", h(a.boss), logo, true);
    const to = await w.store.wantedAsk(a.sam.token, "sales", "marketing", "the logo");
    const from = await w.store.wantedAsk(a.mia.token, "marketing", "sales", "the price list");
    await w.store.sendRequest(a.sam.token, "sales", "marketing", "A banner", "");
    await off("off-wanted", "marketing");
    const state = async (id: string) => (await w.rows(`SELECT state FROM wf.ws_wanted WHERE id = $1`, [id]))[0]!.state;
    expect([await state(to), await state(from)]).toEqual(["gone", "gone"]);
    expect(await n(`SELECT count(*) AS n FROM wf.ws_parcels WHERE company = 'off-wanted' AND kind = 'request' AND status = 'new'`)).toBe(0);
    expect(await pgCode(w.store.wantedAsk(a.sam.token, "sales", "marketing", "again"))).toBe("WF151");
    // "I do not know which": neither the department nor its files are offered to Dash.
    const around = await w.store.wantedAsk(a.sam.token, "sales", "", "logo");
    const next = (await dash.query(`SELECT wf.wc_wanted_next('{}') AS v`)).rows[0].v as { id: string; files: Array<{ department: string }> };
    expect(next.id).toBe(around);
    expect(next.files.map((f) => f.department)).not.toContain("marketing");
    await dash.query(`SELECT wf.wc_wanted_place($1, $2, $3)`, [around, ["marketing", "finance"], logo]);
    expect((await w.rows(`SELECT department FROM wf.ws_wanted_targets WHERE wanted_id = $1`, [around])).map((r) => r.department)).toEqual(["finance"]);
    expect(await state(around)).toBe("open");
    expect(await pgCode(w.store.wantedSend(a.boss.token, around, logo))).toBe("WF151");
    await fetchOnce(dash);
    await on("off-wanted", "marketing");
    expect((await w.files.list(a.boss.token, "marketing")).files.map((f) => f.id)).toEqual([logo]);
  });

  it("is not offered by the sorter: inbox, suggestions, questions", async () => {
    const a = await world("off-sort");
    const s = agents(w.db.pool, w.api);
    const boss = { token: h(a.boss), id: a.boss.id };
    const item = await s.drop(boss.token, null, "bill.txt", "a marketing bill");
    let job = (await s.claim())!;
    const suggestion = (await s.suggest(job, "marketing")).suggestion;
    const second = await s.drop(boss.token, "sales", "which.txt", "unclear");
    job = (await s.claim())!;
    const question = await s.ask(job, ["marketing", "finance"]);
    const third = await s.drop(boss.token, "marketing", "later.txt", "for marketing");
    await off("off-sort", "marketing");
    expect(await w.store.suggestions(a.boss.token)).toEqual([]);
    expect((await w.store.inboxItem(a.boss.token, item)).suggestion).toBeNull();
    for (const f of [() => w.store.acceptSuggestion(a.boss.token, suggestion), () => w.store.declineSuggestion(a.boss.token, suggestion)]) expect(await pgCode(f())).toBe("WF151");
    expect((await w.store.agentCounts(a.boss.token))).toMatchObject({ suggestions: 0 });
    const q = (await w.store.questions(a.boss.token)).questions[0]!;
    expect(q.options.map((o: { slug: string }) => o.slug)).toEqual(["finance"]);
    expect(await pgCode(w.store.answerQuestion(a.boss.token, question, "marketing"))).toBe("WF153");
    expect(await pgCode(w.store.inboxPlace(a.boss.token, item, "marketing", null))).toBe("WF151");
    expect(await pgCode(w.store.inbox(a.boss.token, "marketing"))).toBe("WF151");
    expect(await s.claim()).toBeNull(); // the file added in Marketing waits
    const fourth = await s.drop(boss.token, null, "more.txt", "more");
    job = (await s.claim())!;
    expect([job.departments.includes("marketing"), job.own.includes("marketing")]).toEqual([false, false]);
    expect(await pgCode(s.suggest(job, "marketing"))).toBe("WF151");
    expect(second && third && fourth).toBeTruthy();
    await s.suggest(job, "finance");
    await on("off-sort", "marketing");
    expect((await w.store.suggestions(a.boss.token)).map((x) => x.id)).toContain(suggestion);
    expect((await s.claim())!.name).toBe("later.txt");
  });

  it("pauses its connected tool, which goes on when on again", async () => {
    const a = await world("off-tool");
    await w.store.passwordConfirmed(a.boss.token, await w.store.myPasswordHash(a.boss.token), "tool_key", "", true);
    const sealed = await w.files.sealToolKey(a.boss.token, "shopify", "{}");
    const link = await w.store.toolSet(a.boss.token, "sales", "shopify", { shop: "a.test" }, sealed.version, sealed.nonce, sealed.content);
    await off("off-tool", "sales");
    const claim = async () => (await w.pool.query(`SELECT wf.wr_link_claim('t', 0.05) AS v`)).rows[0].v as { link: string } | null;
    expect(await claim()).toBeNull();
    for (const f of [() => w.store.toolRead(a.boss.token, link), () => w.store.toolRemove(a.boss.token, link), () => w.store.toolAllow(a.boss.token, link, false)]) {
      expect(await pgCode(f())).toBe("WF151");
    }
    await on("off-tool", "sales");
    expect((await w.store.tools(a.boss.token, "sales")).map((t) => t.id)).toEqual([link]);
    expect((await claim())?.link).toBe(link);
    await w.rows(`UPDATE wf.ws_links SET wanted_at = NULL, lease_until = NULL, fence = NULL WHERE id = $1`, [link]);
  });

  it("switching off while somebody is asking: nothing is left waiting", async () => {
    const a = await world("off-race");
    const c = await w.db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SET LOCAL ROLE wf_human`);
      await c.query(`SELECT wf.ws_owner_department_set('owner', 'off-race', 'sales', false, 'race')`);
      const asking = pgCode(w.store.askRole(a.sam.token, "sales", "at the same moment"));
      await sleep(300);
      await c.query("COMMIT");
      expect(await asking).toBe("WF151");
    } finally {
      c.release();
    }
    await on("off-race", "sales");
    // The other order: the request is made first, and switching off waits for it and cancels it.
    await Promise.allSettled([w.store.askRole(a.sam.token, "sales", "one"), off("off-race", "sales"), w.store.askRole(a.sam.token, "sales", "two")]);
    expect(await n(`SELECT count(*) AS n FROM wf.ws_asks WHERE company = 'off-race' AND department = 'sales' AND state = 'asked'`)).toBe(0);
  });

  it("stays off after a restore, and nothing of it starts", async () => {
    const a = await world("off-restore");
    await w.store.scheduleSet(a.boss.token, "sales", "Daily", "day", 1);
    await off("off-restore", "sales");
    const c = await w.db.pool.connect();
    try {
      await c.query("BEGIN");
      await holdAfterRestore(c, "2026-12-01T00:00:00.000Z", "test");
      expect((await c.query(`SELECT off_at IS NOT NULL AS off FROM wf.ws_departments WHERE company = 'off-restore' AND slug = 'sales'`)).rows[0].off).toBe(true);
      await c.query(`SELECT wf.wc_schedules(clock_timestamp() + interval '2 days')`);
      expect((await c.query(`SELECT count(*)::int AS n FROM wf.ws_asks WHERE company = 'off-restore' AND state = 'asked'`)).rows[0].n).toBe(0);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("what the owner sees", () => {
  it("makes a company with the chosen departments, the kind and the first admin, in one step", async () => {
    const invite = newHash();
    await owner("ws_owner_create_company_with", "owner", "new-co", "New Co", "clinic", ["finance", "front_desk"], "asha@new-co.test", "Asha", invite, false);
    expect((await w.rows(`SELECT slug FROM wf.ws_departments WHERE company = 'new-co' AND off_at IS NULL ORDER BY position`)).map((r) => r.slug)).toEqual(["finance", "front_desk", "outcome"]);
    expect((await w.rows(`SELECT kind FROM wf.ws_business_kinds WHERE company = 'new-co'`))[0]).toEqual({ kind: "clinic" });
    const boss = await w.api.accept(invite, "new-co", "asha@new-co.test");
    expect((await w.api.member("ws_me", boss.token)).departments.map((d: { slug: string }) => d.slug)).toEqual(["finance", "front_desk", "outcome"]);
    const make = (departments: string[], id = "new-two", email = "a@b.test") => owner("ws_owner_create_company_with", "owner", id, "Two", null, departments, email, "A", newHash(), false);
    expect(await pgCode(make([]))).toBe("WF330");
    expect(await pgCode(make(["outcome"]))).toBe("WF330");
    expect(await pgCode(make(["nope"]))).toBe("WF151");
    expect(await pgCode(make(["hr"], "new-co"))).toBe("WF154");
    expect(await pgCode(make(["hr"], "new-two", "not-an-email"))).toBe("WF153");
    expect(await n(`SELECT count(*) AS n FROM wf.ws_companies WHERE project_id = 'new-two'`)).toBe(0); // all or nothing
    await owner("ws_owner_create_company_with", "owner", "new-test", "Test", null, ["hr"], "t@new-test.test", "T", newHash(), true);
    expect(await owner("ws_owner_test_companies")).toContain("new-test");
  });

  it("gives counts and never a question, an answer, a file name, a person or an amount", async () => {
    const a = await world("see-co");
    await w.files.add(a.boss.token, "sales", ...txt("SECRETFILE.txt"));
    const first = await w.ask(a.sam, "sales", "SECRETQUESTION one");
    await runAll();
    await w.store.resultAccept(a.sam.token, (await w.line(a.sam, first)).result!);
    const failed = await w.ask(a.sam, "sales", "SECRETQUESTION two");
    await w.rows(`UPDATE wf.ws_jobs SET state = 'failed', reason = 'bad_file', finished_at = clock_timestamp() WHERE ask_id = $1`, [failed]);
    await w.rows(`UPDATE wf.ws_asks SET state = 'cancelled' WHERE id = $1`, [failed]);
    await w.ask(a.mia, "marketing", "SECRETQUESTION three");
    await w.store.scheduleSet(a.boss.token, "sales", "SECRETQUESTION regular", "week", 1);
    const goal = await w.store.goalCreate(a.boss.token, "SECRETGOAL", null, false);
    await w.store.goalGive(a.boss.token, goal, [{ department: "finance", task: "SECRETTASK" }]);
    await w.store.wantedAsk(a.sam.token, "sales", "marketing", "SECRETWANTED");

    await w.store.sendFeedback(a.sam.token, 4, "files", "SECRETFEEDBACK about files");
    const work = await owner("ws_owner_company_work", "see-co");
    const dep = (slug: string) => work.departments.find((d: { slug: string }) => d.slug === slug);
    expect(dep("sales")).toMatchObject({ on: true, asked: 2, finished: 1, failed: 1, reasons: { bad_file: 1 }, waiting: 0, accepted: 1, changed: 0, notRight: 0, regular: 1, goalsOpen: 0, goalsDone: 0, filesAsked: 1, filesAskedOfIt: 0 });
    expect(dep("sales").averageSeconds).toBeGreaterThanOrEqual(0);
    expect(dep("marketing")).toMatchObject({ asked: 1, waiting: 1, filesAskedOfIt: 1 });
    expect(dep("finance")).toMatchObject({ goalsOpen: 1 });
    expect(work.weeks.reduce((s: number, x: { asked: number }) => s + x.asked, 0)).toBe(4);
    expect(work.weeks.length).toBeGreaterThanOrEqual(5);

    const all = await owner("ws_owner_overview");
    const row = all.find((c: { id: string }) => c.id === "see-co");
    expect(row).toMatchObject({ name: "Company see-co", disabled: false, active: 4, admins: 1, aiKey: "untested", percent: 0, help: 0, feedback: 1, work: { asked: 4, finished: 1, failed: 1, waiting: 2 } });
    expect(row.departments).toContain("Sales");
    expect(row.departments).not.toContain("Outcome");
    expect(row.lastUsed).toBeTruthy();
    for (const out of [work, row]) expect(JSON.stringify(out)).not.toMatch(/SECRET|sam@|mia|boss@|cost|micro|usd/i);
    await off("see-co", "marketing");
    expect((await owner("ws_owner_overview")).find((c: { id: string }) => c.id === "see-co").departments).not.toContain("Marketing");
    expect((await owner("ws_owner_company_work", "see-co")).departments.find((d: { slug: string }) => d.slug === "marketing")).toMatchObject({ on: false, asked: 1 });
    expect((await owner("ws_owner_companies")).find((c: { id: string }) => c.id === "see-co").departments).toBe(13);
    expect(await pgCode(owner("ws_owner_company_work", "none"))).toBe("WF151");
  });

  it("can be taken out again, and put back", async () => {
    await migrateDownThrough(w.db.pool, "owner_companies");
    expect(await n(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'wf' AND table_name = 'ws_departments' AND column_name = 'off_at'`)).toBe(0);
    expect(await n(`SELECT count(*) AS n FROM pg_proc WHERE proname IN ('ws_owner_overview', '_ws_off')`)).toBe(0);
    await migrateUp(w.db.pool, MIGRATIONS);
    expect((await owner("ws_owner_overview")).length).toBeGreaterThan(0);
  });
});
