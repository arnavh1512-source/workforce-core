/**
 * What is said about repeated work (decision 55, ADR-0087). Pure functions over what the database gives and
 * what repeats.ts decides.
 */
import { alike, blueprint, findRepeats, rhythm, verdict, type Blueprint, type Decision, type Facts, type Rhythm } from "./repeats.ts";

export type Answer = "yes" | "no" | "unsure" | null;
export type Card = {
  id: string; department: string; departmentName: string; question: string; state: "found" | "shown" | "answered" | "taken" | "not_now" | "never"; shownAt: string | null;
  answers: { needed: Answer; quickCheck: Answer; cheapMistake: Answer };
  facts: { times: number; dates: string[]; opened: number; accepted: number; changed: number; notRight: number; settled: boolean; files: string[] };
};
export type Seen = { id: string; department: string; question: string; at: string };
export type Known = { id: string; department: string; question: string };

const said = (a: Answer): boolean | null => (a === "yes" ? true : a === "no" ? false : null);

export function factsOf(card: Card): Facts {
  const { dates, ...counts } = card.facts;
  return { ...counts, rhythm: rhythm(dates.map((d) => new Date(d))), needed: said(card.answers.needed), quickCheck: said(card.answers.quickCheck), cheapMistake: said(card.answers.cheapMistake) };
}

/** The agent's one line. It offers to take the work over only where that can end in doing so. */
export function speech(times: number, v: Decision["verdict"]): string {
  const asked = `You asked for this ${times} times.`;
  return `${asked} ${v === "take_over" || v === "tell_us" ? "Shall I take it over?" : v === "drop" ? "Is it still needed?" : v === "keep_by_hand" ? "I think you should keep it." : "Can we look at it?"}`;
}

export const agentName = (departmentName: string) => `the ${departmentName} agent`;

export function planOf(card: Card): { facts: Facts; decision: Decision; plan: Blueprint; speech: string } {
  const facts = factsOf(card);
  const decision = verdict(facts);
  return { facts, decision, plan: blueprint({ question: card.question, department: card.departmentName, agent: agentName(card.departmentName), facts }), speech: speech(facts.times, decision.verdict) };
}

export function perMonth(r: Rhythm | null): string {
  if (!r) return "only when you press Do it now";
  return r.every === "day" ? "about 30 times a month" : r.every === "week" ? "about 4 times a month" : "about once a month";
}

/** One person's requests to what is noted: a kind of work of one department, with the card it was noted as before. */
export function toNote(asks: Seen[], known: Known[], now: Date): Array<{ id: string | null; department: string; asks: string[] }> {
  const found = findRepeats(asks.map((a) => ({ id: a.id, by: a.department, question: a.question, at: new Date(a.at), accepted: false, opened: false })), now);
  return found.map((r) => ({ id: known.find((k) => k.department === r.by && alike(k.question, r.question))?.id ?? null, department: r.by, asks: r.ids }));
}
