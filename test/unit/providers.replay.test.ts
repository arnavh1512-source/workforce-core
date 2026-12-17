import { describe, expect, it } from "vitest";
import { requestFingerprint, type Cassette } from "../../src/providers/cassette.ts";
import { MockProvider, textResponse, toolCallResponse } from "../../src/providers/mock.ts";
import { RecordingProvider, ReplayProvider } from "../../src/providers/replay.ts";
import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelProvider } from "../../src/providers/types.ts";

const req = (text: string): GenerateRequest => ({
  model: "m",
  maxOutputTokens: 32,
  messages: [{ role: "user", content: [{ type: "text", text }] }],
});

const resp = (text: string): GenerateResponse => ({
  model: "m",
  content: [{ type: "text", text }],
  stopReason: "end",
  rawStopReason: "end_turn",
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
  providerRequestId: null,
});

const synthesizedCassette = (entries: Cassette["entries"]): Cassette => ({
  format: "workforce-cassette/v1",
  provenance: "synthesized",
  provider: "anthropic",
  createdAt: "2026-12-17T00:00:00.000Z",
  entries,
});

describe("MockProvider", () => {
  it("is deterministic and records calls", async () => {
    const run = async () => {
      const p = new MockProvider([textResponse("a"), toolCallResponse("c1", "t", { x: 1 })]);
      return [await p.generate(req("1")), await p.generate(req("2")), p.calls.length] as const;
    };
    expect(await run()).toEqual(await run());
  });

  it("fails loudly when the script is exhausted", async () => {
    const p = new MockProvider([]);
    await expect(p.generate(req("x"))).rejects.toThrow(/exhausted/);
  });

  it("can inject provider errors", async () => {
    const p = new MockProvider([{ fail: new ProviderError("rate_limit", "slow down") }]);
    await expect(p.generate(req("x"))).rejects.toMatchObject({ kind: "rate_limit", retryable: true });
  });

  it("does not let callers mutate scripted responses", async () => {
    const p = new MockProvider([textResponse("a"), textResponse("a")]);
    const first = await p.generate(req("1"));
    (first.content[0] as { text: string }).text = "mutated";
    expect((await p.generate(req("1"))).content[0]).toEqual({ type: "text", text: "a" });
  });
});

describe("ReplayProvider", () => {
  it("replays matching requests in order and keeps provenance", async () => {
    const r = new ReplayProvider(
      synthesizedCassette([
        { requestFingerprint: requestFingerprint(req("q")), request: req("q"), outcome: { response: resp("first") } },
        { requestFingerprint: requestFingerprint(req("q")), request: req("q"), outcome: { response: resp("second") } },
      ]),
    );
    expect(r.provenance).toBe("synthesized");
    expect(r.live).toBe(false);
    expect((await r.generate(req("q"))).content).toEqual([{ type: "text", text: "first" }]);
    expect((await r.generate(req("q"))).content).toEqual([{ type: "text", text: "second" }]);
    await expect(r.generate(req("q"))).rejects.toThrow(/no cassette entry/);
  });

  it("never invents a response for an unknown request", async () => {
    const r = new ReplayProvider(synthesizedCassette([]));
    await expect(r.generate(req("unseen"))).rejects.toThrow(/no cassette entry/);
  });

  it("replays recorded errors as ProviderError", async () => {
    const r = new ReplayProvider(
      synthesizedCassette([
        {
          requestFingerprint: requestFingerprint(req("q")),
          request: req("q"),
          outcome: { error: { kind: "overloaded", message: "busy", status: 529 } },
        },
      ]),
    );
    await expect(r.generate(req("q"))).rejects.toMatchObject({ kind: "overloaded", status: 529 });
  });

  it("R9: refuses a cassette whose stored fingerprint does not match its stored request", () => {
    const tampered = synthesizedCassette([
      { requestFingerprint: requestFingerprint(req("q")), request: req("edited by hand"), outcome: { response: resp("x") } },
    ]);
    expect(() => new ReplayProvider(tampered)).toThrow(/fingerprint does not match/);
  });

  it("rejects cassettes without a valid provenance label", () => {
    const bad = { ...synthesizedCassette([]), provenance: "real" } as unknown as Cassette;
    expect(() => new ReplayProvider(bad)).toThrow();
  });

  it("fingerprints ignore key order but not content", () => {
    const a = requestFingerprint({ model: "m", maxOutputTokens: 1, messages: [] });
    const b = requestFingerprint({ messages: [], maxOutputTokens: 1, model: "m" });
    expect(a).toBe(b);
    expect(requestFingerprint({ model: "m2", maxOutputTokens: 1, messages: [] })).not.toBe(a);
  });
});

describe("RecordingProvider", () => {
  it("refuses to record a non-live provider, so mock output can never be labelled recorded", () => {
    expect(() => new RecordingProvider(new MockProvider([]))).toThrow(/non-live/);
  });

  it("writes a recorded cassette that the replay provider can replay (serialisation check with a live-flagged test double)", async () => {
    // This double only exercises serialisation. Its cassette is never saved as a fixture.
    const double: ModelProvider = {
      id: "double",
      live: true,
      generate: async (r) => resp(`echo:${(r.messages[0]!.content[0] as { text: string }).text}`),
    };
    const rec = new RecordingProvider(double);
    await rec.generate(req("hi"));
    const cassette = rec.toCassette();
    expect(cassette.provenance).toBe("recorded");
    const replay = new ReplayProvider(cassette);
    expect((await replay.generate(req("hi"))).content).toEqual([{ type: "text", text: "echo:hi" }]);
  });
});
