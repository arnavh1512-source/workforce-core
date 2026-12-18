import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../../src/tools/types.ts";
import { fakeWeb } from "../../src/fakes.ts";
import { salesReadTools } from "../../src/tools.ts";

describe("search_businesses keeps its own limit", () => {
  it("adds at most `limit` leads even if a directory returns more", async () => {
    const added: unknown[] = [];
    const tool = salesReadTools({ fetcher: fakeWeb().fetcher, directory: { search: async () => Array.from({ length: 40 }, (_, i) => ({ name: `Clinic ${i}`, category: "clinic", city: "Ahmedabad", sourceUrl: `https://d.example.in/${i}` })) } }).find((t) => t.name === "search_businesses")!;
    const ctx = { identity: { agentId: "a", projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set<string>(), quarantined: false }, signal: new AbortController().signal, services: { domain: { call: async (_fn: string, args: readonly unknown[]) => (added.push(args[0]), `id-${added.length}`) } } } as unknown as ToolContext;
    const r = (await tool.execute({ category: "clinic", city: "Ahmedabad", limit: 5 }, ctx)) as { leads: unknown[] };
    expect(r.leads).toHaveLength(5);
    expect(added).toHaveLength(5);
  });
});
