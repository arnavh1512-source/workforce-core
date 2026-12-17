import { describe, expect, it } from "vitest";
import { compileSchema } from "../../src/agents/schema.ts";
import { MemoryEventSink, ToolGateway } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { TaskServices } from "../../src/tools/types.ts";
import { WORKSPACE_TOOLS } from "../../src/tools/workspace.ts";

function session(trust: "trusted" | "untrusted") {
  const reg = new ToolRegistry();
  for (const t of WORKSPACE_TOOLS) reg.register(t as never);
  const services: TaskServices = {
    artifacts: {
      create: async () => ({ version: 1 }),
      write: async () => ({ version: 2 }),
      read: async (name) => ({ name, version: 1, headVersion: 1, content: "x", trust }),
    },
    messages: { send: async () => ({ id: 1 }) },
  };
  return new ToolGateway(reg, new MemoryEventSink()).openSession(
    { agentId: "a", projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(["artifacts:read", "artifacts:write", "messages:send"]), quarantined: false },
    ["artifact_read", "artifact_write", "send_message"],
    compileSchema({ type: "object", additionalProperties: false, properties: {} }, "test"),
    { services },
  );
}

describe("per-result trust", () => {
  it("reading an untrusted artifact version taints the session; a trusted one does not", async () => {
    const bad = session("untrusted");
    expect(await bad.invoke("artifact_read", { name: "n" })).toMatchObject({ status: "ok", trust: "untrusted" });
    expect(bad.tainted).toBe(true);
    expect(await bad.invoke("artifact_write", { name: "n", expectedVersion: 1, content: "y" })).toMatchObject({ status: "refused", refusal: { code: "tainted" } });
    const good = session("trusted");
    expect(await good.invoke("artifact_read", { name: "n" })).toMatchObject({ status: "ok", trust: "trusted" });
    expect(good.tainted).toBe(false);
    expect(await good.invoke("artifact_write", { name: "n", expectedVersion: 1, content: "y" })).toMatchObject({ status: "ok" });
  });
});
