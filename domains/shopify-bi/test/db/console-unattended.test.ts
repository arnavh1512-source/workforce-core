import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Queue } from "../../../../src/queue/queue.ts";
import { reportProblem } from "../../../../src/tools/workspace.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { hashPassword } from "../../src/console/auth.ts";
import { buildHost } from "../../src/console/host-builder.ts";
import { ConsoleServer } from "../../src/console/server.ts";
import { TestRunner } from "../../src/console/test-runs.ts";
import type { BiHost } from "../../src/host.ts";
import { actionTools } from "../../src/tools/actions.ts";
import { computeTools } from "../../src/tools/compute.ts";
import { registryOf } from "../helpers.ts";
import { chainPlan, claimSession, objectiveFor } from "./bi-helpers.ts";
import { ConsoleClient } from "./console-helpers.ts";

/** Improvement pass, batch 5: unattended-run safety in the console (ADR-0026). */
const PW = "correct horse battery staple";
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
let db: TestDb, q: Queue, dir: string, clients: ClientRegistry, host: BiHost, runner: TestRunner, server: ConsoleServer, base: string;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
  dir = await mkdtemp(join(tmpdir(), "wf-ua-"));
  clients = new ClientRegistry();
  clients.add({ ...DEMO, id: "ua", name: "UA", dataSource: { kind: "fake", seed: 11 } });
  for (const c of clients.all()) await writeFile(join(dir, `${c.id}.json`), JSON.stringify(c));
  host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  server = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});
const login = async () => {
  const c = new ConsoleClient(base);
  expect(await c.login("owner", PW)).toBe(303);
  return c;
};

describe("problems reported by agents land on Needs-me", () => {
  it("a report is shown (untrusted, masked) and a person resolves it with a note", async () => {
    await objectiveFor(q, "ua", chainPlan([{ key: "only" }]));
    const { session } = await claimSession(q, "ua", registryOf([reportProblem as never]), ["report_problem"], []);
    expect(await session.invoke("report_problem", { kind: "check_wrong", detail: "c1 expects Total: 999 but the data sums to 412 <script>x</script> call +919876543210" })).toMatchObject({ status: "ok" });
    const c = await login();
    let page = await c.get("/");
    expect(page.text).toContain("Problems reported by agents");
    expect(page.text).toContain("check_wrong");
    expect(page.text).not.toContain("<script>x");
    expect(page.text).not.toContain("+919876543210");
    const id = /action="\/problems\/(\d+)\/resolve"/.exec(page.text)![1]!;
    expect((await c.post(`/problems/${id}/resolve`, { note: " " })).status).toBe(400);
    expect((await c.post(`/problems/${id}/resolve`, { note: "the criterion was wrong; plan fixed" })).status).toBe(303);
    page = await c.get("/");
    expect(page.text).not.toContain(`/problems/${id}/resolve`);
    expect((await db.pool.query(`SELECT resolution FROM wf.problem_reports WHERE id = $1`, [id])).rows[0].resolution).toBe("the criterion was wrong; plan fixed");
  });
});

describe("maybe sent: a person decides; nothing is resent automatically", () => {
  async function ambiguousSend(opKey: string) {
    await objectiveFor(q, "ua", chainPlan([{ key: "only" }]));
    const first = await claimSession(q, "ua", registryOf([]), [], []);
    expect((await q.ledgerBegin(first.claim, "w-bi", opKey, "send_whatsapp_report", "h")).state).toBe("new");
    // The send started; its result was lost. The ledger says "in doubt" and the task is blocked.
    await q.block(first.claim, "w-bi", "ambiguous_side_effect", "send_whatsapp_report may or may not have run");
    return first.claim.taskId;
  }

  it("'it was sent': the operation is recorded as done; the retried task replays it and never sends again", async () => {
    const op = "a".repeat(64);
    const task = await ambiguousSend(op);
    const c = await login();
    const page = await c.get("/");
    expect(page.text).toContain("Maybe sent: a person decides (nothing is resent automatically)");
    expect(page.text).toContain(`/maybe-sent/${op}/decide`);
    expect((await c.post(`/maybe-sent/${op}/decide`, { outcome: "sent", note: "" })).status).toBe(400);
    expect((await c.post(`/maybe-sent/${op}/decide`, { outcome: "sent", note: "the owner confirmed they got it" })).status).toBe(303);
    expect((await db.pool.query(`SELECT status FROM wf.tasks WHERE id = $1`, [task])).rows[0].status).toBe("READY");
    const again = await claimSession(q, "ua", registryOf([]), [], []);
    expect(again.claim.taskId).toBe(task);
    expect(await q.ledgerBegin(again.claim, "w-bi", op, "send_whatsapp_report", "h")).toMatchObject({ state: "done" });
  });

  it("'it was not sent': the retried task may send once", async () => {
    const op = "b".repeat(64);
    const task = await ambiguousSend(op);
    const c = await login();
    await c.get("/");
    expect((await c.post(`/maybe-sent/${op}/decide`, { outcome: "not_sent", note: "provider log shows no delivery" })).status).toBe(303);
    const again = await claimSession(q, "ua", registryOf([]), [], []);
    expect(again.claim.taskId).toBe(task);
    expect(await q.ledgerBegin(again.claim, "w-bi", op, "send_whatsapp_report", "h")).toMatchObject({ state: "retry" });
  });

  it("without a person, the in-doubt operation is never re-run", async () => {
    const op = "c".repeat(64);
    await objectiveFor(q, "ua", chainPlan([{ key: "only" }]));
    const first = await claimSession(q, "ua", registryOf([]), [], []);
    await q.ledgerBegin(first.claim, "w-bi", op, "send_whatsapp_report", "h");
    expect(await q.ledgerBegin(first.claim, "w-bi", op, "send_whatsapp_report", "h")).toMatchObject({ state: "in_doubt" });
  });
});

describe("human review scaled by risk, set by the system", () => {
  async function bulkSendApproval() {
    const registry = registryOf([...actionTools(host), ...computeTools(host)]);
    const tools = ["draft_whatsapp_winback", "send_approved_draft"];
    const perms = ["drafts:write", "messages:send_whatsapp"];
    await objectiveFor(q, "ua", chainPlan([{ key: "only" }]));
    const t = await claimSession(q, "ua", registry, tools, perms);
    const d = (await t.session.invoke("draft_whatsapp_winback", { asOf: "2027-02-15", lapsedDays: 30, offerId: "ten_off" })) as { data: { key: string; version: number } };
    const r = (await t.session.invoke("send_approved_draft", { proposalKey: d.data.key, version: d.data.version })) as { approvalId: string };
    return r.approvalId;
  }
  const hashOf = async (id: string) => (await db.pool.query(`SELECT content_hash FROM wf.approvals WHERE id = $1`, [id])).rows[0].content_hash as string;

  it("a bulk send needs two people: the system sets it; observe mode lets one approve and records that two would be needed", async () => {
    const id = await bulkSendApproval();
    expect((await db.pool.query(`SELECT required_signoffs FROM wf.approvals WHERE id = $1`, [id])).rows[0].required_signoffs).toBe(2);
    const c = await login();
    await c.get(`/approvals/${id}`);
    expect((await c.post(`/approvals/${id}/approve`, { content_hash: await hashOf(id) })).status).toBe(303);
    expect((await db.pool.query(`SELECT status FROM wf.approvals WHERE id = $1`, [id])).rows[0].status).toBe("APPROVED");
  });

  it("enforce: one sign-off waits; the database refuses an approval with too few; a second person completes it; an agent cannot sign off", async () => {
    await q.setGateMode("risk_review", "enforce", "test: promoted by a person");
    try {
      const id = await bulkSendApproval();
      const h = await hashOf(id);
      const c = await login();
      await c.get(`/approvals/${id}`);
      const first = await c.post(`/approvals/${id}/approve`, { content_hash: h });
      expect(first.status).toBe(202);
      expect(first.text).toContain("Signed off (1 of 2)");
      expect((await db.pool.query(`SELECT status FROM wf.approvals WHERE id = $1`, [id])).rows[0].status).toBe("PENDING");
      // Straight to the database with one sign-off: refused.
      await expect(asRoleCommit(db.pool, "wf_human", (x) => x.query(`UPDATE wf.approvals SET status = 'APPROVED', decided_operator = 'owner', decided_content_hash = content_hash, rationale = 'x' WHERE id = $1`, [id]))).rejects.toMatchObject({ code: "WF101" });
      // An agent (the worker role) cannot sign off.
      await expect(asRoleCommit(db.pool, "wf_worker", (x) => x.query(`INSERT INTO wf.approval_signoffs (approval_id, operator, content_hash) VALUES ($1, 'agent', $2)`, [id, h]))).rejects.toThrow(/permission denied/);
      // A second person signs off; then the approval goes through.
      await asRoleCommit(db.pool, "wf_human", (x) => x.query(`INSERT INTO wf.approval_signoffs (approval_id, operator, content_hash) VALUES ($1, 'second-person', $2)`, [id, h]));
      expect((await c.post(`/approvals/${id}/approve`, { content_hash: h })).status).toBe(303);
      expect((await db.pool.query(`SELECT status FROM wf.approvals WHERE id = $1`, [id])).rows[0].status).toBe("APPROVED");
      // The sign-off count cannot be lowered afterwards.
      await expect(db.pool.query(`UPDATE wf.approvals SET required_signoffs = 1 WHERE id = $1`, [id])).rejects.toThrow();
    } finally {
      await q.setGateMode("risk_review", "observe", "test: back to observe");
    }
  });
});

describe("security alerts (add-on E): shown at once, acknowledged by a person with a note", () => {
  it("lists a honeytoken alert by its hint only; acknowledging needs a note", async () => {
    await db.pool.query(`INSERT INTO wf.security_alerts (kind, project_id, detail) VALUES ('honeytoken', 'ua', '{"area": "hostname", "hint": "hostname:k7…(18)", "where": "tool_result", "agent": "prober"}')`);
    const c = await login();
    let page = await c.get("/alerts");
    expect(page.text).toContain("Security alerts");
    expect(page.text).toContain("hostname:k7…(18)");
    expect(page.text).toContain("Its whole objective was stopped");
    const id = /action="\/alerts\/(\d+)\/acknowledge"/.exec(page.text)![1]!;
    expect((await c.post(`/alerts/${id}/acknowledge`, { note: " " })).status).toBe(400);
    expect((await c.post(`/alerts/${id}/acknowledge`, { note: "the decoy folder was mounted by mistake; fixed" })).status).toBe(303);
    page = await c.get("/alerts");
    expect(page.text).not.toContain(`/alerts/${id}/acknowledge`);
    expect(page.text).toContain("the decoy folder was mounted by mistake; fixed");
  });
});
