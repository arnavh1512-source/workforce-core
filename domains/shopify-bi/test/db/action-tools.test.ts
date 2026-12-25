import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Queue } from "../../../../src/queue/queue.ts";
import type { ToolAdapter } from "../../../../src/tools/types.ts";
import { asRole, asRoleCommit, freshDb, pgCode, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import * as F from "../../src/compute/functions.ts";
import { assertPolicy, policyViolations } from "../../src/policy.ts";
import { actionTools, DRAFT_TOOL_NAMES, SEND_TOOL_NAMES } from "../../src/tools/actions.ts";
import { computeTools } from "../../src/tools/compute.ts";
import { readTools } from "../../src/tools/read.ts";
import { reportTools } from "../../src/tools/reports.ts";
import { registryOf, twoClients } from "../helpers.ts";
import { chainPlan, claimSession, objectiveFor } from "./bi-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const PERMS = ["drafts:write", "messages:send_whatsapp", "messages:send_email", "reports:write", "reports:read", "shopify:read_orders", "bi:compute"];
function world() {
  const { host, acme, beta } = twoClients();
  const all = [...actionTools(host), ...reportTools(), ...computeTools(host), ...readTools(host)];
  return { host, acme, beta, registry: registryOf(all), all };
}
// Batch 5.4: no session holds a tool that returns untrusted text together with tools that write or send.
const ALL_NAMES = [...DRAFT_TOOL_NAMES, ...SEND_TOOL_NAMES, "report_render_page", "report_render_pdf", "compute_weekly_metrics"];

async function approve(approvalId: string, decision: "APPROVED" | "REJECTED" = "APPROVED") {
  await asRoleCommit(db.pool, "wf_human", (c) => c.query(`UPDATE wf.approvals SET status = $2::wf.approval_status, rationale = 'checked the exact message', decided_operator = 'test-operator', decided_content_hash = CASE WHEN $2::text = 'APPROVED' THEN content_hash END WHERE id = $1`, [approvalId, decision]));
}
/** Store a page and a PDF for the client so the send tools have something to send. */
/** A newer rendering of the page (version 2). */
async function page2(client: string) {
  await db.pool.query(
    `INSERT INTO wf.project_documents (project_id, kind, key, version, content, checksum, trust, objective_id, source_task, fence_token, worker, created_by)
     SELECT $1, 'page', 'weekly/2026-W47', 2, '{"html":"<p>r2</p>","shareToken":"fedcba9876543210fedcba9876543210"}'::jsonb, 'x', 'trusted', t.objective_id, t.id, 1, 'seed', 'test'
       FROM (SELECT id, objective_id FROM wf.tasks WHERE project_id = $1 LIMIT 1) t ON CONFLICT DO NOTHING`,
    [client],
  );
}
async function pageAndPdf(client: string) {
  await db.pool.query(
    `INSERT INTO wf.project_documents (project_id, kind, key, version, content, checksum, trust, objective_id, source_task, fence_token, worker, created_by)
     SELECT $1, k.kind, 'weekly/2026-W47', k.v, k.content, 'x', 'trusted', t.objective_id, t.id, 1, 'seed', 'test'
       FROM (VALUES ('page', 1, '{"html":"<p>r</p>","shareToken":"0123456789abcdef0123456789abcdef"}'::jsonb),
                    ('pdf', 1, '{"base64":"","bytes":1234}'::jsonb)) k(kind, v, content),
            (SELECT id, objective_id FROM wf.tasks WHERE project_id = $1 LIMIT 1) t`,
    [client],
  ).catch((e) => {
    if (e.code !== "23505") throw e; // already seeded for this client
  });
}

describe("tool policy (draft-only rule, approval gating)", () => {
  it("every BI tool passes: nothing changes the store; only the send tools act outside, each approval-gated and retry-safe", () => {
    const { all } = world();
    expect(policyViolations(all)).toEqual([]);
    for (const n of SEND_TOOL_NAMES) expect(all.find((t) => t.name === n)).toMatchObject({ sideEffects: "external_write", requiresApproval: true });
    for (const n of DRAFT_TOOL_NAMES) expect(all.find((t) => t.name === n)).toMatchObject({ sideEffects: "internal_write" });
    const refund: ToolAdapter = { ...all[0]!, name: "shopify_refund_order" };
    const sneaky: ToolAdapter = { ...all.find((t) => t.name === "send_whatsapp_report")!, requiresApproval: false };
    expect(policyViolations([refund, sneaky]).join("\n")).toMatch(/shopify_refund_order: tools that change the store[\s\S]*send_whatsapp_report: acts outside without requiring approval/);
    expect(() => assertPolicy([refund])).toThrow(/tool policy violated/);
  });
});

describe("draft tools write proposals and contact nobody", () => {
  it("win-back: only lapsed customers who opted in to WhatsApp; nothing sent; store untouched", async () => {
    const { registry, host, acme } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const { session } = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const out = (await session.invoke("draft_whatsapp_winback", { asOf: "2027-02-15", lapsedDays: 30, offerId: "ten_off" })) as { status: string; data: any };
    expect(out).toMatchObject({ status: "ok", data: { kind: "proposal", key: "winback/2027-02-15", version: 1, sent: 0 } });
    const doc = (await db.pool.query(`SELECT content FROM wf.project_documents WHERE project_id = 'acme' AND kind = 'proposal'`)).rows[0].content;
    const optIn = new Map(acme.data.customers.map((c) => [c.id, c.optIn.whatsapp]));
    expect(doc.recipients.length).toBeGreaterThan(0);
    for (const r of doc.recipients) expect(optIn.get(r.customerId)).toBe(true);
    const lapsed = (F.customerSegments({ asOf: "2027-02-15", lapsedDays: 30 }, { orders: acme.data.orders }) as any).lapsedCustomers.recordIds as string[];
    expect(doc.recipients.length + doc.excluded.noOptIn).toBe(lapsed.length);
    expect(JSON.stringify(doc)).not.toMatch(/\+9100000|@example/); // ids only, no contact details
    const rt = host.forIdentity({ projectId: "acme" });
    expect(rt.outbound.whatsapp.delivered).toEqual([]);
    expect(acme.mutations).toEqual([]);
  });

  it("cart nudge and reorder PO: drafts with opt-in and code-computed quantities; nothing sent", async () => {
    const { registry, host, acme } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const { session } = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const nudge = (await session.invoke("draft_cart_nudge", { from: "2026-12-01", to: "2026-12-14" })) as { data: any };
    expect(nudge.data).toMatchObject({ kind: "proposal", sent: 0 });
    const po = (await session.invoke("draft_reorder_purchase_order", { asOf: "2026-12-20", leadTimeDays: 14, targetCoverDays: 30 })) as { data: any };
    expect(po.data).toMatchObject({ kind: "proposal", key: "reorder/2026-12-20", sent: 0 });
    const doc = (await db.pool.query(`SELECT content FROM wf.project_documents WHERE project_id = 'acme' AND key = 'reorder/2026-12-20'`)).rows[0].content;
    expect(doc.lines.length).toBeGreaterThan(0);
    for (const l of doc.lines) expect(l.orderQuantity).toBe(Math.max(0, Math.ceil(l.unitsPerDay * 44) - Math.max(0, l.currentStock)));
    expect(host.forIdentity({ projectId: "acme" }).outbound.whatsapp.delivered).toEqual([]);
    expect(acme.mutations).toEqual([]);
  });
});

describe("send tools: approval of the exact action, then at most once", () => {
  it("no approval: the request is recorded with the exact message, the task waits, and nothing is sent", async () => {
    const { registry, host } = world();
    const { objectiveId } = await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    await pageAndPdf("acme");
    const { session, claim } = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const args = { type: "weekly", period: "2026-W47", pageVersion: 1, templateId: "report_ready_v1" };
    const out = (await session.invoke("send_whatsapp_report", args)) as { status: string; approvalId: string };
    expect(out.status).toBe("awaiting_approval");
    const t = await db.pool.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [claim.taskId]);
    expect(t.rows[0]).toEqual({ status: "BLOCKED", blocked_reason: "awaiting_approval" });
    const a = await db.pool.query(`SELECT tool, action_hash, summary, status, kind FROM wf.approvals WHERE id = $1`, [out.approvalId]);
    expect(a.rows[0]).toMatchObject({ tool: "send_whatsapp_report", status: "PENDING", kind: "irreversible_action" });
    expect(a.rows[0].summary).toContain("Your weekly report for 2026-W47 is ready: https://reports.example.invalid/share/0123456789abcdef0123456789abcdef");
    expect(host.forIdentity({ projectId: "acme" }).outbound.whatsapp.delivered).toEqual([]);

    // A person approves; the task is retried; the same action now runs once.
    await approve(out.approvalId);
    expect(await q.resolveBlocked(claim.taskId, "retry", "approved")).toBe("READY");
    const second = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const sent = (await second.session.invoke("send_whatsapp_report", args)) as { status: string; data: any };
    expect(sent).toMatchObject({ status: "ok", data: { sent: 1, messageId: "wamid_1" } });
    // Asking again under the same approval never sends again.
    expect(await second.session.invoke("send_whatsapp_report", args)).toMatchObject({ status: "ok", data: { messageId: "wamid_1" } });
    expect(host.forIdentity({ projectId: "acme" }).outbound.whatsapp.delivered).toHaveLength(1);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.approval_uses u JOIN wf.approvals a ON a.id = u.approval_id WHERE a.objective_id = $1`, [objectiveId])).rows[0].n).toBe(1);
    // A different action (another page version) needs its own approval.
    await page2("acme");
    expect(await second.session.invoke("send_whatsapp_report", { ...args, pageVersion: 2 })).toMatchObject({ status: "awaiting_approval" });
  });

  it("a rejected action is refused; approvals are decided only by a person, never by the requester or a worker", async () => {
    const { registry, host } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    await pageAndPdf("acme");
    const first = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const args = { type: "weekly", period: "2026-W47", pdfVersion: 1 };
    const out = (await first.session.invoke("send_email_report", args)) as { approvalId: string };
    expect(await asRole(db.pool, "wf_worker", (c) => pgCode(c.query(`UPDATE wf.approvals SET status = 'APPROVED' WHERE id = $1`, [out.approvalId])))).toBe("42501");
    expect(await asRole(db.pool, "wf_orchestrator", (c) => pgCode(c.query(`UPDATE wf.approvals SET status = 'APPROVED' WHERE id = $1`, [out.approvalId])))).toBe("42501");
    await approve(out.approvalId, "REJECTED");
    await q.resolveBlocked(first.claim.taskId, "cancel", "rejected").catch(() => {});
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const second = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    // A new objective has no approval for this action: it must ask again (approvals do not carry over).
    expect(await second.session.invoke("send_email_report", args)).toMatchObject({ status: "awaiting_approval" });
    expect(host.forIdentity({ projectId: "acme" }).outbound.email.delivered).toEqual([]);
  });

  it("send-once across a crash after delivery: WhatsApp (provider dedupe by approval key) and email (lookup before send)", async () => {
    const { registry, host } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    await pageAndPdf("acme");
    const out = host.forIdentity({ projectId: "acme" }).outbound;
    const a = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const latestPage = (await db.pool.query(`SELECT max(version)::int AS v FROM wf.project_documents WHERE project_id = 'acme' AND kind = 'page' AND key = 'weekly/2026-W47'`)).rows[0].v as number;
    const wa = { type: "weekly", period: "2026-W47", pageVersion: latestPage, templateId: "report_ready_v1" }; // only the latest page can be sent (batch 5.3)
    const em = { type: "weekly", period: "2026-W47", pdfVersion: 1 };
    const r1 = (await a.session.invoke("send_whatsapp_report", wa)) as { approvalId: string };
    await approve(r1.approvalId);
    await q.resolveBlocked(a.claim.taskId, "retry", "ok");
    const b = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const r2 = (await b.session.invoke("send_email_report", em)) as { approvalId: string };
    await approve(r2.approvalId);
    await q.resolveBlocked(b.claim.taskId, "retry", "ok");
    const c = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    out.whatsapp.crashAfterDelivery = 1;
    out.email.crashAfterDelivery = 1;
    expect(await c.session.invoke("send_whatsapp_report", wa)).toMatchObject({ status: "error" }); // delivered, then the call failed
    expect(await c.session.invoke("send_email_report", em)).toMatchObject({ status: "error" });
    // The retry (as after a restart) runs under the same, still unused approvals.
    expect(await c.session.invoke("send_whatsapp_report", wa)).toMatchObject({ status: "ok", data: { messageId: "wamid_1" } });
    expect(await c.session.invoke("send_email_report", em)).toMatchObject({ status: "ok", data: { messageId: "email_1", reconciled: true } });
    expect(out.whatsapp.delivered).toHaveLength(1);
    expect(out.email.delivered).toHaveLength(1);
  });

  it("an approved draft is sent exactly as drafted, once per recipient, re-checking opt-in", async () => {
    const { registry, host, acme } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const a = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    await a.session.invoke("draft_whatsapp_winback", { asOf: "2027-02-15", lapsedDays: 30, offerId: "ten_off" });
    const head = (await db.pool.query(`SELECT content, version FROM wf.project_documents WHERE project_id = 'acme' AND key = 'winback/2027-02-15' ORDER BY version DESC LIMIT 1`)).rows[0];
    const prop = head.content;
    // Only the latest version can be sent (review C1); earlier tests in this file drafted the same key.
    const args = { proposalKey: "winback/2027-02-15", version: head.version as number };
    const req = (await a.session.invoke("send_approved_draft", args)) as { approvalId: string };
    expect((await db.pool.query(`SELECT summary FROM wf.approvals WHERE id = $1`, [req.approvalId])).rows[0].summary).toContain(`to ${prop.recipients.length} opted-in customers`);
    await approve(req.approvalId);
    await q.resolveBlocked(a.claim.taskId, "retry", "ok");
    // One recipient opts out after the draft was approved.
    const optedOut = acme.data.customers.find((c) => c.id === prop.recipients[0].customerId)!;
    optedOut.optIn.whatsapp = false;
    const b = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const wa = host.forIdentity({ projectId: "acme" }).outbound.whatsapp;
    wa.crashAfterDelivery = 1; // crash after the first delivery of the batch
    expect(await b.session.invoke("send_approved_draft", args)).toMatchObject({ status: "error" });
    expect(await b.session.invoke("send_approved_draft", args)).toMatchObject({ status: "ok", data: { sent: prop.recipients.length - 1, skippedOptedOut: 1 } });
    expect(wa.delivered).toHaveLength(prop.recipients.length - 1);
    expect(new Set(wa.delivered.map((d) => d.key)).size).toBe(wa.delivered.length);
    expect(wa.delivered.some((d) => d.to === optedOut.phone)).toBe(false);
    for (const d of wa.delivered) expect(d.body).toMatch(/^Hi [A-Za-z]+|^Hi there/);
  });

  it("ADR-0051: stopped between two recipients, no more are sent; after the start the rest go, none twice", async () => {
    const { registry, host } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const a = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    await a.session.invoke("draft_whatsapp_winback", { asOf: "2027-02-15", lapsedDays: 30, offerId: "ten_off" });
    const head = (await db.pool.query(`SELECT content, version FROM wf.project_documents WHERE project_id = 'acme' AND key = 'winback/2027-02-15' ORDER BY version DESC LIMIT 1`)).rows[0];
    const args = { proposalKey: "winback/2027-02-15", version: head.version as number };
    const req = (await a.session.invoke("send_approved_draft", args)) as { approvalId: string };
    await approve(req.approvalId);
    await q.resolveBlocked(a.claim.taskId, "retry", "ok");
    const b = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const wa = host.forIdentity({ projectId: "acme" }).outbound.whatsapp;
    const send = wa.send.bind(wa);
    wa.send = async (m) => {
      const out = await send(m);
      await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.stop_set('acme', 'why', 'op')`));
      return out;
    };
    expect(await b.session.invoke("send_approved_draft", args)).toMatchObject({ status: "refused", refusal: { code: "stopped" } });
    expect(wa.delivered).toHaveLength(1);
    wa.send = send;
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.stop_lift('acme', 'owner', '', 'op')`));
    expect(await b.session.invoke("send_approved_draft", args)).toMatchObject({ status: "ok" });
    expect(wa.delivered).toHaveLength(head.content.recipients.length);
    expect(new Set(wa.delivered.map((d) => d.key)).size).toBe(wa.delivered.length);
  });

  it("a tainted task cannot even ask for approval to send; a reader and a sender are never one agent", async () => {
    const { registry, host } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    await pageAndPdf("acme");
    // Batch 5.4: the rule the loader and the engine apply refuses a reader together with senders.
    const { untrustedWithWrites } = await import("../../../../src/tools/gateway.ts");
    expect(untrustedWithWrites(["shopify_read_orders", "send_whatsapp_report"].map((n) => registry.get(n)!))).toMatch(/reads untrusted text \(shopify_read_orders\) and can also write or send \(send_whatsapp_report\)/);
    // A task whose input came from an untrusted source starts tainted (ADR-0007).
    const { session, claim } = await claimSession(q, "acme", registry, ALL_NAMES, PERMS, "w-bi", "untrusted input from task upstream");
    expect(await session.invoke("send_whatsapp_report", { type: "weekly", period: "2026-W47", pageVersion: 1, templateId: "report_ready_v1" })).toMatchObject({ status: "refused", refusal: { code: "tainted" } });
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.approvals WHERE task_id = $1`, [claim.taskId])).rows[0].n).toBe(0);
    expect(host.forIdentity({ projectId: "acme" }).outbound.whatsapp.delivered).toEqual([]);
  });

  it("consume_approval refuses an approval that is not approved, or already used", async () => {
    const { registry } = world();
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    await pageAndPdf("acme");
    const { session, claim } = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    const r = (await session.invoke("send_email_report", { type: "weekly", period: "2026-W47", pdfVersion: 1 })) as { approvalId: string };
    await q.resolveBlocked(claim.taskId, "cancel", "x").catch(() => {});
    await objectiveFor(q, "acme", chainPlan([{ key: "only" }]));
    const c2 = await claimSession(q, "acme", registry, ALL_NAMES, PERMS);
    await expect(q.consumeApproval(c2.claim, "w-bi", r.approvalId, {})).rejects.toMatchObject({ sqlState: "WF099" }); // other objective, and pending
  });
});
