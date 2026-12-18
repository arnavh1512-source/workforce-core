import { describe, expect, it } from "vitest";
import { MemoryLanes } from "../../src/tools/lane.ts";
import { z } from "zod";
import { compileSchema } from "../../src/agents/schema.ts";
import { MemoryEventSink, ToolGateway, untrustedWithWrites } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { FoundApproval, ProblemKind, TaskServices, ToolAdapter } from "../../src/tools/types.ts";
import { SIGNOFFS_FOR_RISK } from "../../src/tools/types.ts";
import { reportProblem } from "../../src/tools/workspace.ts";

/** Improvement pass, batch 5: unattended-run safety (ADR-0026). */
const schema = compileSchema({ type: "object", additionalProperties: false, properties: {} }, "t");
const id = { agentId: "a", projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(["send"]), quarantined: false };

describe("agents report problems; reading failures are 'unreadable'", () => {
  it("report_problem records the report, even after the task read untrusted text (it changes nothing the agent acts on)", async () => {
    const reports: Array<{ kind: ProblemKind; detail: string }> = [];
    const services: TaskServices = { problems: { report: async (kind, detail) => (reports.push({ kind, detail }), { id: reports.length }) } };
    const s = new ToolGateway(new ToolRegistry().register(reportProblem as ToolAdapter), new MemoryEventSink()).openSession(id, ["report_problem"], schema, { services, taintedBy: "fetch_page" });
    expect(await s.invoke("report_problem", { kind: "unreadable", detail: "the orders export could not be parsed" })).toMatchObject({ status: "ok", data: { id: 1, reported: true } });
    expect(await s.invoke("report_problem", { kind: "nothing_found", detail: "x" })).toMatchObject({ status: "refused", refusal: { code: "invalid_input" } });
    expect(reports).toEqual([{ kind: "unreadable", detail: "the orders export could not be parsed" }]);
  });
});

describe("re-check against the live source right before acting", () => {
  const base = {
    description: "Send.", intent: "communicate" as const, inputSchema: z.strictObject({ to: z.string() }), requiredPermissions: ["send"],
    sideEffects: "external_write" as const, requiresApproval: true, idempotency: "native" as const, outputTrust: "trusted" as const, interruptible: false, timeoutMs: 1000,
  };

  it("an approval-gated outside write without a recheck cannot be registered", () => {
    expect(() => new ToolRegistry().register({ ...base, name: "send_x", execute: async () => 1 } as ToolAdapter)).toThrow(/must re-check the item against the live source right before acting/);
  });

  function world(live: { ok: boolean }, risk?: "client_facing" | "bulk_or_money") {
    const sent: string[] = [];
    const requests: Array<{ requiredSignoffs?: number; view: Record<string, unknown> }> = [];
    let approval: (FoundApproval & { actionHash: string }) | null = null;
    const svc: NonNullable<TaskServices["approvals"]> = {
      find: async (h) => (approval && approval.actionHash === h ? approval : null),
      request: async (r) => {
        requests.push({ requiredSignoffs: r.requiredSignoffs, view: r.view });
        approval = { id: "a1", actionHash: r.actionHash, status: "PENDING", consumedAt: null, result: null, contentHash: r.contentHash, decidedContentHash: null, voided: false };
        return { id: "a1" };
      },
      consume: async () => {},
      void: async () => {},
    };
    const tool: ToolAdapter<{ to: string }> = {
      ...base, name: "send_x", ...(risk ? { reviewRisk: risk } : {}),
      recheck: () => (live.ok ? null : { code: "stale_item", message: "The item changed at the source." }),
      execute: async (i) => (sent.push(i.to), { ok: true }),
    };
    const s = new ToolGateway(new ToolRegistry().register(tool as ToolAdapter), new MemoryEventSink()).openSession(id, ["send_x"], schema, { services: { approvals: svc, lane: new MemoryLanes().for("p") } });
    const approve = () => {
      approval!.status = "APPROVED";
      approval!.decidedContentHash = approval!.contentHash;
    };
    return { s, sent, requests, approve, approval: () => approval };
  }

  it("an approved action whose item changed at the source is refused and nothing is done; the approval stays unused", async () => {
    const live = { ok: true };
    const w = world(live);
    expect(await w.s.invoke("send_x", { to: "x" })).toMatchObject({ status: "awaiting_approval" });
    w.approve();
    live.ok = false;
    expect(await w.s.invoke("send_x", { to: "x" })).toMatchObject({ status: "refused", refusal: { code: "stale_item" } });
    expect(w.sent).toEqual([]);
    expect(w.approval()!.consumedAt).toBeNull();
    live.ok = true;
    expect(await w.s.invoke("send_x", { to: "x" })).toMatchObject({ status: "ok" });
    expect(w.sent).toEqual(["x"]);
  });

  it("the number of people who must approve is set by the system from the tool's risk, never by the agent", async () => {
    expect(SIGNOFFS_FOR_RISK).toEqual({ internal: 0, client_facing: 1, bulk_or_money: 2 });
    const one = world({ ok: true });
    await one.s.invoke("send_x", { to: "x" });
    expect(one.requests[0]).toMatchObject({ requiredSignoffs: 1, view: { requiredSignoffs: 1 } });
    const two = world({ ok: true }, "bulk_or_money");
    await two.s.invoke("send_x", { to: "x" });
    expect(two.requests[0]).toMatchObject({ requiredSignoffs: 2 });
    // The input schema is strict: an agent cannot pass a sign-off count.
    expect(await two.s.invoke("send_x", { to: "x", requiredSignoffs: 0 } as never)).toMatchObject({ status: "refused", refusal: { code: "invalid_input" } });
  });
});

describe("a reader of untrusted text never holds tools that write or send", () => {
  it("the shared rule", () => {
    const t = (name: string, outputTrust: string, sideEffects: string) => ({ name, outputTrust, sideEffects });
    expect(untrustedWithWrites([t("read", "untrusted", "none"), t("send", "trusted", "external_write")])).toMatch(/reads untrusted text \(read\) and can also write or send \(send\)/);
    expect(untrustedWithWrites([t("read", "untrusted", "none"), t("calc", "trusted", "none"), t("report", "trusted", "none")])).toBeNull();
    expect(untrustedWithWrites([t("log", "untrusted", "internal_write")])).toBeNull(); // its own write only
    expect(untrustedWithWrites([t("send", "trusted", "external_write")])).toBeNull();
  });
});
