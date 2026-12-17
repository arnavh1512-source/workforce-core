import { z } from "zod";
import { COMPUTATION_NAMES } from "../compute/registry.ts";

/**
 * A drafted report. Numbers in the text must each be followed by a citation
 * marker [nK] naming a claim; each claim names the computation, its params
 * and the metric path it quotes, with the exact display text. The verifier
 * recomputes every claim (batch 6). Causes must cite claims; a cause with no
 * data is not allowed: say it in dataUnavailable instead.
 */
export const ClaimId = z.string().regex(/^n\d{1,3}$/);

export const Claim = z.strictObject({
  id: ClaimId,
  computation: z.enum(COMPUTATION_NAMES as [string, ...string[]]),
  params: z.record(z.string(), z.unknown()),
  path: z.string().regex(/^[A-Za-z0-9_.]{1,200}$/),
  display: z.string().min(1).max(60),
  /** Copied from the metric, never computed by the model; checked by the verifier. */
  value: z.number().nullable(),
  unit: z.enum(["inr_minor", "count", "percent", "days", "ratio", "units_per_day"]),
});
export type Claim = z.infer<typeof Claim>;

export const Report = z.strictObject({
  type: z.enum(["weekly", "monthly", "alert", "review"]),
  period: z.string().regex(/^(\d{4}-W\d{2}|\d{4}-\d{2}|\d{4}-\d{2}-\d{2})$/),
  title: z.string().min(1).max(200),
  sections: z.array(z.strictObject({ heading: z.string().min(1).max(200), body: z.string().max(8000) })).min(1).max(20),
  claims: z.array(Claim).max(300),
  causes: z.array(z.strictObject({ statement: z.string().min(1).max(1000), claimIds: z.array(ClaimId).max(20) })).max(30),
  dataUnavailable: z.array(z.string().min(1).max(500)).max(30),
});
export type Report = z.infer<typeof Report>;

export const reportKey = (r: { type: string; period: string }) => `${r.type}/${r.period}`;
