import { HANDOFF_REASONS, type ClientView, type HandoffReason } from "./host.ts";
import { maskContact } from "./safety.ts";

/**
 * The weekly handoff summary (add-on G): every handoff reason is logged; once
 * a week they are counted and turned into feedback for the business owner
 * (what to add to the knowledge base, what customers keep asking a person).
 * Notes are masked; no customer contact appears.
 */
export type HandoffSummary = {
  clientId: string;
  weekStart: string;
  total: number;
  byReason: Record<HandoffReason, number>;
  examples: Array<{ reason: HandoffReason; note: string }>;
  feedback: string[];
};

const FEEDBACK: Partial<Record<HandoffReason, (n: number) => string>> = {
  not_in_knowledge_base: (n) => `${n} question(s) were not answered by the knowledge base: add those facts (prices, hours, services) so the responder can answer them.`,
  check_failed: (n) => `${n} reply(ies) were stopped by the checks and passed to a person: look at the notes for prices or promises missing from the knowledge base.`,
  urgent_symptoms: (n) => `${n} message(s) mentioned urgent symptoms and went straight to a person. Make sure someone watches these during opening hours.`,
  medical_question: (n) => `${n} medical question(s) went to a person: the responder never gives medical advice.`,
  booking_change: (n) => `${n} booking change(s) needed a person.`,
  complaint: (n) => `${n} complaint(s) went to a person.`,
  asked_for_a_person: (n) => `${n} customer(s) asked for a person.`,
  unclear: (n) => `${n} enquiry(ies) stayed unclear after a question.`,
};

export function weeklyHandoffSummary(view: ClientView, weekStart: string): HandoffSummary {
  const from = new Date(`${weekStart}T00:00:00Z`).getTime();
  const to = from + 7 * 86_400_000;
  const week = view.handoffs().filter((h) => {
    const t = new Date(h.at).getTime();
    return t >= from && t < to;
  });
  const byReason = Object.fromEntries(HANDOFF_REASONS.map((r) => [r, 0])) as Record<HandoffReason, number>;
  for (const h of week) byReason[h.reason]++;
  const examples = HANDOFF_REASONS.flatMap((r) => week.filter((h) => h.reason === r).slice(0, 2).map((h) => ({ reason: r, note: maskContact(h.note).slice(0, 160) })));
  const feedback = HANDOFF_REASONS.filter((r) => byReason[r] > 0 && FEEDBACK[r]).map((r) => FEEDBACK[r]!(byReason[r]));
  return { clientId: view.kb.clientId, weekStart, total: week.length, byReason, examples, feedback };
}
