import { describe, expect, it } from "vitest";
import { MemoryLanes } from "../../src/tools/lane.ts";
import { z } from "zod";
import { compileSchema } from "../../src/agents/schema.ts";
import { fingerprint } from "../../src/core/canonical.ts";
import { MemoryEventSink, ToolGateway } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { FoundApproval, TaskServices, ToolAdapter } from "../../src/tools/types.ts";

/** An approval store in memory, with the same rules the database applies (ADR-0025). */
function world() {
  const state = { message: "Hello Asha", sent: [] as string[] };
  const approvals = new Map<string, FoundApproval & { actionHash: string }>();
  const voids: string[] = [];
  let n = 0;
  const svc: NonNullable<TaskServices["approvals"]> = {
    find: async (h) => [...approvals.values()].filter((a) => a.actionHash === h).at(-1) ?? null,
    request: async (r) => {
      const id = `a${++n}`;
      approvals.set(id, { id, actionHash: r.actionHash, status: "PENDING", consumedAt: null, result: null, contentHash: r.contentHash, decidedContentHash: null, voided: false });
      return { id };
    },
    consume: async (id, result) => {
      const a = approvals.get(id)!;
      a.consumedAt = "now";
      a.result = result;
    },
    void: async (id) => {
      approvals.get(id)!.voided = true;
      voids.push(id);
    },
  };
  /** A person decides what they were shown: the request's content hash. */
  const decide = (id: string, status: "APPROVED" | "REJECTED") => {
    const a = approvals.get(id)!;
    a.status = status;
    a.decidedContentHash = status === "APPROVED" ? a.contentHash : null;
  };
  const send: ToolAdapter<{ to: string }> = {
    name: "send_note", description: "Send a note.", intent: "communicate", inputSchema: z.strictObject({ to: z.string() }), requiredPermissions: ["send"],
    sideEffects: "external_write", requiresApproval: true, idempotency: "native", outputTrust: "trusted", interruptible: false, timeoutMs: 1000,
    recheck: () => null, // batch 5.3: an approval-gated outside write re-checks before acting
    // The content is read at call time: it can change between approval and send.
    actionContent: async (input) => ({ content: { to: input.to, body: state.message }, view: { recipient: input.to, body: state.message }, summary: `to ${input.to}: ${state.message}` }),
    execute: async (input) => {
      state.sent.push(`${input.to}: ${state.message}`);
      return { ok: true };
    },
  };
  const session = new ToolGateway(new ToolRegistry().register(send as ToolAdapter), new MemoryEventSink()).openSession(
    { agentId: "a", projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(["send"]), quarantined: false },
    ["send_note"],
    compileSchema({ type: "object", additionalProperties: false, properties: {} }, "t"),
    { services: { approvals: svc, lane: new MemoryLanes().for("p") } },
  );
  return { state, approvals, voids, decide, session };
}

describe("approvals bound to the exact content (ADR-0025)", () => {
  it("requests approval of the exact content, records its hash, and sends it once after approval", async () => {
    const w = world();
    const r = (await w.session.invoke("send_note", { to: "+910000000001" })) as { status: string; approvalId: string };
    expect(r.status).toBe("awaiting_approval");
    expect(w.approvals.get(r.approvalId)!.contentHash).toBe(fingerprint({ to: "+910000000001", body: "Hello Asha" }));
    w.decide(r.approvalId, "APPROVED");
    expect(await w.session.invoke("send_note", { to: "+910000000001" })).toMatchObject({ status: "ok" });
    expect(await w.session.invoke("send_note", { to: "+910000000001" })).toMatchObject({ status: "ok" }); // already used: not sent again
    expect(w.state.sent).toEqual(["+910000000001: Hello Asha"]);
  });

  it("content changed after approval: the approval is void and nothing is sent; a new approval is requested next time", async () => {
    const w = world();
    const r = (await w.session.invoke("send_note", { to: "+910000000001" })) as { approvalId: string };
    w.decide(r.approvalId, "APPROVED");
    w.state.message = "Hello Asha, here is 90% off"; // edited after the person approved
    expect(await w.session.invoke("send_note", { to: "+910000000001" })).toMatchObject({ status: "refused", refusal: { code: "approval_void" } });
    expect(w.voids).toEqual([r.approvalId]);
    expect(w.state.sent).toEqual([]);
    const again = (await w.session.invoke("send_note", { to: "+910000000001" })) as { status: string; approvalId: string };
    expect(again.status).toBe("awaiting_approval");
    expect(again.approvalId).not.toBe(r.approvalId);
  });

  it("a rejected action with the same content is refused; nothing is sent", async () => {
    const w = world();
    const r = (await w.session.invoke("send_note", { to: "+910000000001" })) as { approvalId: string };
    w.decide(r.approvalId, "REJECTED");
    expect(await w.session.invoke("send_note", { to: "+910000000001" })).toMatchObject({ status: "refused", refusal: { code: "approval_rejected" } });
    expect(w.state.sent).toEqual([]);
  });
});
