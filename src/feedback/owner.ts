import type { Pool, PoolClient } from "pg";
import { humanAct, humanRead } from "../console/db.ts";
import { readStopped } from "../core/stop.ts";
import { check, type Item } from "./check.ts";
import { refineKind, type ModelStep } from "./model.ts";
import { propose, type Proposal } from "./trainer.ts";

/** The owner's side (ADR-0049): everything goes through wf.ws_owner_* as wf_human. */
const call = async <T>(c: PoolClient, fn: string, args: unknown[]): Promise<T> =>
  (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T;
const act = <T>(pool: Pool, fn: string, args: unknown[]) => humanAct(pool, (c) => call<T>(c, fn, args));

/** The Feedback Agent: check what is new. One row, one transaction, so a failure loses nothing done. */
export async function checkFeedback(pool: Pool, operator: string, model: ModelStep | null = null): Promise<number> {
  const items = await humanRead(pool, (c) => call<Item[]>(c, "ws_owner_feedback_items", []));
  let checked = 0;
  for (const item of items.filter((i) => i.result === null)) {
    // ADR-0051: no model call for a company whose agents are stopped; the rules still check.
    const halted = model ? await readStopped(() => humanRead(pool, async (c) => (await c.query(`SELECT wf.is_stopped($1) AS s`, [item.company])).rows[0]!.s as boolean)) : false;
    const found = await refineKind(halted ? null : model, item, check(item, items));
    const applied = await act<boolean>(pool, "ws_owner_feedback_check", [operator, item.id, item.answer !== null, found.result, found.reason, found.kind, found.topic, found.duplicateOf, found.question]);
    if (!applied) continue;
    Object.assign(item, { result: found.result, kind: found.kind, checkedTopic: found.topic });
    checked++;
  }
  return checked;
}

/** Check what is new, then make the final review with the Trainer's proposals. */
export async function makeReview(pool: Pool, operator: string, trigger: "request" | "weekly" = "request", model: ModelStep | null = null): Promise<number> {
  await checkFeedback(pool, operator, model);
  return humanAct(pool, async (c) => {
    const id = Number(await call<string>(c, "ws_owner_review_make", [operator, trigger]));
    const d = await call<Dashboard>(c, "ws_owner_dashboard", []);
    for (const m of d.review!.improvements) await call(c, "ws_owner_proposal_set", [operator, m.id, propose(m.topic, m.kind)]);
    return id;
  });
}

export const decide = (pool: Pool, operator: string, improvement: number, decision: string, reason: string) =>
  act<string>(pool, "ws_owner_decide", [operator, improvement, decision, reason]).then(Number);
export const undoDecision = (pool: Pool, operator: string, decision: number) => act<string>(pool, "ws_owner_decision_undo", [operator, decision]).then(Number);
export const setPlan = (pool: Pool, operator: string, company: string, basePaise: number, perDepartmentPaise: number, departments: number, reference: string) =>
  act<string>(pool, "ws_owner_plan_set", [operator, company, basePaise, perDepartmentPaise, departments, reference]).then(Number);
export const undoPlan = (pool: Pool, operator: string, change: number) => act<string>(pool, "ws_owner_plan_undo", [operator, change]).then(Number);
export const dashboard = (pool: Pool) => humanRead(pool, (c) => call<Dashboard>(c, "ws_owner_dashboard", []));

export type Plan = { company: string; basePaise: number; perDepartmentPaise: number; departments: number; monthlyPaise: number; reference: string };
export type Decision = "approve" | "not_now" | "ask";
export type Improvement = {
  id: number; topic: string; kind: string;
  counts: { companies: number; items: number; repeats: number; averageRating: number; worstRating: number; withdrawnSince: number };
  companies: string[]; feedbackIds: number[]; quotes: Array<{ company: string; text: string }>; proposal: Proposal | null;
  decision: { id: number; decision: Decision; reason: string; by: string; at: string } | null;
};
export type Dashboard = {
  companies: Array<{ id: string; name: string; since: string; disabled: boolean }>;
  feedback: Array<{ id: number; company: string; date: string; rating: number; topic: string; text: string; answer: string | null; check: { result: string; reason: string; kind: string; topic: string; duplicateOf: number | null } | null }>;
  review: { id: number; date: string; trigger: string; improvements: Improvement[] } | null;
  reviewDue: boolean;
  decisions: Array<{ id: number; improvement: number; topic: string; kind: string; decision: Decision | null; reason: string | null; by: string; at: string; undoes: number | null; undoneBy: number | null }>;
  lessons: Array<{ decision: number; improvement: number; agent: string; teach: string; measure: string; at: string; status: "queued" | "cancelled" }>;
  plans: Plan[];
  planChanges: Array<{ id: number; company: string; by: string; at: string; before: unknown; after: unknown; undoes: number | null; undoneBy: number | null }>;
  received: Array<{ company: string; receivedPaise: number; refundedPaise: number; netPaise: number; failed: number; lastPaid: string | null }>;
  unmatched: Array<{ id: string; date: string; amountPaise: number; refundedPaise: number; status: string; reference: string | null }>;
};
