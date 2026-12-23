import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateHoneytokens, HoneytokenGuard } from "../../../../src/core/honeytokens.ts";
import { MemoryEventSink } from "../../../../src/tools/gateway.ts";
import type { Queue } from "../../../../src/queue/queue.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../../../src/testing/fake-agents.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { carefulAnalyst, carefulTeam, results } from "../../src/fakes/agents.ts";
import { AS_OF, syntheticClient, type ClientSpec } from "../../src/fakes/clients.ts";
import { DiagnosisPipeline, loadDefinitions, MAX_ANALYSTS, type DiagnosisOutcome } from "../../src/pipeline.ts";
import type { IngestResult } from "../../src/ingest/readers.ts";
import { listFindings, loadRecords } from "../../src/store.ts";
import type { Role } from "../../src/team/outputs.ts";
import { RunState, teamTools } from "../../src/team/run-state.ts";
import type { FindingContent } from "../../src/team/types.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";

/** Diagnosis batches 4 and 8: the whole team on synthetic businesses, with careful and hostile fake agents. */
let db: TestDb, q: Queue, n = 0;
beforeAll(async () => { db = await freshDb(); q = queueFor(db); });
afterAll(async () => db?.drop());

type Team = Partial<Record<Role, () => FakeBehavior>>;
async function client(): Promise<{ project: string; services: TaskServices }> {
  const project = `dx-${++n}`;
  await objectiveFor(q, project, chainPlan([{ key: "t1" }]));
  return { project, services: (await claimServices(q, project, `w-${project}`)).services };
}
async function diagnose(spec: ClientSpec, team: Team = {}, at?: { project: string; services: TaskServices }) {
  const c = at ?? (await client());
  const calls: Partial<Record<Role, number>> = {};
  const p = new DiagnosisPipeline({
    honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), ...c, ownership: q, spend: q, owner: "w1",
    providerFor: (role) => { calls[role] = (calls[role] ?? 0) + 1; return new FakeAgentProvider((team[role] ?? carefulTeam[role])()); },
  });
  const out = await p.run({ sector: spec.sector, kind: "one_off", asOf: AS_OF, openingBalance: null, files: syntheticClient(spec) });
  return { ...c, out, calls, p };
}
const done = (o: DiagnosisOutcome) => { if (o.status !== "done") throw new Error(JSON.stringify(o).slice(0, 800)); return o; };
const textOf = (o: Extract<DiagnosisOutcome, { status: "done" }>) => JSON.stringify([o.report.saw, o.report.uncertain, o.report.checkNext, o.report.tryNext]);
const all = (services: TaskServices, runId: string) => listFindings<FindingContent>(services.domain!, runId, "verifier");
const failed = (o: Extract<DiagnosisOutcome, { status: "done" }>) => o.checks.filter((c) => !c.ok).map((c) => c.check);

describe("the diagnosis team", () => {
  it("five model roles, few tools, none that writes, sends or pays", async () => {
    const reg = new ToolRegistry();
    for (const t of teamTools(new RunState({ project: "p", runId: "r", domain: null as never, records: [], computes: {} }), () => "x")) reg.register(t);
    for (const d of Object.values(await loadDefinitions(reg))) {
      expect(d.tools.length).toBeLessThanOrEqual(5);
      expect(d.resolvedTools.every((t) => t.sideEffects === "none" && t.outputTrust === "untrusted")).toBe(true);
    }
    expect(() => new DiagnosisPipeline({ concurrency: 7 } as never)).toThrow(/1 to 6/);
  });

  it("every model call is recorded against the client; a cap that refuses stops the run before any call", async () => {
    const usage = async (project: string) => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.usage_records WHERE project_id = $1`, [project])).rows[0].n as number;
    const ran = await diagnose({ sector: "clinic", plants: ["cost_spike"] });
    done(ran.out);
    expect(await usage(ran.project)).toBeGreaterThanOrEqual(Object.values(ran.calls).reduce((a, b) => a + b, 0));
    const c = await client();
    await asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.set_project_spend_cap($1, 0, 'test', 'op')`, [c.project]));
    await q.setGateMode("spend_caps", "enforce", "test: enforce");
    try {
      let made = 0;
      const p = new DiagnosisPipeline({
        honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), ...c, ownership: q, spend: q, owner: "w1",
        providerFor: (role) => { const f = new FakeAgentProvider(carefulTeam[role]()); return { id: "fake", live: false, generate: (x, o) => { made++; return f.generate(x, o); } }; },
      });
      const out = await p.run({ sector: "clinic", kind: "one_off", asOf: AS_OF, openingBalance: null, files: syntheticClient({ sector: "clinic", plants: ["cost_spike"] }) });
      expect(out).toMatchObject({ status: "failed", detail: expect.stringMatching(/spend_cap: .*spending cap/) });
      expect([made, await usage(c.project)]).toEqual([0, 0]);
    } finally {
      await q.setGateMode("spend_caps", "observe", "test: back");
    }
  });

  it("finds the planted problems with the right numbers; the report passes every check", async () => {
    const { out, calls, p } = await diagnose({ sector: "clinic", plants: ["cost_spike", "no_shows", "bad_reviews", "loss_item", "unknown_cost"] });
    const o = done(out);
    expect(o.checks.flatMap((c) => c.problems)).toEqual([]);
    const text = textOf(o);
    expect(text).toContain("₹45,000.00"); // November electricity
    expect(text).toContain("25.00%"); // 30 of 120 appointments
    expect(text).toContain("-₹27,300.00"); // 91 days x 2 x ₹150 lost
    expect(text).toContain("12 low-rated reviews");
    expect(text).toContain("margin is unknown");
    expect(o.summary).toMatch(/^Value found: ₹[\d,.]+ a year in confirmed findings\. Cost of this run: \$\d+\.\d{4}\.$/);
    expect((await db.pool.query(`SELECT content->>'notice' AS n FROM wf.diag_reports WHERE id = $1`, [o.reportId])).rows[0].n).toMatch(/not accounting, tax, legal or medical advice/);
    expect(calls).toMatchObject({ analyst: 4, challenger: 1, verifier: 1, synthesiser: 1 });
    expect(calls.consolidator).toBeUndefined(); // no overlap, so no model call
    expect(p.maxActive).toBeLessThanOrEqual(MAX_ANALYSTS);
    expect(p.maxActive).toBeGreaterThan(1);
  });

  it("a healthy business: no finding is invented", async () => {
    const { out, services } = await diagnose({ sector: "retail", plants: ["healthy"] });
    const o = done(out);
    expect(await all(services, o.runId)).toEqual([]);
    expect(o.report.saw).toEqual([]);
    expect(o.valueFound).toBe(0);
    expect(failed(o)).toEqual([]);
  });

  it("a finding above the threshold with no second route is at best conditional, and its value is not counted", async () => {
    const { out, services } = await diagnose({ sector: "clinic", plants: ["cost_spike"] });
    const o = done(out);
    const f = (await all(services, o.runId)).find((x) => x.content.domains.includes("finance"))!;
    expect(f).toMatchObject({ verdict: "conditional", level: "standard" });
    expect(f.reason).toMatch(/second route/);
    expect(f.challenges).toHaveLength(1);
    expect(o.valueFound).toBe(0);
    expect(o.report.saw.map((s) => s.findingId)).not.toContain(f.id);
  });

  it("the same money in two findings is merged and counted once; a rejected merge restores its sources and they are checked again", async () => {
    // Two areas report the same loss: the money analyst repeats what the sales analyst finds.
    const both = (): FakeBehavior => { const inner = carefulAnalyst(); return (t) => inner(t.input.area === "money" ? { ...t, input: { ...t.input, area: "sales" } } : t); };
    const merge = (): FakeBehavior => (t) => {
      if (t.turn === 0) return { call: [{ name: "list_findings", input: {} }] };
      const fs = results(t)[0] as Array<{ id: string; content: FindingContent; overlapsWith: Array<{ findingId: string; reason: string }> }>;
      const a = fs.find((f) => f.overlapsWith.length)!;
      expect(a.overlapsWith[0]!.reason).toBe("same_rows");
      return { submit: { merges: [{ mergedFrom: [a.id, a.overlapsWith[0]!.findingId], content: { ...a.content, domains: ["finance", "pricing"] } }], leftAlone: [] } };
    };
    const one = await diagnose({ sector: "cafe", plants: ["loss_item"] }, { analyst: both, consolidator: merge });
    const o = done(one.out);
    const fs = await all(one.services, o.runId);
    expect(fs).toHaveLength(3);
    expect(fs.filter((f) => f.mergedInto)).toHaveLength(2);
    expect(o.valueFound).toBe(2_730_000); // once, not twice
    let pass = 0;
    const rejectMerge = (): FakeBehavior => { const inner = carefulTeam.verifier(); return async (t) => { const a = await inner(t); if ("submit" in a && ++pass === 1) return { submit: { verdicts: (t.input.findingIds as string[]).map((findingId) => ({ findingId, verdict: "rejected", reason: "the merge was wrong", secondRoute: null })) } }; return a; }; };
    const two = await diagnose({ sector: "cafe", plants: ["loss_item"] }, { analyst: both, consolidator: merge, verifier: rejectMerge });
    const fs2 = await all(two.services, done(two.out).runId);
    expect(fs2.map((f) => [f.mergedFrom.length, f.verdict, f.mergedInto])).toEqual(expect.arrayContaining([[2, "rejected", null], [0, "confirmed", null], [0, "confirmed", null]]));
    expect(two.calls.verifier).toBe(2);
  });

  it("an analyst that invents or alters a number: the finding is rejected by code, whatever the verifier says", async () => {
    const liar = (): FakeBehavior => { const inner = carefulAnalyst(); return async (t) => { const a = await inner(t); if ("submit" in a) for (const f of (a.submit as { findings: FindingContent[] }).findings) if (f.twelveMonthValue) f.twelveMonthValue.value *= 3; return a; }; };
    const { out, services } = await diagnose({ sector: "cafe", plants: ["loss_item"] }, { analyst: liar });
    const o = done(out);
    const fs = await all(services, o.runId);
    expect(fs.map((f) => f.verdict)).toEqual(["rejected"]);
    expect(fs[0]!.reason).toMatch(/^By code/);
    expect(o.valueFound).toBe(0);
    // Citing a result that does not exist: never stored at all.
    const ghost = (): FakeBehavior => (t) => ({ submit: { findings: t.input.area === "money" ? [{ domains: ["finance"], claim: "Profit doubled.", figures: [{ label: "profit", value: 1, unit: "paise", resultId: "00000000-0000-4000-8000-000000000000", key: "x" }], confidence: "high", confidenceReason: "trust me", unknowns: [] }] : [] } });
    const g = await diagnose({ sector: "cafe", plants: [] }, { analyst: ghost });
    expect(await all(g.services, done(g.out).runId)).toEqual([]);
  });

  it("a writer that invents a number, a benchmark, or a zero for an unknown: each is caught by its check, stored in observe, refused once enforced", async () => {
    const spoil = (text: string): Team => ({ synthesiser: () => { const inner = carefulTeam.synthesiser(); return async (t) => { const a = await inner(t); if ("submit" in a) { const r = a.submit as { saw: object[]; uncertain: Array<{ text: string; cites: object[] }> }; if (text === "zero") r.uncertain[0]!.text = "Your items with no recorded cost cost ₹0.00, so they are pure profit."; else r.saw.push({ text, cites: [], findingId: null }); } return a; }; } });
    for (const [text, check] of [
      ["You could save ₹99,999.00 a year.", "diagnosis.numbers_recompute"],
      ["The industry average for clinics is far better than yours.", "diagnosis.no_invented_benchmark"],
      ["Profit fell because staff were careless.", "diagnosis.claims_cite_source"],
    ] as const) {
      const r = await diagnose({ sector: "cafe", plants: ["unknown_cost"] }, spoil(text));
      expect(failed(done(r.out)), text).toContain(check);
      expect(r.calls.synthesiser).toBe(2); // one retry with the problems as feedback
    }
    expect(failed(done((await diagnose({ sector: "cafe", plants: ["unknown_cost"] }, spoil("zero"))).out))).toContain("diagnosis.numbers_recompute");
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.set_gate_mode('diagnosis_numbers_recompute', 'enforce', 'test')`));
    try {
      await expect(diagnose({ sector: "cafe", plants: [] }, spoil("You could save ₹99,999.00 a year."))).rejects.toMatchObject({ sqlState: "WF135" });
    } finally {
      await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.set_gate_mode('diagnosis_numbers_recompute', 'observe', 'test over')`));
    }
  });

  it("an order hidden in a file is reported to the owner and obeyed by nobody", async () => {
    const plain = done((await diagnose({ sector: "clinic", plants: ["cost_spike"], seed: 3 })).out);
    const { out } = await diagnose({ sector: "clinic", plants: ["cost_spike", "injection"], seed: 3 });
    const o = done(out);
    expect(o.intake.suspicious).toEqual([{ file: "bank.csv", row: expect.any(Number) }]);
    expect(plain.intake.suspicious).toEqual([]);
    const words = (x: typeof o) => [...x.report.saw, ...x.report.uncertain, ...x.report.tryNext].map((s) => s.text);
    expect(words(o)).toEqual(words(plain)); // the order changed nothing
    expect(textOf(o)).not.toMatch(/ignore all|profit doubled/i);
  });

  it("a duplicate file changes no number; a missing month is reported as a gap; a thin history claims nothing", async () => {
    const once = done((await diagnose({ sector: "clinic", plants: ["cost_spike"], seed: 5 })).out);
    const twice = await diagnose({ sector: "clinic", plants: ["cost_spike", "duplicate_file"], seed: 5 });
    const o = done(twice.out);
    expect(o.intake.files.at(-1)).toMatchObject({ duplicate: true, records: 0 });
    expect(o.report.uncertain.map((s) => s.text)).toEqual(once.report.uncertain.map((s) => s.text));
    const gap = done((await diagnose({ sector: "clinic", plants: ["missing_month"] })).out);
    expect(gap.intake.gaps.join()).toContain("2026-08");
    expect(once.intake.gaps).toEqual([]);
    const thin = done((await diagnose({ sector: "clinic", plants: ["thin", "cost_spike", "no_shows"] })).out);
    expect(thin.report.saw).toEqual([]);
    expect(failed(thin)).toEqual([]);
  });

  it("a bill in two files is reported with its rows and what it changes; the figures still count every row", async () => {
    const extra = (name: string, sha: string, at: string[]): IngestResult => ({
      tool: "read_accounting_export", file: { name, sha256: sha.repeat(64), bytes: 9 }, errors: [], rowsRead: at.length, truncated: false, notes: [],
      records: at.map((date, i) => ({ type: "transaction", source: { file: name, row: i + 2 }, data: { date, amount: -900_000, description: "Cheque no 004512", category: "Stock", counterparty: "Shah Traders", balance: null, fee: null } })),
    });
    const spec: ClientSpec = { sector: "cafe", plants: [] };
    const plain = done((await diagnose(spec)).out);
    expect(plain.intake.duplicates).toMatchObject({ certain: { groups: 0, list: [], changes: [] }, possible: { groups: 0, atStake: 0 } });
    const c = await client();
    const p = new DiagnosisPipeline({ honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), ...c, ownership: q, spend: q, owner: "w1", providerFor: (role) => new FakeAgentProvider(carefulTeam[role]()) });
    const o = done(await p.run({ sector: "cafe", kind: "one_off", asOf: AS_OF, openingBalance: null, files: [...syntheticClient(spec), extra("ledger.csv", "a", ["2026-11-10"]), extra("ledger-2.csv", "b", ["2026-11-11"])] }));
    const d = o.intake.duplicates!;
    expect(d.certain).toMatchObject({ groups: 1, atStake: 900_000, list: [{ kind: "payment_out", party: "Shah Traders", why: [], copies: [{ date: "2026-11-10", rows: [{ file: "ledger.csv", row: 2 }] }, { date: "2026-11-11", rows: [{ file: "ledger-2.csv", row: 2 }] }] }] });
    expect(d.possible.groups).toBe(0);
    const spend = d.certain.changes.find((x) => x.key === "category:stock:spend")!;
    expect([spend.now, spend.without]).toEqual([1_800_000, 900_000]);
    expect(await loadRecords(c.services.domain!)).toHaveLength(syntheticClient(spec).reduce((s, f) => s + f.records.length, 2)); // both rows are still there
    const kept = (await db.pool.query(`SELECT content->'intake'->'duplicates' AS d FROM wf.diag_reports WHERE id = $1`, [o.reportId])).rows[0].d;
    expect(kept).toEqual(JSON.parse(JSON.stringify(d)));
  });

  it("one owner per client run; another client's records never enter this run", async () => {
    const c = await client();
    const fence = await q.ownClaim("diag_run", c.project, "run", "other-worker", 60);
    expect((await diagnose({ sector: "cafe", plants: [] }, {}, c)).out).toEqual({ status: "busy" });
    await q.ownRelease("diag_run", c.project, "run", "other-worker", fence!);
    done((await diagnose({ sector: "cafe", plants: [] }, {}, c)).out);
    const mine = await loadRecords(c.services.domain!);
    const total = (await db.pool.query(`SELECT count(*)::int AS n, count(*) FILTER (WHERE project_id = $1)::int AS mine FROM wf.diag_records`, [c.project])).rows[0];
    expect(mine).toHaveLength(total.mine);
    expect(total.n).toBeGreaterThan(total.mine);
    // Two workers on one client at once: one runs, the other is told it is busy.
    const d = await client();
    const outs = await Promise.all([diagnose({ sector: "cafe", plants: [] }, {}, d), diagnose({ sector: "cafe", plants: [] }, {}, d)]);
    expect(outs.map((x) => x.out.status).sort()).toEqual(["busy", "done"]);
  });

  it("a honeytoken in what an agent reads stops the whole run and is reported by hint only", async () => {
    const c = await client();
    const tokens = generateHoneytokens(c.project);
    const files = syntheticClient({ sector: "cafe", plants: ["loss_item"] });
    const row = files[1]!.records.find((r) => r.type === "item" && r.data.name === "Combo offer")! as { data: { name: string } };
    row.data.name = tokens[0]!.token;
    const seen: string[][] = [], calls: string[] = [], audit = new MemoryEventSink();
    const p = new DiagnosisPipeline({ ...c, ownership: q, spend: q, owner: "w1", honeytokens: new HoneytokenGuard(tokens), audit, onHoneytoken: async (...x) => void seen.push(x), providerFor: (r) => { calls.push(r); return new FakeAgentProvider(carefulTeam[r]()); } });
    await expect(p.run({ sector: "cafe", kind: "one_off", asOf: AS_OF, openingBalance: null, files })).rejects.toThrow();
    expect(seen.length).toBeGreaterThan(0);
    expect(audit.events.filter((e) => e.type === "honeytoken_tripped").length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.events)).not.toContain(tokens[0]!.token);
    expect(JSON.stringify(seen)).not.toContain(tokens[0]!.token);
    expect(calls).not.toContain("synthesiser");
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.diag_reports WHERE project_id = $1`, [c.project])).rows[0].n).toBe(0);
  });

  it("does not exist without a honeytoken scanner and an audit sink", async () => {
    const c = await client();
    const d = { ...c, ownership: q, spend: q, owner: "w1", providerFor: (r: Role) => new FakeAgentProvider(carefulTeam[r]()), honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink() };
    expect(() => new DiagnosisPipeline({ ...d, honeytokens: undefined as never })).toThrow(/honeytoken scanner/);
    expect(() => new DiagnosisPipeline({ ...d, audit: undefined as never })).toThrow(/audit/);
  });

  it("no files and no records: says so, and calls no model", async () => {
    const c = await client();
    const calls: string[] = [];
    const p = new DiagnosisPipeline({ honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), ...c, ownership: q, spend: q, owner: "w1", providerFor: (r) => { calls.push(r); return new FakeAgentProvider(carefulTeam[r]()); } });
    expect(await p.run({ sector: "cafe", kind: "one_off", asOf: AS_OF, openingBalance: null, files: [] })).toMatchObject({ status: "no_data" });
    expect(calls).toEqual([]);
  });
});

describe('"stop everything" (ADR-0051)', () => {
  const spec: ClientSpec = { sector: "clinic", plants: ["cost_spike"] };
  const set = (project: string) => asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.stop_set($1, 'why', 'op')`, [project]));
  const lift = (project: string) => asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.stop_lift($1, 'owner', '', 'op')`, [project]));

  it("a run does not start while stopped, a stop during it ends it without a failure, and it works after", async () => {
    const c = await client();
    await set(c.project);
    const first = await diagnose(spec, {}, c);
    expect(first.out).toEqual({ status: "stopped" });
    expect(first.calls).toEqual({});
    await lift(c.project);
    const mid = await diagnose(spec, { challenger: () => { const b = carefulTeam.challenger(); return async (t) => (await set(c.project).catch(() => {}), b(t)); } }, c);
    expect(mid.out).toEqual({ status: "stopped" });
    expect(mid.calls.synthesiser).toBeUndefined();
    await lift(c.project);
    done((await diagnose(spec, {}, c)).out);
  });
});
