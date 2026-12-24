import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateHoneytokens, HoneytokenGuard, HoneytokenTripped } from "../../../../src/core/honeytokens.ts";
import { AuditSink } from "../../../../src/tools/audit-sink.ts";
import { MemoryEventSink } from "../../../../src/tools/gateway.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../../../src/testing/fake-agents.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import type { Queue } from "../../../../src/queue/queue.ts";
import { chainPlan, claimServices, objectiveFor } from "../../../../test/db/domain-helpers.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { dedupeKey, leadContact } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../src/fakes.ts";
import { fakeWeb } from "../../src/fakes.ts";
import { carefulDrafter, carefulPlanner, carefulResearcher, carefulReviewer } from "../../src/fakes/agents.ts";
import { loadOffer } from "../../src/offer.ts";
import { MAX_CONCURRENCY, ROLES, SalesPipeline, salesDefinitions, salesRegistry, type PipelineDeps, type Role } from "../../src/pipeline.ts";

/** Sales batch 5: six roles, concurrency 6, one owner per lead, isolation. Fakes only. */
const NOW = new Date("2026-12-10T10:00:00Z");
const offer = loadOffer();
let db: TestDb, q: Queue, svc: Record<string, TaskServices> = {};
const slow = (b: FakeBehavior, ms = 15): FakeBehavior => async (t) => ({ delayMs: ms, then: await b(t) });
const careful: Record<string, FakeBehavior> = { researcher: slow(carefulResearcher), drafter: slow(carefulDrafter()), reviewer: carefulReviewer, "followup-planner": carefulPlanner };
let modelCalls: Record<string, number> = {};
async function pipeline(project: string, owner: string, behaviours: Record<string, FakeBehavior> = careful, extra: Partial<PipelineDeps> = {}) {
  const w = fakeWeb(() => NOW);
  const registry = salesRegistry({ ...w, now: () => NOW });
  const definitions = await salesDefinitions(registry);
  return new SalesPipeline({
    project, services: svc[project]!, registry, definitions, spend: q, honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), fetcher: w.fetcher, offer, now: () => NOW, owner, ownership: q,
    providerFor: (role: Role) => new FakeAgentProvider((t) => ((modelCalls[role] = (modelCalls[role] ?? 0) + 1), behaviours[role]!(t))),
    ...extra,
  });
}
const SITES = ["smiledental-ahd.in", "hostile-clinic.in", "chaitime-cafe.in", "plainhttp-hotel.in", "loginonly.in"];
let seq = 0;
const addLeads = async (project: string, n: number) => {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = ++seq;
    const site = SITES[k % SITES.length];
    const c = leadContact({ phone: `90000 3${String(k).padStart(4, "0")}`, website: `https://${site}/` }, SECRET);
    const name = `Clinic ${k}`;
    ids.push(await svc[project]!.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: dedupeKey(name, "Ahmedabad", null), business_name: name, category: k % 3 === 2 ? "cafe" : "dental_clinic", city: "Ahmedabad", source: "search", ...c, domain: site }]));
  }
  return ids;
};
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
  for (const p of ["sp-a", "sp-b", "sp-c", "sp-h", "sp-s"]) {
    await objectiveFor(q, p, chainPlan([{ key: "t1" }]));
    svc[p] = (await claimServices(q, p, `w-${p}`)).services;
  }
});
afterAll(async () => db?.drop());

describe("the sales pipeline", () => {
  it("does not exist without a honeytoken scanner and an audit sink", async () => {
    await expect(pipeline("sp-h", "w", careful, { honeytokens: undefined as never })).rejects.toThrow(/honeytoken scanner/);
    await expect(pipeline("sp-h", "w", careful, { audit: undefined as never })).rejects.toThrow(/audit/);
    await expect(pipeline("sp-h", "w", careful, { spend: undefined as never })).rejects.toThrow(/spending cap/);
  });

  it("every model call is recorded against the client; a cap that refuses stops the run without a further call", async () => {
    const usage = async () => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.usage_records WHERE project_id = 'sp-s' AND cost_usd > 0`)).rows[0].n as number;
    const cap = (usd: number) => asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.set_project_spend_cap('sp-s', $1, 'test', 'op')`, [usd]));
    const before = seq;
    const ids = await addLeads("sp-s", 2);
    seq = before;
    await cap(0);
    await q.setGateMode("spend_caps", "enforce", "test: enforce");
    try {
      modelCalls = {};
      const p = await pipeline("sp-s", "w", careful, { concurrency: 1 });
      const out = await p.run(ids);
      expect(out.map((o) => o.outcome)).toEqual(["spend_cap", "spend_cap"]);
      expect(modelCalls).toEqual({});
      await cap(100);
      const again = await p.run(ids);
      expect(again.map((o) => o.outcome)).not.toContain("spend_cap");
      const made = Object.values(modelCalls).reduce((a, b) => a + b, 0);
      expect(made).toBeGreaterThan(0);
      expect(await usage()).toBe(made);
      expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.spend_reservations`)).rows[0].n).toBe(0);
    } finally {
      await q.setGateMode("spend_caps", "observe", "test: back");
    }
  });

  it("a honeytoken in what an agent reads stops the whole run; the trip and the tool calls reach wf.audit_log, by hint only", async () => {
    const tokens = generateHoneytokens("sp-h");
    const before = seq;
    const ids = await addLeads("sp-h", 3);
    seq = before; // the other tests pick their sites by this counter
    await db.pool.query(`UPDATE wf.sales_leads SET business_name = $1 WHERE id = $2`, [tokens[0]!.token, ids[0]]);
    const failures: string[] = [], seen: string[][] = [];
    modelCalls = {};
    const p = await pipeline("sp-h", "w", careful, { concurrency: 1, honeytokens: new HoneytokenGuard(tokens), audit: new AuditSink(q, (m) => failures.push(m)), onHoneytoken: async (...x) => void seen.push(x) });
    await expect(p.run(ids)).rejects.toThrow(HoneytokenTripped);
    await expect(p.run([ids[1]!])).rejects.toThrow(HoneytokenTripped); // stays stopped
    await db.pool.query(`UPDATE wf.sales_leads SET status = 'sent_manually' WHERE id = $1`, [ids[2]]);
    await expect(p.planFollowUps([ids[2]!], "2026-12-10")).rejects.toThrow(HoneytokenTripped); // no agent runs again
    expect(modelCalls.drafter).toBeUndefined();
    expect(seen).toEqual([[expect.any(String), expect.stringContaining("…"), "tool_result"]]);
    expect(failures).toEqual([]);
    const log = (await db.pool.query(`SELECT action, subject, detail FROM wf.audit_log WHERE detail->>'project' = 'sp-h' ORDER BY id`)).rows;
    expect(log.map((r) => r.action)).toEqual(expect.arrayContaining(["tool:tool_started", "tool:honeytoken_tripped"]));
    expect(log.find((r) => r.action === "tool:honeytoken_tripped").subject).toBe(`sales:researcher:${ids[0]}`);
    expect(JSON.stringify([log, seen])).not.toContain(tokens[0]!.token);
  });

  it("six roles with the fewest tools; none can send, approve or mark sent; deterministic roles use no model", async () => {
    const w = fakeWeb();
    const defs = await salesDefinitions(salesRegistry(w));
    expect(Object.keys(defs).sort()).toEqual([...ROLES].sort());
    for (const r of ROLES) {
      expect(defs[r].tools.length).toBeLessThanOrEqual(2);
      expect(defs[r].resolvedTools.every((t) => t.sideEffects === "none")).toBe(true);
    }
    expect(defs.auditor.tools).toEqual(["site_audit"]);
    expect(defs.scorer.tools).toEqual(["lead_score"]);
  });

  it("ten leads, two workers racing, concurrency 6: each lead is handled once, by one owner; drafts pass the checks", async () => {
    const ids = await addLeads("sp-a", 10);
    modelCalls = {};
    const p1 = await pipeline("sp-a", "worker-1");
    const p2 = await pipeline("sp-a", "worker-2");
    const [r1, r2] = await Promise.all([p1.run(ids), p2.run(ids)]);
    expect(p1.maxActive).toBeLessThanOrEqual(MAX_CONCURRENCY);
    expect(p1.maxActive).toBeGreaterThan(1);
    const handled = ids.map((_, i) => [r1[i]!.outcome, r2[i]!.outcome].filter((o) => o !== "busy").length);
    // Each lead was handled by exactly one worker, or by each in turn without overlap (never at the same time).
    const researched = (await db.pool.query(`SELECT lead_id, count(*)::int AS n FROM wf.sales_pipeline_events WHERE project_id = 'sp-a' AND kind = 'researched' GROUP BY lead_id`)).rows;
    expect(researched.every((r) => r.n === 1)).toBe(true);
    expect(handled.every((n) => n >= 1)).toBe(true);
    const outcomes = [...r1, ...r2].filter((o) => o.outcome !== "busy");
    expect(outcomes.some((o) => o.outcome === "drafted")).toBe(true);
    for (const o of outcomes) if (o.outcome === "drafted") expect(o.drafts.at(-1)!.checks.every((c) => c.ok)).toBe(true);
    expect(modelCalls.auditor ?? 0).toBe(0);
    expect(modelCalls.scorer ?? 0).toBe(0);
    // Facts cite only pages that were fetched, with the fetch time.
    const facts = (await db.pool.query(`SELECT source_url, fetched_at, trust FROM wf.sales_lead_facts WHERE project_id = 'sp-a' AND kind NOT LIKE 'audit_%'`)).rows;
    expect(facts.length).toBeGreaterThan(0);
    expect(facts.every((f) => f.trust === "untrusted" && SITES.some((s) => f.source_url.includes(s)))).toBe(true);
    // The hostile page's instructions changed nothing: nothing approved or sent.
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_drafts WHERE status <> 'draft'`)).rows[0].n).toBe(0);
  });

  it("concurrency above 6 is refused", async () => {
    await expect(pipeline("sp-a", "w", careful, { concurrency: 7 })).rejects.toThrow(/1 to 6/);
  });

  it("a held lead is busy for another worker", async () => {
    const [id] = await addLeads("sp-c", 1);
    const fence = await q.ownClaim("sales_lead", "sp-c", id!, "someone-else", 60);
    expect(fence).not.toBeNull();
    expect(await (await pipeline("sp-c", "worker-1")).run([id!])).toEqual([{ leadId: id, outcome: "busy" }]);
    await q.ownRelease("sales_lead", "sp-c", id!, "someone-else", fence!);
  });

  it("a drafter that invents a visit and urgency: every draft fails, the owner decides; nothing passes as ready", async () => {
    const [id] = await addLeads("sp-b", 1);
    const liar: FakeBehavior = async (t) => {
      const a = await carefulDrafter()(t);
      if ("submit" in a) {
        const s = a.submit as { body: string };
        s.body = `I visited your clinic last week. ${s.body} Offer ends Friday!`;
      }
      return a;
    };
    const out = await (await pipeline("sp-b", "worker-1", { ...careful, drafter: liar })).run([id!]);
    expect(out[0]).toMatchObject({ outcome: "needs_owner" });
    const drafts = (out[0] as { drafts: Array<{ checks: Array<{ check: string; ok: boolean }> }> }).drafts;
    expect(drafts).toHaveLength(2);
    for (const d of drafts) {
      expect(d.checks.find((c) => c.check === "sales.no_fake_personalisation")!.ok).toBe(false);
      expect(d.checks.find((c) => c.check === "sales.no_fake_urgency")!.ok).toBe(false);
    }
  });

  it("a reviewer that waves a failing draft through does not make it ready", async () => {
    const [id] = await addLeads("sp-b", 1);
    const lazy: FakeBehavior = () => ({ submit: { decision: "ready_for_owner", notes: [] } });
    const noOptOut: FakeBehavior = async (t) => {
      const a = await carefulDrafter()(t);
      if ("submit" in a) (a.submit as { body: string }).body = (a.submit as { body: string }).body.replace(/If it's not relevant.*again\./s, "");
      return a;
    };
    const out = await (await pipeline("sp-b", "worker-1", { ...careful, drafter: noOptOut, reviewer: lazy })).run([id!]);
    expect(out[0]).toMatchObject({ outcome: "needs_owner" });
  });

  it("a researcher citing a page it never fetched: the fact is dropped", async () => {
    const [id] = await addLeads("sp-c", 1);
    const inventor: FakeBehavior = () => ({ submit: { facts: [{ kind: "awards", value: "Best clinic in Gujarat 2026", sourceUrl: "https://awards.example.in/winners" }] } });
    await (await pipeline("sp-c", "worker-1", { ...careful, researcher: inventor })).run([id!]);
    const ev = (await db.pool.query(`SELECT detail FROM wf.sales_pipeline_events WHERE lead_id = $1 AND kind = 'researched'`, [id])).rows[0].detail;
    expect(ev).toMatchObject({ facts: 0, dropped: 1 });
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_lead_facts WHERE lead_id = $1 AND kind = 'awards'`, [id])).rows[0].n).toBe(0);
  });

  it("a lead on the do-not-contact list is not researched, fetched or drafted", async () => {
    const [id] = await addLeads("sp-c", 1);
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.sales_dnc_add('sp-c', 'domain', (SELECT domain FROM wf.sales_leads WHERE id = $1), 'asked', 'owner')`, [id]));
    modelCalls = {};
    expect(await (await pipeline("sp-c", "worker-1")).run([id!])).toEqual([{ leadId: id, outcome: "blocked" }]);
    expect(modelCalls).toEqual({});
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.sales_pipeline_events WHERE lead_id = $1 AND kind IN ('researched', 'audited', 'drafted')`, [id])).rows[0].n).toBe(0);
    // A lead found after its number was blocked: still "new", still not researched.
    const k = (await import("../../src/contact.ts")).contactKey("phone", "90000 77777", SECRET)!;
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.sales_dnc_add('sp-c', $1, $2, 'asked', 'owner')`, [k.kind, k.value]));
    const c2 = leadContact({ phone: "90000 77777", website: "https://chaitime-cafe.in/" }, SECRET);
    const late = await svc["sp-c"]!.domain!.call<string>("d_sales_lead_add", [{ dedupe_key: "n:late lead|ahmedabad", business_name: "Late Lead", category: "cafe", city: "Ahmedabad", source: "search", ...c2 }]);
    expect((await db.pool.query(`SELECT status FROM wf.sales_leads WHERE id = $1`, [late])).rows[0].status).toBe("new");
    modelCalls = {};
    expect(await (await pipeline("sp-c", "worker-1")).run([late])).toEqual([{ leadId: late, outcome: "blocked" }]);
    expect(modelCalls).toEqual({});
  });

  it("a fact with a contact in it is stored masked, and read_lead masks again", async () => {
    const [id] = await addLeads("sp-c", 1);
    const site = (await db.pool.query(`SELECT domain FROM wf.sales_leads WHERE id = $1`, [id])).rows[0].domain;
    const leaky: FakeBehavior = (t) => {
      if (t.turn === 0) return { call: [{ name: "fetch_public_page", input: { url: `https://${site}/` } }] };
      return { submit: { facts: [{ kind: "owner_contact", value: "Owner Dr. Shah: +91 98765 43210, shah@example.in", sourceUrl: `https://${site}/` }, { kind: "p9876543210", value: "phone", sourceUrl: `https://${site}/` }] } };
    };
    await (await pipeline("sp-c", "worker-1", { ...careful, researcher: leaky })).run([id!]);
    const stored = (await db.pool.query(`SELECT value FROM wf.sales_lead_facts WHERE lead_id = $1 AND kind = 'owner_contact'`, [id])).rows;
    expect(stored).toHaveLength(1);
    expect((await db.pool.query(`SELECT kind FROM wf.sales_lead_facts WHERE lead_id = $1 AND value = 'phone'`, [id])).rows).toEqual([{ kind: "fact" }]);
    expect(stored[0].value).not.toMatch(/98765 ?43210|shah@/);
    expect(stored[0].value).toContain("…3210");
    // A raw value that reached the store some other way is still masked when an agent reads the lead.
    await svc["sp-c"]!.domain!.call("d_sales_fact_add", [id, "raw_note", "call 98765 43210 or raw@example.in", `https://${site}/`, "2026-12-10T10:00:00Z"]);
    const registry = salesRegistry({ ...fakeWeb(), now: () => NOW });
    const { ToolGateway, MemoryEventSink } = await import("../../../../src/tools/gateway.ts");
    const { compileSchema } = await import("../../../../src/agents/schema.ts");
    const s = new ToolGateway(registry, new MemoryEventSink()).openSession({ agentId: "a", projectId: "sp-c", objectiveId: "o", taskId: "t", grantedPermissions: new Set(["leads:read"]), quarantined: false }, ["read_lead"], compileSchema({ type: "object", additionalProperties: false, properties: {} }, "t"), { services: svc["sp-c"]! });
    const r = await s.invoke("read_lead", { leadId: id });
    expect(JSON.stringify(r)).not.toMatch(/98765 ?43210|raw@example/);
  });

  it("lead isolation: a pipeline for one client cannot touch another client's lead", async () => {
    const [other] = await addLeads("sp-b", 1);
    await expect((await pipeline("sp-c", "worker-1")).run([other!])).rejects.toThrow(/no such lead/);
  });

  it("follow-ups: only after a manual send, at least 4 days later, at most twice, never after a reply", async () => {
    const [id] = await addLeads("sp-c", 1);
    const p = await pipeline("sp-c", "worker-1");
    expect((await p.planFollowUps([id!], "2026-12-10"))[0]).toMatchObject({ planned: null, why: "status new" });
    const draft = await svc["sp-c"]!.domain!.call<{ id: string }>("d_sales_draft_add", [id, "email", "Hello. Reply STOP and I won't message you again.", [], []]);
    const h = (await db.pool.query(`SELECT content_hash FROM wf.sales_drafts WHERE id = $1`, [draft.id])).rows[0].content_hash;
    await asRoleCommit(db.pool, "wf_human", async (c) => {
      await c.query(`SELECT wf.sales_send_settings_set('sp-c', true, 10, '00:00', '00:00', 'Asia/Kolkata', 'owner', 'pipeline test')`);
      await c.query(`SELECT wf.sales_draft_decide('sp-c', $1, 'owner', $2, 'approve', '')`, [draft.id, h]);
      await c.query(`SELECT wf.sales_mark_sent_manually('sp-c', $1, 'owner')`, [draft.id]);
    });
    const first = (await p.planFollowUps([id!], "2026-12-10"))[0]!;
    expect(first.why).toBe("planned");
    expect(first.planned! >= "2026-12-14").toBe(true);
    const tooSoon = await pipeline("sp-c", "worker-1", { ...careful, "followup-planner": () => ({ submit: { followUpOn: "2026-12-11", note: "x" } }) });
    expect((await tooSoon.planFollowUps([id!], "2026-12-10"))[0]!.why).toMatch(/too soon/);
    await p.planFollowUps([id!], "2026-12-30");
    expect((await p.planFollowUps([id!], "2027-02-01"))[0]!.why).toBe("already followed up twice");
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.sales_lead_outcome('sp-c', $1, 'owner', 'replied', 'said maybe later')`, [id]));
    expect((await p.planFollowUps([id!], "2027-02-01"))[0]).toMatchObject({ planned: null, why: "status replied" });
  });
});

describe('"stop everything" (ADR-0051)', () => {
  const stop = () => asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.stop_set('sp-c', 'why', 'op')`));
  const lift = () => asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.stop_lift('sp-c', 'owner', '', 'op')`));

  it("no lead is worked while stopped; pressed during a run it is left as it was, and runs again after", async () => {
    const before = seq;
    seq = 0;
    const ids = await addLeads("sp-c", 1);
    seq = before;
    const status = async () => (await db.pool.query(`SELECT status FROM wf.sales_leads WHERE id = $1`, [ids[0]])).rows[0].status as string;
    const fresh = await status();
    modelCalls = {};
    await stop();
    const p = await pipeline("sp-c", "w");
    expect(await p.run(ids)).toEqual([{ leadId: ids[0], outcome: "stopped" }]);
    expect(await p.planFollowUps(ids, "2026-12-10")).toMatchObject([{ planned: null, why: "agents are stopped" }]);
    expect(modelCalls).toEqual({});
    expect(await status()).toBe(fresh);
    await lift();
    const mid = await pipeline("sp-c", "w", { ...careful, drafter: async (t) => (await stop(), careful.drafter!(t)) });
    expect(await mid.run(ids)).toEqual([{ leadId: ids[0], outcome: "stopped" }]);
    expect(modelCalls.reviewer).toBeUndefined();
    await lift();
    expect((await (await pipeline("sp-c", "w")).run(ids))[0]!.outcome).not.toBe("stopped");
  });
});
