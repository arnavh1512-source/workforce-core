import { z } from "zod";
import { fingerprint } from "../core/canonical.ts";
import type { GenerateRequest } from "./types.ts";

/**
 * Provenance is mandatory. "synthesized" cassettes were written by hand from
 * SDK types; "recorded" cassettes came from a live provider call. Nothing may
 * relabel one as the other (ADR-0002).
 */
export const Provenance = z.enum(["synthesized", "recorded"]);
export type Provenance = z.infer<typeof Provenance>;

const Usage = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
});

const ResponseSchema = z.object({
  model: z.string(),
  content: z.array(
    z.discriminatedUnion("type", [
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({ type: z.literal("tool_call"), id: z.string(), name: z.string(), input: z.unknown() }),
      z.object({ type: z.literal("opaque"), provider: z.string(), data: z.unknown() }),
    ]),
  ),
  stopReason: z.enum(["end", "tool_use", "max_tokens", "stop_sequence", "refusal", "context_exceeded", "schema_failed", "other"]),
  rawStopReason: z.string().nullable(),
  usage: Usage,
  providerRequestId: z.string().nullable(),
});

const ErrorSchema = z.object({
  kind: z.enum(["rate_limit", "overloaded", "outage", "timeout", "cancelled", "auth", "invalid_request", "billing", "malformed_response", "unknown"]),
  message: z.string(),
  status: z.number().int().nullable(),
});

export const CassetteEntry = z.object({
  requestFingerprint: z.string().regex(/^[0-9a-f]{64}$/),
  request: z.unknown(),
  outcome: z.union([z.object({ response: ResponseSchema }), z.object({ error: ErrorSchema })]),
});
export type CassetteEntry = z.infer<typeof CassetteEntry>;

export const Cassette = z.object({
  format: z.literal("workforce-cassette/v1"),
  provenance: Provenance,
  provider: z.string(),
  createdAt: z.string(),
  note: z.string().optional(),
  entries: z.array(CassetteEntry),
});
export type Cassette = z.infer<typeof Cassette>;

/** Only fields that change model behaviour take part in matching (so not cachePrompt). */
export function requestFingerprint(req: GenerateRequest): string {
  return fingerprint({
    model: req.model,
    system: req.system ?? null,
    messages: req.messages,
    tools: req.tools ?? [],
    toolChoice: req.toolChoice ?? null,
    maxOutputTokens: req.maxOutputTokens,
    stopSequences: req.stopSequences ?? [],
    // Add-on F: undefined is dropped by canonical JSON, so cassettes without effort keep their fingerprints.
    effort: req.effort,
  });
}
