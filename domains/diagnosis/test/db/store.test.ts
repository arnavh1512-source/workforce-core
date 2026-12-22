import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import type { NewRecord } from "../../src/records.ts";
import { addChallenge, addFinding, addReport, addResult, addVerdict, importFile, listFindings, listSources, loadRecords, type Domain } from "../../src/store.ts";

/** Diagnosis batch 2 (ADR-0036): the store, its rules and client isolation. */
let db: TestDb, a: Domain, b: Domain;
const code = async (p: Promise<unknown>) => { try { await p; return "no-error"; } catch (e) { const x = e as { sqlState?: string; code?: string }; return x.sqlState ?? x.code ?? "?"; } };
beforeAll(async () => {
  db = await freshDb();
  const q = queueFor(db);
  for (const p of ["diag-a", "diag-b"]) await objectiveFor(q, p, chainPlan([{ key: "t1" }]));
  a = (await claimServices(q, "diag-a", "w-a")).services.domain!;
  b = (await claimServices(q, "diag-b", "w-b")).services.domain!;
});
afterAll(async () => db?.drop());

const src = (n: number) => ({ tool: "read_reviews", fileName: `reviews-${n}.csv`, sha256: String(n).padStart(64, "0"), bytes: 10, rowsRead: 2, errors: [{ row: 4, problem: "bad" }], truncated: false });
const recs = (n: number): NewRecord[] => Array.from({ length: n }, (_, i) => ({ type: "review", data: { date: "2026-12-01", rating: 5, text: `r${i}` }, source: { file: "x", row: i + 2 } }));
const result = async (d: Domain, run: string) => addResult(d, randomUUID(), run, "compute_cash_runway", { figures: [] });
const finding = (resultId: string, o: object = {}) => ({ domains: ["finance"], claim: "Costs grew", confidence: "medium", confidenceReason: "six months of data", figures: [{ label: "cost", value: 100, unit: "paise", resultId }], twelveMonthValue: { value: 1200, resultId }, ...o });

describe("diagnosis store", () => {
  it("imports records with their file and row; the same file again is a no-op, not a double count", async () => {
    expect(await importFile(a, src(1), recs(3))).toMatchObject({ duplicate: false, records: 3 });
    expect(await importFile(a, { ...src(1), fileName: "renamed.csv" }, recs(3))).toMatchObject({ duplicate: true, records: 0 });
    const got = await loadRecords(a, 2); // pages
    expect(got.map((r) => [r.source.row, r.source.file])).toEqual([[2, "reviews-1.csv"], [3, "reviews-1.csv"], [4, "reviews-1.csv"]]);
    expect(await listSources(a)).toHaveLength(1);
    // Another client may hold the same file as its own.
    expect(await importFile(b, src(1), recs(1))).toMatchObject({ duplicate: false });
  });

  it("client isolation: records, sources, results, findings and reports of another client do not exist", async () => {
    expect(await loadRecords(b)).toHaveLength(1);
    await importFile(a, src(2), recs(1));
    expect((await listSources(b)).map((s) => s.sha256)).toEqual([src(1).sha256]);
    // The unfenced helpers and the person's import name a client directly, so no worker may call them.
    expect(await code(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT wf.diag_import_by_person('diag-b', 'w', '{}', '[]')`)))).toBe("42501");
    expect(await code(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT wf._diag_import('diag-b', '{}', '[]', 'w')`)))).toBe("42501");
    const run = randomUUID();
    const r = await result(a, run);
    const f = await addFinding(a, run, "analyst", finding(r));
    expect(await listFindings(b, run, "verifier")).toEqual([]);
    expect(await code(addFinding(b, run, "analyst", finding(r)))).toBe("WF132"); // cannot cite another client's result
    expect(await code(addVerdict(b, f, "verifier", "confirmed", "standard", "x"))).toBe("WF130");
    expect(await code(addChallenge(b, f, "challenger", "stands", {}))).toBe("WF130");
    expect(await code(addReport(b, run, "one_off", {}, [], [f]))).toBe("WF130");
    for (const t of ["sources", "records", "results", "findings", "reports"]) expect(await code(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT * FROM wf.diag_${t}`)))).toBe("42501");
  });

  it("everything is append-only", async () => {
    const run = randomUUID();
    const f = await addFinding(a, run, "analyst", finding(await result(a, run)));
    await addChallenge(a, f, "challenger", "stands", {});
    await addVerdict(a, f, "verifier", "confirmed", "standard", "recomputed");
    await addReport(a, run, "one_off", {}, [], [f]);
    for (const t of ["sources", "records", "results", "findings", "challenges", "verdicts", "reports"]) {
      expect(await code(db.pool.query(`UPDATE wf.diag_${t} SET project_id = 'x'`)), t).toBe("WF131");
      expect(await code(db.pool.query(`DELETE FROM wf.diag_${t}`)), t).toBe("WF131");
    }
  });

  it("a finding needs its claim, domains and confidence, and every figure and amount cites a stored result of this run", async () => {
    const run = randomUUID(), other = randomUUID();
    const r = await result(a, run), r2 = await result(a, other);
    for (const bad of [{ claim: "" }, { domains: [] }, { confidence: null }, { confidenceReason: " " }, { figures: null }, { figures: [{ label: "x", value: 1 }] }, { figures: [{ label: "x", value: 1, resultId: randomUUID() }] },
      { figures: [{ label: "x", value: 1, resultId: r2 }] }, { twelveMonthValue: { value: 9 } }, { impact: { value: 9, resultId: "nope" } }, { breakEven: { value: 1 } }]) {
      expect(await code(addFinding(a, run, "analyst", finding(r, bad))), JSON.stringify(bad)).toBe("WF132");
    }
  });

  it("only the verifier gives verdicts and only the challenger challenges; neither writes findings", async () => {
    const run = randomUUID(), r = await result(a, run);
    const f = await addFinding(a, run, "analyst", finding(r));
    for (const role of ["analyst", "consolidator", "challenger", "synthesiser"]) expect(await code(addVerdict(a, f, role, "confirmed", "standard", "x"))).toBe("WF133");
    for (const role of ["analyst", "verifier"]) expect(await code(addChallenge(a, f, role, "stands", {}))).toBe("WF133");
    for (const role of ["verifier", "challenger", "synthesiser", "ingestion", "consolidator"]) expect(await code(addFinding(a, run, role, finding(r)))).toBe("WF133");
  });

  it("merging: the merged finding stands for its sources; rejecting it restores them, unverified", async () => {
    const run = randomUUID(), r = await result(a, run);
    const [x, y, z] = [await addFinding(a, run, "analyst", finding(r)), await addFinding(a, run, "analyst", finding(r)), await addFinding(a, run, "analyst", finding(r))];
    expect(await code(addFinding(a, run, "analyst", finding(r), [x, y]))).toBe("WF133");
    expect(await code(addFinding(a, run, "consolidator", finding(r), [x]))).toBe("WF133");
    const m = await addFinding(a, run, "consolidator", finding(r), [x, y]);
    expect(await code(addFinding(a, run, "consolidator", finding(r), [y, z]))).toBe("WF133"); // y is already merged
    expect(await code(addVerdict(a, x, "verifier", "confirmed", "standard", "x"))).toBe("WF133");
    const by = async () => new Map((await listFindings(a, run, "verifier")).map((f) => [f.id, f]));
    expect((await by()).get(x)).toMatchObject({ mergedInto: m, verdict: null });
    await addVerdict(a, m, "verifier", "rejected", "double", "the merge was wrong");
    expect((await by()).get(x)).toMatchObject({ mergedInto: null, verdict: null });
    await addVerdict(a, x, "verifier", "confirmed", "standard", "checked on its own");
    expect((await by()).get(x)!.verdict).toBe("confirmed");
  });

  it("a report uses only judged, unmerged findings of its run; versions count up; needs_data money never reaches the synthesiser", async () => {
    const run = randomUUID(), r = await result(a, run);
    const [x, y] = [await addFinding(a, run, "analyst", finding(r)), await addFinding(a, run, "analyst", finding(r))];
    expect(await code(addReport(a, run, "one_off", {}, [], [x]))).toBe("WF134"); // no verdict
    await addVerdict(a, x, "verifier", "needs_data", "standard", "no cost data");
    expect(await code(addReport(a, randomUUID(), "one_off", {}, [], [x]))).toBe("WF134"); // another run
    const v1 = await addReport(a, run, "one_off", { t: 1 }, [], [x]);
    const v2 = await addReport(a, run, "weekly", { t: 2 }, [], [x]);
    expect(v2.version).toBe(v1.version + 1);
    const seen = (role: string) => listFindings(a, run, role).then((fs) => fs.find((f) => f.id === x)!.content);
    expect(await seen("synthesiser")).not.toHaveProperty("twelveMonthValue");
    expect(await seen("synthesiser")).not.toHaveProperty("figures");
    expect(await seen("verifier")).toHaveProperty("twelveMonthValue");
    void y;
  });
});
