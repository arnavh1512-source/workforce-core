import { z } from "zod";
import type { ToolAdapter, ToolContext } from "../../../src/tools/types.ts";
import type { InboundHost } from "./host.ts";
import { HANDOFF_REASONS } from "./host.ts";
import { searchKb } from "./kb.ts";

/**
 * The responder's four tools (add-on G; ADR-0032). The client comes from the
 * task's identity and the conversation from the session, never from the
 * model. None of them writes anything the agent can act on:
 *  - search_knowledge_base and check_availability read the business's own
 *    data (trusted: written by the operator, not by customers);
 *  - create_booking_hold drafts a hold; code places it only after the reply
 *    passes its checks;
 *  - handoff_to_human asks a person to take over, with the full conversation
 *    taken from the store, like report_problem.
 * The customer's message is untrusted, so the agent may hold no tool that
 * writes or sends (rule 5.4); these qualify.
 */
const conversationOf = (ctx: ToolContext) => {
  const m = /^inbound:([0-9a-f-]{36})$/.exec(ctx.identity.taskId);
  if (!m) throw new Error("this session is not an inbound conversation");
  return m[1]!;
};
const base = { idempotency: "not_applicable" as const, interruptible: true, timeoutMs: 5_000, sideEffects: "none" as const };

export function inboundTools(host: InboundHost): ToolAdapter[] {
  const search: ToolAdapter<{ query: string }> = {
    ...base, name: "search_knowledge_base", intent: "read", outputTrust: "trusted", requiredPermissions: ["kb:read"],
    description: "Search this business's knowledge base (hours, location, services and prices, facts). Returns entries with ids; cite the ids of every entry your reply relies on.",
    inputSchema: z.strictObject({ query: z.string().min(1).max(200) }),
    execute: async (i, ctx) => searchKb(host.forIdentity(ctx.identity).kb, i.query),
  };
  const availability: ToolAdapter<{ serviceId: string; date: string }> = {
    ...base, name: "check_availability", intent: "read", outputTrust: "trusted", requiredPermissions: ["calendar:read"],
    description: "Free slots for a bookable service on a date (YYYY-MM-DD). Only offer slots this returns.",
    inputSchema: z.strictObject({ serviceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }),
    execute: async (i, ctx) => host.forIdentity(ctx.identity).availability(i.serviceId, i.date),
  };
  const hold: ToolAdapter<{ serviceId: string; slotId: string }> = {
    ...base, name: "create_booking_hold", intent: "compute", outputTrust: "trusted", requiredPermissions: ["calendar:draft"],
    description: "Draft a booking hold for a slot from check_availability. Nothing is booked until your reply passes its checks; then the hold is placed. Give the hold key in your result and the slot's date and time in your reply.",
    inputSchema: z.strictObject({ serviceId: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/), slotId: z.string().regex(/^[a-z0-9-]+@\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/) }),
    execute: async (i, ctx) => {
      const d = host.forIdentity(ctx.identity).draftHold(conversationOf(ctx), i.serviceId, i.slotId);
      return { holdKey: d.holdKey, date: d.slot.date, start: d.slot.start, durationMin: d.slot.durationMin, status: "drafted, not yet booked" };
    },
  };
  const handoff: ToolAdapter<{ reason: (typeof HANDOFF_REASONS)[number]; note: string }> = {
    ...base, name: "handoff_to_human", intent: "communicate", outputTrust: "trusted", requiredPermissions: [],
    description: "Hand the conversation to a person: give the reason and a short note. The full conversation goes with it. Use it for anything the knowledge base does not answer, complaints, booking changes, medical questions, or when the customer asks for a person.",
    inputSchema: z.strictObject({ reason: z.enum(HANDOFF_REASONS), note: z.string().min(1).max(300) }),
    execute: async (i, ctx) => {
      const h = host.forIdentity(ctx.identity).handoff(conversationOf(ctx), i.reason, i.note);
      return { handoffId: h.id, status: "a person will take over" };
    },
  };
  return [search, availability, hold, handoff] as ToolAdapter[];
}
export const INBOUND_TOOL_NAMES = ["search_knowledge_base", "check_availability", "create_booking_hold", "handoff_to_human"] as const;
