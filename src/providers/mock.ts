import type { GenerateRequest, GenerateResponse, ModelProvider } from "./types.ts";
import { ProviderError } from "./types.ts";

/**
 * A scripted step either returns a response, throws a provider error, or is a
 * function of the request (for tests that need to react to input).
 */
export type MockStep =
  | { respond: Omit<GenerateResponse, "providerRequestId"> & { providerRequestId?: string | null } }
  | { fail: ProviderError }
  | { handler: (req: GenerateRequest, callIndex: number) => GenerateResponse };

/**
 * Deterministic, offline provider. Steps are consumed in order; running past
 * the end of the script is an error, never a silent default, so a test cannot
 * pass by accident.
 */
export class MockProvider implements ModelProvider {
  readonly id = "mock";
  readonly live = false;
  readonly calls: GenerateRequest[] = [];
  private readonly steps: MockStep[];

  constructor(steps: MockStep[]) {
    this.steps = [...steps];
  }

  get remaining(): number {
    return this.steps.length - this.calls.length;
  }

  async generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    if (options?.signal?.aborted) throw new ProviderError("cancelled", "request aborted before start");
    const index = this.calls.length;
    this.calls.push(structuredClone(request));
    const step = this.steps[index];
    if (!step) throw new Error(`MockProvider script exhausted at call ${index + 1}`);
    if ("fail" in step) throw step.fail;
    if ("handler" in step) return step.handler(request, index);
    return { providerRequestId: `mock-${index + 1}`, ...structuredClone(step.respond) };
  }
}

export function textResponse(text: string, model = "mock-model"): MockStep {
  return {
    respond: {
      model,
      content: [{ type: "text", text }],
      stopReason: "end",
      rawStopReason: "end",
      usage: { inputTokens: 10, outputTokens: Math.max(1, Math.ceil(text.length / 4)), cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
  };
}

export function toolCallResponse(id: string, name: string, input: unknown, model = "mock-model"): MockStep {
  return {
    respond: {
      model,
      content: [{ type: "tool_call", id, name, input }],
      stopReason: "tool_use",
      rawStopReason: "tool_use",
      usage: { inputTokens: 10, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
    },
  };
}
