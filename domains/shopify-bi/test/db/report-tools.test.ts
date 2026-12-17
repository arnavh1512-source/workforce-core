import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DocumentConflictError, type Queue } from "../../../../src/queue/queue.ts";
import { buildTaskServices } from "../../../../src/workers/engine.ts";
import { asRole, freshDb, pgCode, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { HOSTILE } from "../../src/fakes/seed.ts";
import { computeTools } from "../../src/tools/compute.ts";
import { readTools } from "../../src/tools/read.ts";
import { REPORT_TOOL_NAMES, reportTools } from "../../src/tools/reports.ts";
import { WORKSPACE_TOOLS } from "../../../../src/tools/workspace.ts";
import type { ToolAdapter } from "../../../../src/tools/types.ts";
import { registryOf, twoClients } from "../helpers.ts";
import { chainPlan, claimSession, objectiveFor, sampleReport } from "./bi-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const { host } = twoClients();
const registry = registryOf([...reportTools(), ...computeTools(host), ...readTools(host), ...(WORKSPACE_TOOLS as unknown as ToolAdapter[])]);
const PERMS = ["reports:write", "reports:read", "costs:read", "quality:read", "bi:compute", "artifacts:read", "artifacts:write", "shopify:read_orders"];
const ALL = [...REPORT_TOOL_NAMES, "compute_weekly_metrics", "artifact_read", "artifact_write", "shopify_read_orders"];

/** draft (writes artifact "report") -> publish; the draft passes review; returns the publish session. */
async function draftedAndPublishing(client: string, report: unknown) {
  const { objectiveId } = await objectiveFor(q, client, chainPlan([{ key: "draft", artifacts: [{ name: "report", access: "write" }] }, { key: "publish", dependsOn: ["draft"] }]));
  const d = await claimSession(q, client, registry, ALL, PERMS);
  expect(await d.session.invoke("artifact_write", { name: "report", expectedVersion: 0, content: report as Record<string, unknown> })).toMatchObject({ status: "ok" });
  await q.submitOutput(d.claim, "w-bi", { status: "completed", result: "drafted" }, "trusted");
  expect(await q.review(d.claim.taskId, "pass", "acceptance_checks", [])).toBe("COMPLETED");
  const p = await claimSession(q, client, registry, ALL, PERMS);
  return { objectiveId, ...p };
}

describe("report tools", () => {
  it("are internal writes (or reads) with strict inputs, a permission each, and no client parameter", () => {
    for (const t of reportTools()) {
      expect(["internal_write", "none"]).toContain(t.sideEffects);
      expect(t.requiredPermissions.length).toBeGreaterThan(0);
      expect(JSON.stringify(t.inputSchema)).not.toMatch(/client/i);
    }
  });

  it("report_store archives exactly the verified artifact version, never model-supplied text", async () => {
    const report = sampleReport();
    const { session, claim } = await draftedAndPublishing("acme", report);
    const ctx = await q.context(claim, "w-bi");
    const pinned = ctx.inputs[0]!.artifacts[0]!;
    const out = (await session.invoke("report_store", { type: "weekly", period: "2026-W47", fromArtifact: pinned })) as { status: string; data: { version: number } };
    expect(out).toMatchObject({ status: "ok", data: { kind: "report", key: "weekly/2026-W47", version: 1 } });
    const stored = await db.pool.query(`SELECT content, project_id, source_task FROM wf.project_documents WHERE kind = 'report'`);
    expect(stored.rows[0].content.report).toEqual(report);
    expect(stored.rows[0].project_id).toBe("acme");
    // No other version is readable to the publisher, and report text cannot be passed in.
    expect(await session.invoke("report_store", { type: "weekly", period: "2026-W47", fromArtifact: { name: "report", version: 2 } })).toMatchObject({ status: "error" });
    expect(await session.invoke("report_store", { type: "weekly", period: "2026-W47", report })).toMatchObject({ status: "refused", refusal: { code: "invalid_input" } });
  });

  it("refuses to archive a malformed report or one for a different period", async () => {
    const { session, claim } = await draftedAndPublishing("acme-bad", { ...sampleReport(), claims: [{ id: "x", nonsense: true }] });
    const pinned = (await q.context(claim, "w-bi")).inputs[0]!.artifacts[0]!;
    expect(await session.invoke("report_store", { type: "weekly", period: "2026-W47", fromArtifact: pinned })).toMatchObject({ status: "error" });
    const second = await draftedAndPublishing("acme-bad2", sampleReport({ period: "2026-W40" }));
    const pinned2 = (await q.context(second.claim, "w-bi")).inputs[0]!.artifacts[0]!;
    expect(await second.session.invoke("report_store", { type: "weekly", period: "2026-W47", fromArtifact: pinned2 })).toMatchObject({ status: "error", message: expect.stringContaining("not weekly 2026-W47") });
  });

  it("report_compare compares stored reports of the same client in code; render page escapes everything; PDF is a valid PDF", async () => {
    const a = await draftedAndPublishing("cmp", sampleReport({ period: "2026-W46", claims: [{ ...sampleReport().claims[0]!, display: "₹800.00", value: 80000 }], sections: [{ heading: "Sales", body: "Net sales were ₹800.00 [n1]." }] }));
    await a.session.invoke("report_store", { type: "weekly", period: "2026-W46", fromArtifact: (await q.context(a.claim, "w-bi")).inputs[0]!.artifacts[0]! });
    const hostileTitle = `<script>alert(1)</script> ${HOSTILE[0]}`;
    const b = await draftedAndPublishing("cmp", sampleReport({ title: hostileTitle }));
    await b.session.invoke("report_store", { type: "weekly", period: "2026-W47", fromArtifact: (await q.context(b.claim, "w-bi")).inputs[0]!.artifacts[0]! });
    const cmp = (await b.session.invoke("report_compare", { type: "weekly", periodA: "2026-W46", periodB: "2026-W47" })) as { data: any };
    expect(cmp.data.rows).toEqual([expect.objectContaining({ computation: "compute_weekly_metrics", path: "netSales", a: { display: "₹800.00", value: 80000 }, b: { display: "₹1,000.00", value: 100000 }, change: expect.objectContaining({ display: "25.00%" }) })]);
    expect(((await b.session.invoke("report_compare", { type: "weekly", periodA: "2026-W30", periodB: "2026-W47" })) as { data: any }).data).toMatchObject({ status: "data_unavailable" });

    const page = (await b.session.invoke("report_render_page", { type: "weekly", period: "2026-W47" })) as { data: any };
    expect(page).toMatchObject({ status: "ok", data: { kind: "page", version: 1 } });
    const html = (await db.pool.query(`SELECT content FROM wf.project_documents WHERE project_id = 'cmp' AND kind = 'page'`)).rows[0].content;
    expect(html.html).not.toContain("<script>");
    expect(html.html).toContain("&lt;script&gt;");
    expect(html.shareToken).toMatch(/^[0-9a-f]{32}$/);

    const pdf = (await b.session.invoke("report_render_pdf", { type: "weekly", period: "2026-W47" })) as { data: any };
    expect(pdf).toMatchObject({ status: "ok", data: { kind: "pdf", version: 1 } });
    const bytes = Buffer.from((await db.pool.query(`SELECT content FROM wf.project_documents WHERE project_id = 'cmp' AND kind = 'pdf'`)).rows[0].content.base64, "base64").toString("latin1");
    expect(bytes.startsWith("%PDF-1.4\n")).toBe(true);
    expect(bytes.trimEnd().endsWith("%%EOF")).toBe(true);
    const startxref = Number(/startxref\n(\d+)/.exec(bytes)![1]);
    expect(bytes.slice(startxref, startxref + 4)).toBe("xref"); // the cross-reference offset is right
    expect(bytes).toContain("Net sales were Rs.1,000.00 [n1].");
  });

  it("cost_tracker sums model and tool spend of the objective in code, with record ids", async () => {
    const { objectiveId } = await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const { session, claim } = await claimSession(q, "acme", registry, ALL, PERMS);
    await session.invoke("compute_weekly_metrics", { weekStart: "2026-11-16" }); // records the outside-call cost
    await q.recordUsage({ objectiveId, taskId: claim.taskId, fenceToken: claim.fenceToken, agent: "report-agent", model: "fake-model", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.00123456, correlationId: null });
    await q.recordUsage({ objectiveId, taskId: claim.taskId, fenceToken: claim.fenceToken, agent: "report-agent", model: "fake-model", inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.00000001, correlationId: null });
    const out = (await session.invoke("cost_tracker", { type: "weekly", period: "2026-W47" })) as { data: any };
    expect(out.data.modelSpend.display).toBe("$0.00123457");
    const toolRows = await db.pool.query(`SELECT id, cost_usd::text AS c FROM wf.tool_costs WHERE objective_id = $1`, [objectiveId]);
    expect(toolRows.rows).toHaveLength(1);
    expect(out.data.toolSpend.display).toBe(`$${Number(toolRows.rows[0].c).toFixed(8)}`);
    expect(out.data.toolSpend.recordIds).toEqual([`toolcost_${toolRows.rows[0].id}`]);
    expect(out.data.total.recordIds).toHaveLength(3);
    expect(out.data.byAgent).toEqual({ "report-agent": "$0.00123457" });
  });

  it("quality_log records the objective's rejections and their reasons", async () => {
    await objectiveFor(q, "qual", chainPlan([{ key: "only" }]));
    const c1 = await claimSession(q, "qual", registry, ALL, PERMS);
    await q.submitOutput(c1.claim, "w-bi", { status: "completed", result: "" }, "trusted");
    await q.reviewVersion({ taskId: c1.claim.taskId, outputVersion: 1, gate: "acceptance_checks", decision: "fail", method: "acceptance_checks", reasons: ["c1: result is empty"], failedCriteria: ["c1"] });
    const c2 = await claimSession(q, "qual", registry, ALL, PERMS);
    const out = (await c2.session.invoke("quality_log", { type: "weekly", period: "2026-W47" })) as { data: any; trust: string };
    expect(out.trust).toBe("untrusted");
    expect(out.data.rejections.value).toBe(1);
    expect(out.data.entries[0]).toMatchObject({ decision: "fail", failedCriteria: ["c1"], reasons: ["c1: result is empty"] });
    expect(out.data.byGate).toEqual({ acceptance_checks: { fail: 1 } });
  });
});

describe("client isolation in storage (ADR-0024)", () => {
  it("one client's task cannot read another client's documents; the project is never a parameter", async () => {
    const a = await draftedAndPublishing("iso-a", sampleReport());
    await a.session.invoke("report_store", { type: "weekly", period: "2026-W47", fromArtifact: (await q.context(a.claim, "w-bi")).inputs[0]!.artifacts[0]! });
    await objectiveFor(q, "iso-b", chainPlan([{ key: "only" }]));
    const b = await claimSession(q, "iso-b", registry, ALL, PERMS);
    // Same type and period: B sees nothing of A's.
    expect(await b.session.invoke("report_render_page", { type: "weekly", period: "2026-W47" })).toMatchObject({ status: "error", message: expect.stringContaining("no stored weekly report") });
    expect(((await b.session.invoke("report_compare", { type: "weekly", periodA: "2026-W47", periodB: "2026-W47" })) as { data: any }).data).toMatchObject({ status: "data_unavailable" });
    const ctxB = await q.context(b.claim, "w-bi");
    const svc = buildTaskServices(q, b.claim, "w-bi", ctxB);
    expect(await svc.documents!.get("report", "weekly/2026-W47")).toBeNull();
    expect(await svc.documents!.list("report")).toEqual([]);
    // Direct table access is not granted to workers at all.
    expect(await asRole(db.pool, "wf_worker", (c) => pgCode(c.query(`SELECT * FROM wf.project_documents`)))).toBe("42501");
    expect(await asRole(db.pool, "wf_worker", (c) => pgCode(c.query(`SELECT * FROM wf.tool_costs`)))).toBe("42501");
  });

  it("document writes name the version they read: a stale write is a conflict, never an overwrite", async () => {
    await objectiveFor(q, "conf", chainPlan([{ key: "only" }]));
    const c = await claimSession(q, "conf", registry, ALL, PERMS);
    const svc = buildTaskServices(q, c.claim, "w-bi", await q.context(c.claim, "w-bi"));
    expect((await svc.documents!.put("note", "k", 0, { a: 1 })).version).toBe(1);
    const err = await svc.documents!.put("note", "k", 0, { a: 2 }).catch((e) => e);
    expect(err).toBeInstanceOf(DocumentConflictError);
    expect(err.currentVersion).toBe(1);
    expect(await pgCode(db.pool.query(`UPDATE wf.project_documents SET content = '{}' WHERE project_id = 'conf'`))).toBe("WF010");
  });
});
