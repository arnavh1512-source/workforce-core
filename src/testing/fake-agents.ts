/**
 * SCRIPTED FAKE AGENTS: deterministic, no model calls (ADR-0019).
 * They implement ModelProvider, so they drive the real runtime, tool gateway
 * and queue. Nothing they produce is a benchmark result.
 */
import { randomUUID } from "node:crypto";
import { PriceTable } from "../providers/pricing.ts";
import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelProvider, type TextPart, type ToolCallPart } from "../providers/types.ts";

export const FAKE_MODEL = "fake-model";

/** Prices for the fake model only, so budget logic is exercised. Not real prices. */
export const FAKE_PRICES = new PriceTable([
  { model: FAKE_MODEL, source: "test fixture (not a real price)", retrievedAt: "n/a", tiers: [{ maxPromptTokens: null, input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }] },
]);

export type FakeTurn = {
  /** The task input the runtime sent (parsed from the first user message). */
  input: any;
  /** 0 for the first model call of this run (counting calls already in the transcript). */
  turn: number;
  /** Tool results and text from the most recent user message. */
  lastResults: Array<{ callId?: string; content: string; isError?: boolean; text?: string }>;
  request: GenerateRequest;
  signal?: AbortSignal;
};

export type FakeAction =
  | { submit: unknown }
  | { call: Array<{ name: string; input: unknown }> }
  | { text: string }
  | { fail: ProviderError }
  | { hang: true }
  | { delayMs: number; then: FakeAction };

export type FakeBehavior = (t: FakeTurn) => FakeAction | Promise<FakeAction>;

export class FakeAgentProvider implements ModelProvider {
  readonly id = "fake";
  readonly live = false;
  calls = 0;
  private readonly behavior: FakeBehavior;
  constructor(behavior: FakeBehavior) {
    this.behavior = behavior;
  }

  /** Exactly what generate() bills as input. */
  async countTokens(request: GenerateRequest): Promise<number> {
    return Math.ceil(Buffer.byteLength(JSON.stringify(request.messages)) / 4);
  }

  async generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    this.calls++;
    // The task input part (client notes, when given, come before it: batch 4 layout).
    const texts = (request.messages[0]?.content ?? []).filter((p): p is TextPart => p.type === "text");
    const first = (texts.find((p) => p.text.startsWith("Your task input, as JSON:")) ?? texts[0])?.text ?? "";
    const input = JSON.parse(first.slice(first.indexOf("\n") + 1));
    const turn = request.messages.filter((m) => m.role === "assistant").length;
    const lastUser = [...request.messages].reverse().find((m) => m.role === "user");
    const lastResults = (lastUser?.content ?? []).map((p) =>
      p.type === "tool_result" ? { callId: p.callId, content: p.content, isError: p.isError } : p.type === "text" ? { content: "", text: p.text } : { content: "" },
    );
    let action = await this.behavior({ input, turn, lastResults, request, signal: options?.signal });
    for (;;) {
      if ("delayMs" in action) {
        await abortableSleep(action.delayMs, options?.signal);
        action = action.then;
        continue;
      }
      break;
    }
    if ("hang" in action) {
      await abortableSleep(1e9, options?.signal);
      throw new ProviderError("cancelled", "unreachable");
    }
    if ("fail" in action) throw action.fail;
    const content: Array<TextPart | ToolCallPart> =
      "submit" in action
        ? [{ type: "tool_call", id: callId(turn, 0), name: "submit_result", input: action.submit }]
        : "call" in action
          ? action.call.map((c, i) => ({ type: "tool_call" as const, id: callId(turn, i), name: c.name, input: c.input }))
          : [{ type: "text", text: action.text }];
    return {
      // Report the requested model, so runs are priced through the real price table.
      model: request.model,
      content,
      stopReason: "text" in action ? "end" : "tool_use",
      rawStopReason: null,
      usage: {
        inputTokens: await this.countTokens(request),
        outputTokens: Math.ceil(Buffer.byteLength(JSON.stringify(content)) / 4),
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
      providerRequestId: `fake-${this.calls}`,
    };
  }
}

/**
 * Tool-call ids are unique per call, as real providers' are. The idempotency
 * ledger keys side-effecting calls by task and call id; ids that repeated
 * across correction rounds (the earlier `call-<turn>-<i>`) made a corrected
 * attempt's write replay the previous attempt's result (found in M4).
 */
function callId(turn: number, i: number): string {
  return `call-${turn}-${i}-${randomUUID().slice(0, 8)}`;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new ProviderError("cancelled", "aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(new ProviderError("cancelled", "aborted"));
    }, { once: true });
  });
}

/** A worker that completes any task with a deterministic result naming its inputs. */
export const echoWorker =
  (opts: { delayMs?: number } = {}): FakeBehavior =>
  ({ input }) => {
    const parts = [`done: ${input.task}`, ...(input.inputs ?? []).map((i: { content: string }) => `<- ${i.content}`)];
    const submit = { submit: { status: "completed", result: parts.join("\n") } };
    return opts.delayMs ? { delayMs: opts.delayMs, then: submit } : submit;
  };

/** A planner that always proposes the given plan. */
export const scriptedPlanner = (plan: unknown): FakeBehavior => () => ({ submit: plan });
