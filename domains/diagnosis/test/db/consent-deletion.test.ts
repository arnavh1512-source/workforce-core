import { HoneytokenGuard } from "../../../../src/core/honeytokens.ts";
import { MemoryEventSink } from "../../../../src/tools/gateway.ts";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp } from "../../../../src/db/migrate.ts";
import { ANTHROPIC_PRICES } from "../../../../src/providers/pricing.ts";
import { FakeAgentProvider } from "../../../../src/testing/fake-agents.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import type { Claim, Queue } from "../../../../src/queue/queue.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRole, asRoleCommit, freshDb, MIGRATIONS, pgCode, sleep, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { carefulTeam } from "../../src/fakes/agents.ts";
import { AS_OF, syntheticClient } from "../../src/fakes/clients.ts";
import { DiagnosisPipeline } from "../../src/pipeline.ts";
import { aiConsentProblems, importFile } from "../../src/store.ts";
import { ROLES, type Role } from "../../src/team/outputs.ts";

/** ADR-0041: consent, retention and deletion, against Postgres. Synthetic data only. */
let db: TestDb, q: Queue, n = 0;
beforeAll(async () => { db = await freshDb(); q = queueFor(db); });
afterAll(async () => db?.drop());

const GATE = "diagnosis_consent_recorded";
const TABLES = ["sources", "records", "results", "findings", "challenges", "verdicts", "reports", "consents"] as const;
const project = () => `cd-${++n}`;
const sqlState = async (p: Promise<unknown>) => { try { await p; return "no-error"; } catch (e) { const x = e as { sqlState?: string; code?: string }; return x.sqlState ?? x.code ?? String(e); } };
const human = async <T = any>(sql: string, args: unknown[] = []): Promise<T> => asRoleCommit(db.pool, "wf_human", async (c) => Object.values((await c.query(sql, args)).rows[0])[0] as T);
const worker = async (p: string): Promise<{ claim: Claim; services: TaskServices }> => { await objectiveFor(q, p, chainPlan([{ key: "t1" }])); return claimServices(q, p, `w-${p}`); };
type Terms = { storing?: boolean | null; ai?: boolean | null; days?: number | null; records?: number | null; reports?: number | null };
const grant = (p: string, t: Terms = {}) => {
  const v = { storing: true, ai: true, days: 30, records: 12, reports: 36, ...t };
  return human<string>(`SELECT wf.diag_consent_record($1, 'owner', 'Asha, owner', 'signed letter', $2, $3, $4, $5, $6)`, [p, v.storing, v.ai, v.days, v.records, v.reports]);
};
const withdraw = (p: string) => human(`SELECT wf.diag_consent_withdraw($1, 'owner', 'Asha, owner', 'phone call')`, [p]);
type Preview = { asOf: string; recordsMonths: number | null; reportsMonths: number | null; due: Record<string, number>; all: Record<string, number>; mark: string };
const preview = (p: string) => human<Preview>(`SELECT wf.diag_deletion_preview($1)`, [p]);
const retain = (p: string, v: Pick<Preview, "asOf" | "mark">, why = "period is over") => human<Record<string, number>>(`SELECT wf.diag_retention_run($1, 'owner', $2, $3, $4)`, [p, why, v.asOf, v.mark]);
const erase = (p: string, typed = p) => human<Record<string, number>>(`SELECT wf.diag_erase_client($1, 'owner', 'they asked', $2)`, [p, typed]);
const counts = async (p: string) => Object.fromEntries(await Promise.all(TABLES.map(async (t) => [t, (await db.pool.query(`SELECT count(*)::int AS n FROM wf.diag_${t} WHERE project_id = $1`, [p])).rows[0].n as number])));
const NONE = Object.fromEntries(TABLES.map((t) => [t, 0]));
const audits = async (p: string, action: string) => (await db.pool.query(`SELECT detail FROM wf.audit_log WHERE subject = $1 AND action = $2 ORDER BY id`, [p, action])).rows.map((r) => r.detail);
const src = () => ({ tool: "read_reviews", fileName: "reviews.csv", sha256: String(++n).padStart(64, "0"), bytes: 10, rowsRead: 2, errors: [], truncated: false });
const recs = (k: number) => Array.from({ length: k }, (_, i) => ({ type: "review" as const, data: { date: "2026-12-01", rating: 5, text: `r${i}` }, source: { file: "x", row: i + 2 } }));
const byPerson = (p: string) => human<{ records: number; consentProblems: string[] }>(`SELECT wf.diag_import_by_person($1, 'owner', $2, $3)`, [p, JSON.stringify(src()), JSON.stringify(recs(2).map((r) => ({ row: r.source.row, type: r.type, data: r.data })))]);
async function enforced(fn: () => Promise<void>): Promise<void> {
  await human(`SELECT wf.set_gate_mode($1, 'enforce', 'test')::text`, [GATE]);
  try { await fn(); } finally { await human(`SELECT wf.set_gate_mode($1, 'observe', 'test over')::text`, [GATE]); }
}
/** Rows as if stored at a given time (the tables stamp the time themselves, so this goes in as the table owner). */
async function oldFile(p: string, at: string, rows = 2): Promise<{ source: number; records: number[] }> {
  const source = Number((await db.pool.query(`INSERT INTO wf.diag_sources (project_id, tool, file_name, sha256, bytes, rows_read, imported_by, imported_at) VALUES ($1, 'read_reviews', 'r.csv', $2, 1, 1, 'test', $3) RETURNING id`, [p, String(++n).padStart(64, "0"), at])).rows[0].id);
  const r = await db.pool.query(`INSERT INTO wf.diag_records (project_id, source_id, row_no, type, data) SELECT $1, $2, g, 'review', '{"text":"x"}' FROM generate_series(1, $3::int) g RETURNING id`, [p, source, rows]);
  return { source, records: r.rows.map((x) => Number(x.id)) };
}
async function oldRun(p: string, at: string, reportAt: string | null = at): Promise<string> {
  const run = randomUUID();
  await db.pool.query(`INSERT INTO wf.diag_results (id, project_id, run_id, tool, content, created_at) VALUES ($1, $2, $3, 'compute_cash_runway', '{}', $4)`, [randomUUID(), p, run, at]);
  const f = (await db.pool.query(`INSERT INTO wf.diag_findings (project_id, run_id, author_role, content, trust, created_at) VALUES ($1, $2, 'analyst', '{}', 'untrusted', $3) RETURNING id`, [p, run, at])).rows[0].id;
  await db.pool.query(`INSERT INTO wf.diag_challenges (finding_id, project_id, by_role, outcome, content) VALUES ($1, $2, 'challenger', 'stands', '{}')`, [f, p]);
  await db.pool.query(`INSERT INTO wf.diag_verdicts (finding_id, project_id, by_role, verdict, level, reason) VALUES ($1, $2, 'verifier', 'confirmed', 'standard', 'ok')`, [f, p]);
  if (reportAt) await db.pool.query(`INSERT INTO wf.diag_reports (project_id, run_id, kind, version, content, trust, created_at) SELECT $1, $2, 'one_off', COALESCE(max(version), 0) + 1, '{}', 'untrusted', $3 FROM wf.diag_reports WHERE project_id = $1`, [p, run, reportAt]);
  return run;
}
const LONG_AGO = "2015-01-01T00:00:00Z", NOW = () => new Date().toISOString();

describe("consent", () => {
  it("is append-only history; the latest row is in force; nothing has a default", async () => {
    const p = project();
    expect(await sqlState(withdraw(p))).toBe("WF137"); // nothing to withdraw
    for (const missing of [{ storing: null }, { ai: null }, { days: null }, { records: null }, { reports: null }, { days: -1 }, { records: 0 }, { reports: 241 }]) expect(await sqlState(grant(p, missing)), JSON.stringify(missing)).toBe("WF137");
    for (const [who, by, how] of [["", "a", "b"], ["owner", " ", "b"], ["owner", "a", ""]]) expect(await sqlState(human(`SELECT wf.diag_consent_record($1, $2, $3, $4, true, true, 0, 1, 1)`, [p, who, by, how]))).toBe("WF137");
    await grant(p);
    await grant(p, { records: 6 });
    await withdraw(p);
    expect(await sqlState(withdraw(p))).toBe("WF137");
    const rows = (await db.pool.query(`SELECT action, keep_records_months AS m, recorded_by FROM wf.diag_consents WHERE project_id = $1 ORDER BY id`, [p])).rows;
    expect(rows).toEqual([{ action: "granted", m: 12, recorded_by: "owner" }, { action: "granted", m: 6, recorded_by: "owner" }, { action: "withdrawn", m: null, recorded_by: "owner" }]);
    for (const sql of [`UPDATE wf.diag_consents SET agreed_by = 'x' WHERE project_id = $1`, `DELETE FROM wf.diag_consents WHERE project_id = $1`]) expect(await sqlState(db.pool.query(sql, [p]))).toBe("WF131");
    // The audit log can never be erased, so who agreed and the evidence stay out of it.
    expect(JSON.stringify([...(await audits(p, "diagnosis_consent_granted")), ...(await audits(p, "diagnosis_consent_withdrawn"))])).not.toMatch(/Asha|letter|phone call/);
    expect(await audits(p, "diagnosis_consent_granted")).toHaveLength(2);
  });

  it("observe: both import paths work without consent, say why it is not covered, and are audited", async () => {
    const p = project(), w = await worker(p);
    expect((await db.pool.query(`SELECT mode FROM wf.gates WHERE id = $1`, [GATE])).rows).toEqual([{ mode: "observe" }]);
    expect(await importFile(w.services.domain!, src(), recs(2))).toMatchObject({ records: 2, consentProblems: ["no consent is recorded for this client"] });
    expect(await byPerson(p)).toMatchObject({ records: 2, consentProblems: ["no consent is recorded for this client"] });
    expect(await audits(p, "diagnosis_consent_observed")).toMatchObject([{ step: "import" }, { step: "import", by: "operator:owner" }]);
    await grant(p);
    expect(await byPerson(p)).toMatchObject({ records: 2, consentProblems: [] });
    expect(await audits(p, "diagnosis_consent_observed")).toHaveLength(2);
    await grant(p, { storing: false });
    expect((await byPerson(p)).consentProblems).toEqual(["the consent in force does not cover storing records"]);
    await withdraw(p);
    expect((await importFile(w.services.domain!, src(), recs(1))).consentProblems[0]).toMatch(/^consent was withdrawn on \d{4}-\d\d-\d\d$/);
  });

  it("enforce: both import paths are refused (WF136) with no consent, none for storing, or after withdrawal; nothing is stored", async () => {
    await enforced(async () => {
      const p = project(), w = await worker(p);
      const both = async () => [await sqlState(importFile(w.services.domain!, src(), recs(1))), await sqlState(byPerson(p))];
      expect(await both()).toEqual(["WF136", "WF136"]);
      await grant(p, { storing: false });
      expect(await both()).toEqual(["WF136", "WF136"]);
      expect((await counts(p)).sources).toBe(0);
      await grant(p);
      expect(await both()).toEqual(["no-error", "no-error"]);
      await withdraw(p);
      expect(await both()).toEqual(["WF136", "WF136"]);
      expect((await counts(p)).sources).toBe(2);
    });
  });

  it("a missing gate row counts as enforced", async () => {
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query("ALTER TABLE wf.gates DISABLE TRIGGER gates_guard");
      await c.query("DELETE FROM wf.gates WHERE id = $1", [GATE]);
      expect(await pgCode(c.query(`SELECT wf.diag_import_by_person('nobody', 'owner', $1, '[]')`, [JSON.stringify(src())]))).toBe("WF136");
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("AI reading: needs consent for it, enough provider retention, and a known model", async () => {
    const p = project(), d = (await worker(p)).services.domain!;
    expect(await aiConsentProblems(d, ["claude-haiku-5-5"])).toEqual(["no consent is recorded for this client"]);
    await grant(p, { days: 0 });
    expect(await aiConsentProblems(d, ["claude-sonnet-5-6", "claude-haiku-5-5"])).toEqual([]);
    expect(await aiConsentProblems(d, ["claude-opus-5-6"])).toEqual(["claude-opus-5-6: its provider keeps what it is sent for 30 days, and the consent allows 0"]);
    expect(await aiConsentProblems(d, ["mystery-1"])).toEqual([expect.stringMatching(/^mystery-1: .*not recorded/)]);
    expect(await aiConsentProblems(d, [])).toEqual(["no model was named"]);
    await grant(p, { days: 29 });
    expect(await aiConsentProblems(d, ["claude-opus-5-6"])).toHaveLength(1);
    await grant(p, { days: 30 });
    expect(await aiConsentProblems(d, ["claude-opus-5-6"])).toEqual([]);
    await grant(p, { ai: false });
    expect(await aiConsentProblems(d, ["claude-haiku-5-5"])).toEqual(["the consent in force does not cover an AI model reading the records"]);
    await enforced(async () => expect(await sqlState(aiConsentProblems(d, ["claude-haiku-5-5"]))).toBe("WF136"));
    // Every model that can be priced, so used, has a stated retention.
    const known = (await db.pool.query(`SELECT model FROM wf.diag_model_retention`)).rows.map((r) => r.model);
    expect(known).toEqual(expect.arrayContaining(ANTHROPIC_PRICES.map((x) => x.model)));
  });

  it("a run with a live provider: observed in the intake and the stored report; refused once enforced, before any model call", async () => {
    let calls = 0;
    // A fake that says it is live. No real provider is built.
    const run = async (p: string, services: TaskServices, live: boolean) => new DiagnosisPipeline({ honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), project: p, services, ownership: q, spend: q, owner: "w1", providerFor: (r) => { const f = new FakeAgentProvider(carefulTeam[r]()); return { id: "fake", live, generate: (x, o) => { calls++; return f.generate(x, o); } }; } })
      .run({ sector: "cafe", kind: "one_off", asOf: AS_OF, openingBalance: null, files: syntheticClient({ sector: "cafe", plants: [] }) });
    const p = project(), { services } = await worker(p);
    await grant(p, { ai: false });
    const out = await run(p, services, true);
    expect(out).toMatchObject({ status: "done", intake: { consent: ["the consent in force does not cover an AI model reading the records"] } });
    expect((await db.pool.query(`SELECT content->'intake'->'consent' AS c FROM wf.diag_reports WHERE project_id = $1`, [p])).rows[0].c).toHaveLength(1);
    expect(await audits(p, "diagnosis_consent_observed")).toMatchObject([{ step: "ai_reading" }]); // once per run
    const none = project(), w = await worker(none);
    expect(await run(none, w.services, false)).toMatchObject({ status: "done", intake: { consent: ["no consent is recorded for this client"] } });
    expect((await audits(none, "diagnosis_consent_observed")).every((x) => x.step === "import")).toBe(true); // fakes read nothing out
    await enforced(async () => {
      calls = 0;
      expect(await sqlState(run(p, services, true))).toBe("WF136");
      expect(calls).toBe(0);
      await grant(p);
      expect(await run(p, services, true)).toMatchObject({ status: "done", intake: { consent: [] } });
    });
  });

  it("the consent is checked against the models a run really uses, not the definitions' own", async () => {
    const p = project(), { services } = await worker(p);
    await grant(p, { days: 0 });
    const sonnet = { model: "claude-sonnet-5-6", tier: "medium" as const, justification: "comparison" };
    const run = (models?: Partial<Record<Role, typeof sonnet>>) => new DiagnosisPipeline({
      honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(),
      project: p, services, ownership: q, spend: q, owner: "w1",
      ...(models ? { models } : {}),
      providerFor: (r) => { const f = new FakeAgentProvider(carefulTeam[r]()); return { id: "fake", live: true, generate: (x, o) => f.generate(x, o) }; },
    }).run({ sector: "cafe", kind: "one_off", asOf: AS_OF, openingBalance: null, files: syntheticClient({ sector: "cafe", plants: [] }) });
    // Every judge moved to Sonnet for this run: nothing is kept, so a 0-day consent covers it.
    expect(await run(Object.fromEntries(ROLES.map((r) => [r, sonnet])))).toMatchObject({ status: "done", intake: { consent: [] } });
    // The definitions' own judges are on Opus, which a 0-day consent does not cover.
    const usual = await run();
    expect(usual).toMatchObject({ status: "done" });
    expect(usual.status === "done" && usual.intake.consent).toEqual([expect.stringMatching(/claude-opus-5-6: its provider keeps what it is sent for 30 days/)]);
  });
});

describe("who may do it", () => {
  it("no role but wf_human can record consent, look at or run a deletion; no role can touch the permits or the inner functions", async () => {
    const calls = [`wf.diag_consent_record('x','o','a','b',true,true,0,1,1)`, `wf.diag_consent_withdraw('x','o','a','b')`, `wf.diag_consent_status('x')`, `wf.diag_deletion_preview('x')`, `wf.diag_retention_run('x','o','r',now(),'m')`, `wf.diag_erase_client('x','o','r','x')`];
    const inner = [`wf._diag_purge('x', NULL, NULL)`, `wf._diag_deleted('x','erase','{}',NULL,'o','r')`, `wf._diag_idle('x')`, `wf._diag_lock('x', true)`, `wf._diag_consent_gate('x','import',NULL,'o')`];
    for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier"]) for (const f of [...calls, ...inner]) expect(await pgCode(asRole(db.pool, role, (c) => c.query(`SELECT ${f}`))), `${role} ${f}`).toBe("42501");
    for (const f of inner) expect(await pgCode(asRole(db.pool, "wf_human", (c) => c.query(`SELECT ${f}`))), f).toBe("42501");
    for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human"]) {
      for (const sql of [`SELECT * FROM wf.diag_delete_permits`, `INSERT INTO wf.diag_delete_permits VALUES ('x', pg_current_xact_id())`, `DELETE FROM wf.diag_records`, `INSERT INTO wf.diag_consents (project_id) VALUES ('x')`, `UPDATE wf.diag_model_retention SET days = 0`]) {
        expect(await pgCode(asRole(db.pool, role, (c) => c.query(sql))), `${role} ${sql}`).toBe("42501");
      }
    }
    const open = (await db.pool.query(`SELECT p.proname, r.role FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace CROSS JOIN unnest(ARRAY['wf_worker', 'wf_orchestrator', 'wf_verifier', 'wf_human']) AS r(role)
      WHERE n.nspname = 'wf' AND p.proname LIKE '%diag\\_%' AND p.prorettype <> 'trigger'::regtype AND has_function_privilege(r.role, p.oid, 'EXECUTE') ORDER BY 1, 2`)).rows;
    expect(open.filter((x) => x.role !== "wf_worker").map((x) => `${x.role} ${x.proname}`).sort()).toEqual(["consent_record", "consent_status", "consent_withdraw", "deletion_preview", "erase_client", "import_by_person", "retention_run"].map((f) => `wf_human diag_${f}`));
    expect(open.filter((x) => x.role === "wf_worker" && !x.proname.startsWith("d_diag_"))).toEqual([]);
    // The engine reaches only wf.d_* functions, and the one that is new only asks a question.
    const d = (await worker(project())).services.domain!;
    await expect(d.call("diag_erase_client", ["x", "o", "r", "x"])).rejects.toThrow(/not a domain function/);
  });

  it("who, why and a preview are required, and the client's id must be typed again exactly", async () => {
    const p = project();
    await grant(p, { records: 1, reports: 1 });
    await oldFile(p, LONG_AGO);
    const v = await preview(p);
    expect(await sqlState(retain(p, v, "  "))).toBe("WF137");
    expect(await sqlState(retain(p, v, "x".repeat(501)))).toBe("WF137");
    expect(await sqlState(human(`SELECT wf.diag_retention_run($1, '', 'why', $2, $3)`, [p, v.asOf, v.mark]))).toBe("WF137");
    expect(await sqlState(human(`SELECT wf.diag_retention_run($1, 'owner', 'why', NULL, NULL)`, [p]))).toBe("WF137");
    expect(await sqlState(retain(p, { ...v, mark: "0".repeat(32) }))).toBe("WF137");
    // A time in the future would make more fall due than has.
    expect(await sqlState(retain(p, { ...v, asOf: "2999-01-01T00:00:00Z" }))).toBe("WF137");
    for (const typed of ["", "other", p.toUpperCase(), `${p} `]) expect(await sqlState(erase(p, typed)), typed).toBe("WF137");
    expect(await sqlState(human(`SELECT wf.diag_erase_client($1, 'owner', 'why', NULL)`, [p]))).toBe("WF137");
    expect(await sqlState(human(`SELECT wf.diag_erase_client($1, 'owner', '', $1)`, [p]))).toBe("WF137");
    expect((await counts(p)).records).toBe(2);
  });
});

describe("retention", () => {
  it("deletes exactly what the preview shows, for this client only, and logs counts without content", async () => {
    const [a, b] = [project(), project()];
    for (const p of [a, b]) {
      await grant(p, { records: 12, reports: 36 });
      await oldFile(p, LONG_AGO, 3);
      await oldFile(p, NOW(), 2);
      await oldRun(p, LONG_AGO);
      await oldRun(p, NOW());
    }
    const before = [await counts(a), await counts(b)];
    const v = await preview(a);
    expect(v).toMatchObject({ recordsMonths: 12, reportsMonths: 36, all: before[0] });
    expect(v.due).toEqual({ sources: 1, records: 3, results: 1, findings: 1, challenges: 1, verdicts: 1, reports: 1, consents: 0 });
    expect(await counts(a)).toEqual(before[0]); // looking deletes nothing
    expect(await retain(a, v)).toEqual(v.due);
    const after = await counts(a);
    for (const t of TABLES) expect(after[t], t).toBe(before[0]![t]! - v.due[t]!);
    expect(await counts(b)).toEqual(before[1]);
    expect(await sqlState(retain(a, v))).toBe("WF137"); // the same preview cannot be used twice
    expect(await sqlState(retain(a, await preview(a)))).toBe("WF137"); // and nothing more is due
    const log = (await db.pool.query(`SELECT * FROM wf.diag_deletions WHERE project_id = $1`, [a])).rows;
    expect(log).toHaveLength(1);
    expect(log[0]).toMatchObject({ kind: "retention", counts: v.due, reason: "period is over", deleted_by: "owner" });
    expect(await audits(a, "diagnosis_deleted_retention")).toMatchObject([{ counts: v.due, operator: "owner" }]);
    for (const sql of [`UPDATE wf.diag_deletions SET reason = 'x'`, `DELETE FROM wf.diag_deletions`]) expect(await sqlState(db.pool.query(sql))).toBe("WF131");
  });

  it("boundary: due on the day and time the period ends, not a microsecond earlier; month ends are calendar months", async () => {
    const p = project();
    await grant(p, { records: 1, reports: 2 });
    await oldFile(p, "2026-01-31T10:00:00Z");
    const run = await oldRun(p, "2026-01-31T10:00:00Z", "2026-02-10T00:00:00Z"); // the report came later: the run ages from it
    const due = async (at: string) => { const r = (await db.pool.query(`SELECT cardinality(wf._diag_due_sources($1, $2)) AS s, wf._diag_due_runs($1, $2)::text[] AS r`, [p, at])).rows[0]; return [r.s, r.r]; };
    expect(await due("2026-02-28T09:59:59.999999Z")).toEqual([0, []]);
    expect(await due("2026-02-28T10:00:00Z")).toEqual([1, []]);
    expect(await due("2026-04-09T23:59:59.999999Z")).toEqual([1, []]);
    expect(await due("2026-04-10T00:00:00Z")).toEqual([1, [run]]);
  });

  it("no periods, no due date; after withdrawal the last agreed periods still count, and withdrawing deletes nothing", async () => {
    const p = project();
    await oldFile(p, LONG_AGO);
    expect(await preview(p)).toMatchObject({ recordsMonths: null, due: NONE });
    await grant(p, { records: 1 });
    await withdraw(p);
    expect((await counts(p)).records).toBe(2);
    const v = await preview(p);
    expect(v).toMatchObject({ recordsMonths: 1, due: { sources: 1, records: 2 } });
    // New terms after the preview: what was shown is no longer what is agreed.
    await grant(p, { records: 2 });
    expect(await sqlState(retain(p, v))).toBe("WF137");
    expect((await counts(p)).records).toBe(2);
  });

  it("records may go before the reports made from them: the report, its findings and results stay, and the log knows which records went", async () => {
    const p = project();
    await grant(p, { records: 1, reports: 240 });
    const f = await oldFile(p, LONG_AGO, 3);
    await oldRun(p, LONG_AGO);
    const kept = await oldFile(p, NOW(), 1);
    await retain(p, await preview(p));
    expect(await counts(p)).toMatchObject({ sources: 1, records: 1, results: 1, findings: 1, challenges: 1, verdicts: 1, reports: 1, consents: 1 });
    const gone = (await db.pool.query(`SELECT x.id::int FROM unnest($2::bigint[]) AS x(id) WHERE EXISTS (SELECT 1 FROM wf.diag_deletions d WHERE d.project_id = $1 AND d.record_ids @> x.id) ORDER BY 1`, [p, [...f.records, ...kept.records]])).rows.map((r) => r.id);
    expect(gone).toEqual(f.records);
  });
});

describe("erasing a client", () => {
  it("removes every Diagnosis row of that client, its consent too, and nothing of another's", async () => {
    const [a, b] = [project(), project()];
    for (const p of [a, b]) { await grant(p); await oldFile(p, NOW()); await oldRun(p, NOW()); }
    const before = await counts(b), all = (await preview(a)).all;
    expect(Object.values(all).every((x) => x > 0)).toBe(true);
    expect(await erase(a)).toEqual(all);
    expect(await counts(a)).toEqual(NONE);
    expect(await counts(b)).toEqual(before);
    expect((await db.pool.query(`SELECT kind, record_ids FROM wf.diag_deletions WHERE project_id = $1`, [a])).rows).toEqual([{ kind: "erase", record_ids: null }]);
    expect(await sqlState(erase(a))).toBe("WF137"); // nothing left
    // Every table that holds a client's Diagnosis rows is covered; a new one must be added to the purge.
    const tables = (await db.pool.query(`SELECT table_name FROM information_schema.columns WHERE table_schema = 'wf' AND table_name LIKE 'diag\\_%' AND column_name = 'project_id' ORDER BY 1`)).rows.map((r) => r.table_name);
    expect(tables).toEqual([...TABLES, "deletions", "delete_permits"].map((t) => `diag_${t}`).sort());
  });

  it("is refused while a run is owned or a task of the client is being worked on, as is a retention run", async () => {
    const p = project();
    await grant(p, { records: 1 });
    await oldFile(p, LONG_AGO);
    const fence = await q.ownClaim("diag_run", p, "run", "w1", 60);
    const v = await preview(p);
    expect([await sqlState(erase(p)), await sqlState(retain(p, v))]).toEqual(["WF138", "WF138"]);
    await q.ownRelease("diag_run", p, "run", "w1", fence!);
    const w = await worker(p);
    expect([await sqlState(erase(p)), await sqlState(retain(p, v))]).toEqual(["WF138", "WF138"]);
    expect((await counts(p)).records).toBe(2);
    await db.pool.query(`UPDATE wf.tasks SET status = 'FAILED', lease_owner = NULL, lease_expires_at = NULL, failure = '{"reason":"test"}' WHERE id = $1`, [w.claim.taskId]);
    expect(await erase(p)).toMatchObject({ records: 2 });
  });

  it("a run that starts during a deletion waits for it", async () => {
    const p = project();
    await grant(p); await oldFile(p, NOW());
    // This client has been run before, so its ownership row is already there.
    await q.ownRelease("diag_run", p, "run", "w0", (await q.ownClaim("diag_run", p, "run", "w0", 60))!);
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT wf.diag_erase_client($1, 'owner', 'why', $1)`, [p]);
      let got = false;
      const claim = q.ownClaim("diag_run", p, "run", "w9", 60).then((x) => { got = true; return x; });
      const imported = byPerson(p);
      await sleep(200);
      expect(got).toBe(false);
      expect((await counts(p)).sources).toBe(1); // nothing seen from outside until it is over, and no import slipped in
      await c.query("COMMIT");
      expect(await claim).not.toBeNull();
      await imported;
      expect((await counts(p)).sources).toBe(1); // the new import came after the erasure
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });

  it("a worker's import and an erasure at the same moment do not deadlock", async () => {
    const p = project();
    await grant(p); await oldFile(p, NOW());
    const w = await worker(p);
    const c = await db.pool.connect();
    try {
      // The import has its task's row and is about to take the client lock.
      await c.query("BEGIN");
      await c.query(`SELECT 1 FROM wf.tasks WHERE id = $1 FOR UPDATE`, [w.claim.taskId]);
      const erasing = sqlState(erase(p));
      await sleep(200);
      await c.query(`SELECT wf._diag_lock($1, false)`, [p]);
      await c.query("COMMIT");
      expect(await erasing).toBe("WF138");
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      c.release();
    }
  });

  it("an error midway undoes all of it", async () => {
    const p = project();
    await grant(p, { records: 1, reports: 1 }); await oldFile(p, LONG_AGO); await oldRun(p, LONG_AGO);
    const before = await counts(p), v = await preview(p);
    await db.pool.query(`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`);
    await db.pool.query(`CREATE TRIGGER zz_boom BEFORE DELETE ON wf.diag_sources FOR EACH ROW EXECUTE FUNCTION public.boom()`);
    try {
      expect(await sqlState(erase(p))).toBe("P0001");
      expect(await sqlState(retain(p, v))).toBe("P0001");
    } finally {
      await db.pool.query(`DROP TRIGGER zz_boom ON wf.diag_sources`);
    }
    // A trigger that quietly keeps a row: the count no longer matches, so nothing is deleted.
    await db.pool.query(`CREATE FUNCTION public.keep() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NULL; END $$`);
    await db.pool.query(`CREATE TRIGGER zz_keep BEFORE DELETE ON wf.diag_reports FOR EACH ROW EXECUTE FUNCTION public.keep()`);
    try {
      expect([await sqlState(erase(p)), await sqlState(retain(p, v))]).toEqual(["WF137", "WF137"]);
    } finally {
      await db.pool.query(`DROP TRIGGER zz_keep ON wf.diag_reports`);
    }
    expect(await counts(p)).toEqual(before);
    expect((await db.pool.query(`SELECT (SELECT count(*) FROM wf.diag_deletions WHERE project_id = $1)::int AS log, (SELECT count(*) FROM wf.diag_delete_permits)::int AS permits`, [p])).rows[0]).toEqual({ log: 0, permits: 0 });
  });
});

describe("append-only around a deletion", () => {
  const refusedEverywhere = async (c: Pick<PoolClient, "query">, p: string) => {
    for (const t of TABLES) {
      await c.query("SAVEPOINT s");
      expect(await pgCode(c.query(`UPDATE wf.diag_${t} SET project_id = 'x' WHERE project_id = $1`, [p])), `update ${t}`).toBe("WF131");
      await c.query("ROLLBACK TO s");
      expect(await pgCode(c.query(`DELETE FROM wf.diag_${t} WHERE project_id = $1`, [p])), `delete ${t}`).toBe("WF131");
      await c.query("ROLLBACK TO s");
    }
  };

  it("holds before and after a deletion, in the same transaction too, for the table owner", async () => {
    const [a, b] = [project(), project()];
    for (const p of [a, b]) { await grant(p, { records: 1, reports: 1 }); await oldFile(p, LONG_AGO); await oldRun(p, LONG_AGO); await oldFile(p, NOW()); await oldRun(p, NOW()); }
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await refusedEverywhere(c, a);
      const v = (await c.query(`SELECT wf.diag_deletion_preview($1) AS p`, [a])).rows[0].p;
      await c.query(`SELECT wf.diag_retention_run($1, 'owner', 'why', $2, $3)`, [a, v.asOf, v.mark]);
      await refusedEverywhere(c, a); // the permit is gone as soon as the function returns
      await refusedEverywhere(c, b);
      await c.query("COMMIT");
      await c.query("BEGIN");
      await refusedEverywhere(c, a);
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });

  it("a permit covers deletes of its one client in its one transaction: no update, no other client, no other session, no later transaction", async () => {
    const [a, b] = [project(), project()];
    for (const p of [a, b]) { await grant(p); await oldFile(p, NOW()); await oldRun(p, NOW()); }
    const [c, other] = [await db.pool.connect(), await db.pool.connect()];
    try {
      // As a deletion function midway: only the schema owner can write this row.
      await c.query("BEGIN");
      await c.query(`INSERT INTO wf.diag_delete_permits VALUES ($1, pg_current_xact_id())`, [a]);
      await other.query("BEGIN");
      await refusedEverywhere(other, a);
      await other.query("ROLLBACK");
      await refusedEverywhere(c, b);
      await c.query("SAVEPOINT u");
      expect(await pgCode(c.query(`UPDATE wf.diag_records SET row_no = 9 WHERE project_id = $1`, [a]))).toBe("WF131");
      await c.query("ROLLBACK TO u");
      expect((await c.query(`DELETE FROM wf.diag_records WHERE project_id = $1`, [a])).rowCount).toBe(2);
      await c.query("ROLLBACK TO u");
      // Not even the deletion functions can remove the log of deletions.
      await c.query(`INSERT INTO wf.diag_deletions (project_id, kind, counts, reason, deleted_by) VALUES ($1, 'erase', '{}', 'why', 'owner')`, [a]);
      await c.query("SAVEPOINT d");
      expect(await pgCode(c.query(`DELETE FROM wf.diag_deletions WHERE project_id = $1`, [a]))).toBe("WF131");
      await c.query("ROLLBACK TO d");
      await c.query("COMMIT"); // a permit left behind is worth nothing afterwards
      await c.query("BEGIN");
      await refusedEverywhere(c, a);
    } finally {
      await c.query("ROLLBACK").catch(() => {});
      await db.pool.query(`DELETE FROM wf.diag_delete_permits`);
      c.release(); other.release();
    }
  });
});

describe("migration", () => {
  it("goes down with data in place, restores the plain append-only rule and import, and comes up again", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      const all = await loadMigrations(MIGRATIONS);
      const mine = all.find((m) => m.name.includes("diag_consent_retention"))!.version;
      await migrateUp(d.pool, MIGRATIONS, mine);
      await d.pool.query(`SELECT wf.diag_consent_record('mig-a', 'owner', 'a', 'b', true, true, 0, 1, 1)`);
      const add = () => d.pool.query(`SELECT wf.diag_import_by_person('mig-a', 'owner', $1, $2) AS r`, [JSON.stringify(src()), JSON.stringify([{ row: 2, type: "review", data: {} }])]);
      await add();
      expect(await migrateDown(d.pool, MIGRATIONS, 1)).toEqual([mine]);
      expect((await add()).rows[0].r).toMatchObject({ records: 1, duplicate: false });
      expect((await add()).rows[0].r).not.toHaveProperty("consentProblems");
      expect(await pgCode(d.pool.query(`DELETE FROM wf.diag_records`))).toBe("WF131");
      expect((await d.pool.query(`SELECT count(*)::int AS n FROM wf.gates WHERE id = $1`, [GATE])).rows[0].n).toBe(0);
      expect(await migrateUp(d.pool, MIGRATIONS, mine)).toEqual([mine]);
      expect((await d.pool.query(`SELECT wf.diag_erase_client('mig-a', 'owner', 'why', 'mig-a') AS r`)).rows[0].r).toMatchObject({ sources: 3, records: 3 });
    } finally {
      await d.drop();
    }
  });
});
