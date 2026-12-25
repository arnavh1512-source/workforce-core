import { z } from "zod";
import { EFFORT_LEVELS } from "../providers/types.ts";
import { DEFAULT_MAX_SCHEMA_REASKS } from "./output-policy.ts";

/**
 * An agent definition is data. One generic runtime runs any definition;
 * "planner", "worker" and "verifier" are only conventional role labels.
 */
const Id = z.string().regex(/^[a-z][a-z0-9-]{1,63}$/, "lowercase letters, digits and hyphens, starting with a letter");
const Tier = z.enum(["small", "medium", "large"]);
const PositiveInt = z.number().int().positive();

export const ModelConfig = z.strictObject({
  provider: z.string().min(1),
  /** Model id per tier. The selector starts at defaultTier and must justify going up (M1). */
  tiers: z.strictObject({ small: z.string().min(1).optional(), medium: z.string().min(1).optional(), large: z.string().min(1).optional() }),
  defaultTier: Tier,
  maxOutputTokensPerCall: PositiveInt,
});

export const ExecutionLimits = z.strictObject({
  maxTurns: PositiveInt,
  maxToolCalls: z.number().int().nonnegative(),
  maxInputTokens: PositiveInt,
  maxOutputTokens: PositiveInt,
  maxCostUsd: z.number().positive(),
});

export const RetryPolicy = z.strictObject({
  maxTaskAttempts: PositiveInt.default(3),
  maxProviderAttempts: PositiveInt.default(5),
  maxCorrectionRounds: z.number().int().nonnegative().default(3),
  maxSchemaReasks: z.number().int().nonnegative().default(DEFAULT_MAX_SCHEMA_REASKS),
  /** Lease expiries before execution started; the poison-pill guard for unstarted claims (ADR-0015). */
  maxUnstartedExpiries: PositiveInt.default(3),
  backoff: z
    .strictObject({ baseMs: PositiveInt, maxMs: PositiveInt, jitter: z.enum(["full", "none"]) })
    .default({ baseMs: 500, maxMs: 30_000, jitter: "full" }),
});

export const EvaluationCriterion = z.strictObject({
  id: Id,
  description: z.string().min(1),
  method: z.enum(["schema", "executable", "rubric", "none"]),
});

export const AgentDefinitionFile = z
  .strictObject({
    id: Id,
    version: PositiveInt,
    role: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
    description: z.string().min(1),
    /** Path relative to the definitions directory; must stay inside it. */
    instructionsFile: z.string().min(1),
    model: ModelConfig,
    tools: z.array(z.string()).default([]),
    /** ADR-0046: ids of playbooks (playbooks/<department>/<topic>.md) added after the instructions. */
    playbooks: z.array(Id).max(4).optional(),
    permissions: z.array(z.string().regex(/^[a-z][a-z0-9_.:-]*$/)).default([]),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.record(z.string(), z.unknown()),
    limits: ExecutionLimits,
    timeoutMs: PositiveInt,
    retryPolicy: RetryPolicy.default(RetryPolicy.parse({})),
    evaluationCriteria: z.array(EvaluationCriterion).min(1),
    quarantined: z.boolean().default(false),
    /** Batch 4: what kind of step this agent is; code routes it to the cheap or the main model. Default "judgment". */
    stepType: z.enum(["lookup", "log_reading", "test_run", "summary", "judgment", "client_text"]).default("judgment"),
    /** Batch 4: the cost of a normal run (USD); spend caps are set at a multiple of it. */
    normalRunUsd: z.number().positive().optional(),
    /** Add-on F: reasoning effort for this role, compared per role with pnpm evals:run on the replay provider. Unset = the model's own default (medium on the current models). */
    effort: z.enum(EFFORT_LEVELS).optional(),
  })
  .refine((d) => d.model.tiers[d.model.defaultTier] !== undefined, {
    message: "model.defaultTier must name a tier that has a model",
    path: ["model", "defaultTier"],
  })
  .refine((d) => new Set(d.permissions).size === d.permissions.length, { message: "permissions must be unique", path: ["permissions"] });

export type AgentDefinitionFile = z.infer<typeof AgentDefinitionFile>;
