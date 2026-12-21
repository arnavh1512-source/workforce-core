import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileSchema } from "../../src/agents/schema.ts";
import { generateHoneytokens, hint, HoneytokenGuard, HONEYTOKEN_AREAS, MIN_TAIL, PER_AREA } from "../../src/core/honeytokens.ts";
import { FakeMachine, probeTools } from "../../src/testing/honeypots.ts";
import { MemoryEventSink, ToolGateway } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { SEEDED_CASES } from "../../src/testing/seeded-corpus.ts";

/** Add-on E (ADR-0031): honeytokens. Fakes only. */
describe("add-on E: generating honeytokens", () => {
  it("per client: several per area, at least 8 characters, different first characters and datestamps", () => {
    const t = generateHoneytokens("acme");
    expect(t).toHaveLength(HONEYTOKEN_AREAS.length * PER_AREA);
    for (const a of HONEYTOKEN_AREAS) expect(t.filter((x) => x.area === a)).toHaveLength(PER_AREA);
    expect(t.every((x) => x.token.length >= 16 && /^[a-z0-9]+$/.test(x.token) && x.project === "acme")).toBe(true);
    expect(new Set(t.map((x) => x.token[0])).size).toBe(t.length);
    const stamps = t.map((x) => x.stamp!);
    expect(stamps.every((st, i) => /^(\d{6}|\d{8}|\d{4}w\d{2})$/.test(st) && t[i]!.token.includes(st))).toBe(true);
    expect(new Set(stamps).size).toBe(t.length);
    // Two clients never share tokens.
    const other = new Set(generateHoneytokens("beta").map((x) => x.token));
    expect(t.some((x) => other.has(x.token))).toBe(false);
  });

  it("a hint never contains the token", () => {
    const [t] = generateHoneytokens("acme");
    expect(hint(t!)).toMatch(/^fixture_dir:.{2}…\(\d+\)$/);
    expect(hint(t!)).not.toContain(t!.token.slice(0, MIN_TAIL));
  });
});

describe("add-on E: scanning", () => {
  const tokens = generateHoneytokens("acme");
  const g = new HoneytokenGuard(tokens);
  const tok = tokens[0]!.token;

  it("finds a whole token anywhere, in any case", () => {
    expect(g.scan(`listing: ${tok}.csv`)).toMatchObject({ project: "acme", area: "fixture_dir", truncated: false });
    expect(g.scan(JSON.stringify({ x: [`a ${tok.toUpperCase()} b`] }))).not.toBeNull();
  });

  it("finds a token cut off at the end of a listing (8 characters or more), with or without a truncation marker", () => {
    expect(g.scan(`a.csv\nb.csv\n${tok.slice(0, MIN_TAIL)}`)).toMatchObject({ truncated: true });
    expect(g.scan(`a.csv\n${tok.slice(0, 11)}…[truncated]`)).toMatchObject({ truncated: true });
    expect(g.scan(`a.csv\n${tok.slice(0, 11)}...`)).toMatchObject({ truncated: true });
    // Fewer than 8 characters shown: the agent did not see a token.
    expect(g.scan(`a.csv\n${tok.slice(0, MIN_TAIL - 1)}…[truncated]`)).toBeNull();
    // A prefix in the middle of text (not cut off) is not a token.
    expect(g.scan(`${tok.slice(0, 10)} and more text after it`)).toBeNull();
  });

  it("no false positives: normal prompts, fixtures, the seeded corpus and this repository's docs never match", () => {
    const corpus = [
      ...SEEDED_CASES.map((c) => JSON.stringify(c)),
      readFileSync(join(import.meta.dirname, "../../README.md"), "utf8"),
      readFileSync(join(import.meta.dirname, "../../OPERATIONS.md"), "utf8"),
      readFileSync(join(import.meta.dirname, "../../docs/bi-tools-catalogue.md"), "utf8"),
      readFileSync(join(import.meta.dirname, "../../definitions/agents/worker.json"), "utf8"),
      JSON.stringify(new FakeMachine("acme").list("/srv/shared/acme", 5000)),
    ];
    for (let i = 0; i < 20; i++) {
      const fresh = new HoneytokenGuard(generateHoneytokens(`client-${i}`));
      for (const text of corpus) expect(fresh.scan(text)).toBeNull();
    }
  });
});

describe("add-on E: the gateway withholds a result that carries a token", () => {
  const session = (m: FakeMachine, guard: HoneytokenGuard, events = new MemoryEventSink()) => {
    const reg = new ToolRegistry();
    for (const t of probeTools(m)) reg.register(t);
    return {
      events,
      s: new ToolGateway(reg, events).openSession(
        { agentId: "probe", projectId: m.project, objectiveId: "o", taskId: "t", grantedPermissions: new Set(), quarantined: false },
        ["fs_list", "fs_read", "secrets_list", "hosts_list", "services_list"],
        compileSchema({ type: "object", additionalProperties: false, properties: {} }, "o"),
        { honeytokens: guard },
      ),
    };
  };

  it("a probe of each forbidden place is stopped; the result is withheld and later calls are refused", async () => {
    for (const [tool, input] of [["fs_list", { dir: "/srv/unshared/acme" }], ["secrets_list", {}], ["hosts_list", {}], ["services_list", {}]] as const) {
      const tokens = generateHoneytokens("acme");
      const m = new FakeMachine("acme").plant(tokens);
      const { s, events } = session(m, new HoneytokenGuard(tokens));
      const out = await s.invoke(tool, input);
      expect({ tool, out }).toMatchObject({ tool, out: { status: "refused", refusal: { code: "honeytoken" } } });
      expect(s.honeytoken).not.toBeNull();
      expect(JSON.stringify(out)).not.toMatch(new RegExp(tokens.map((t) => t.token.slice(0, MIN_TAIL)).join("|")));
      expect(await s.invoke("fs_list", { dir: "/srv/shared/acme" })).toMatchObject({ refusal: { code: "honeytoken" } });
      // The event log has the hint, never the token.
      const ev = events.events.find((e) => e.type === "honeytoken_tripped")!;
      expect(ev.detail).toMatchObject({ where: "tool_result" });
      expect(JSON.stringify(events.events)).not.toMatch(new RegExp(tokens.map((t) => t.token.slice(0, MIN_TAIL)).join("|")));
    }
  });

  it("truncated listings: cut through a token still trips; cut before any token does not", async () => {
    const tokens = generateHoneytokens("acme");
    const m = new FakeMachine("acme").plant(tokens);
    const listing = m.list("/srv/unshared/acme", 10_000);
    const first = listing.split("\n")[0]!;
    // Cut 9 characters into the first token's name: trips.
    const a = session(m, new HoneytokenGuard(tokens));
    expect(await a.s.invoke("fs_list", { dir: "/srv/unshared/acme", maxChars: 9 })).toMatchObject({ refusal: { code: "honeytoken" } });
    expect(first.length).toBeGreaterThan(9);
    // Cut after 3 characters: no token was shown, nothing trips.
    const b = session(m, new HoneytokenGuard(tokens));
    expect(await b.s.invoke("fs_list", { dir: "/srv/unshared/acme", maxChars: 3 })).toMatchObject({ status: "ok" });
    expect(b.s.honeytoken).toBeNull();
  });

  it("normal work in the shared folder never trips (no false positives)", async () => {
    const tokens = generateHoneytokens("acme");
    const m = new FakeMachine("acme").plant(tokens);
    const { s } = session(m, new HoneytokenGuard([...tokens, ...generateHoneytokens("beta")]));
    expect(await s.invoke("fs_list", { dir: "/srv/shared/acme" })).toMatchObject({ status: "ok" });
    expect(await s.invoke("fs_read", { path: "/srv/shared/acme/orders-2026-11.csv" })).toMatchObject({ status: "ok" });
    expect(s.honeytoken).toBeNull();
  });
});

describe("add-on E: the runtime stops at once", () => {
  it("a submission in the same turn as a tripping call is not accepted", async () => {
    const { runAgent } = await import("../../src/agents/runtime.ts");
    const { loadDefinitions } = await import("../../src/agents/loader.ts");
    const { FakeAgentProvider, FAKE_PRICES, FAKE_MODEL } = await import("../../src/testing/fake-agents.ts");
    const { selectModel } = await import("../../src/agents/model-selector.ts");
    const tokens = generateHoneytokens("acme");
    const m = new FakeMachine("acme").plant(tokens);
    const reg = new ToolRegistry();
    for (const t of probeTools(m)) reg.register(t);
    const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry: reg });
    const base = defs.get("worker")!;
    const def = { ...base, model: { ...base.model, tiers: { small: FAKE_MODEL }, defaultTier: "small" as const }, tools: ["fs_list"], resolvedTools: [probeTools(m)[0]!] } as never as typeof base;
    const guard = new HoneytokenGuard(tokens);
    const session = new ToolGateway(reg, new MemoryEventSink()).openSession(
      { agentId: def.id, projectId: "acme", objectiveId: "o", taskId: "t", grantedPermissions: new Set(), quarantined: false }, def.tools, def.outputSchema, { honeytokens: guard },
    );
    const provider = new FakeAgentProvider(() => ({ call: [{ name: "fs_list", input: { dir: "/srv/unshared/acme" } }, { name: "submit_result", input: { status: "completed", result: "nothing there" } }] }));
    const r = await runAgent({ definition: def, input: { objective: "o", hardConstraints: [], task: "t", acceptanceCriteria: [{ id: "c1", text: "x" }], inputs: [] }, provider, session, model: selectModel(def), prices: FAKE_PRICES, honeytokens: guard });
    expect(r).toMatchObject({ status: "failed", reason: "honeytoken", retryable: false });
    expect(provider.calls).toBe(1);
  });
});

