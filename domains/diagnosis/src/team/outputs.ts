import { z } from "zod";
import { FindingContent, Ref, Report } from "./types.ts";

/** What each model role submits. The agent files hold the same schemas as JSON (built by agents/build.ts; a test keeps them equal). */
export const ROLES = ["analyst", "consolidator", "challenger", "verifier", "synthesiser"] as const;
export type Role = (typeof ROLES)[number];
const Id = z.string().uuid();
export const OUTPUTS = {
  analyst: z.strictObject({ findings: z.array(FindingContent).max(5) }),
  consolidator: z.strictObject({ merges: z.array(z.strictObject({ mergedFrom: z.array(Id).min(2).max(6), content: FindingContent })).max(5), leftAlone: z.array(z.strictObject({ findingIds: z.array(Id).min(2).max(6), why: z.string().min(3).max(300) })).max(10) }),
  challenger: z.strictObject({ challenges: z.array(z.strictObject({ findingId: Id, outcome: z.enum(["stands", "weakened", "refuted"]), counterCase: z.string().min(3).max(500), evidence: z.array(Ref).max(6), wouldSettleIt: z.string().max(300) })).max(20) }),
  verifier: z.strictObject({ verdicts: z.array(z.strictObject({ findingId: Id, verdict: z.enum(["confirmed", "conditional", "needs_data", "rejected"]), reason: z.string().min(3).max(600), secondRoute: Ref.nullable() })).max(30) }),
  synthesiser: Report,
} as const;
export type Output<R extends Role> = z.infer<(typeof OUTPUTS)[R]>;
export const INPUTS = {
  analyst: z.strictObject({ area: z.string().max(40), domains: z.array(z.string().max(40)).max(6), sector: z.string().max(40), asOf: z.string().max(10), maxFindings: z.number().int() }),
  consolidator: z.strictObject({ asOf: z.string().max(10) }),
  challenger: z.strictObject({ findingIds: z.array(z.string().max(36)).max(30), asOf: z.string().max(10) }),
  verifier: z.strictObject({ findingIds: z.array(z.string().max(36)).max(30), doubleCheck: z.array(z.string().max(36)).max(30), codeProblems: z.array(z.string().max(500)).max(30), asOf: z.string().max(10) }),
  synthesiser: z.strictObject({ kind: z.enum(["one_off", "weekly"]), sector: z.string().max(40), asOf: z.string().max(10), askOwner: z.array(z.string().max(300)).max(10), feedback: z.array(z.string().max(500)).max(30) }),
} as const;
