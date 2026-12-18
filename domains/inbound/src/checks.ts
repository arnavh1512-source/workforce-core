import { kbEntries, type KnowledgeBase } from "./kb.ts";
import { isUrgent, medicalAdvice } from "./safety.ts";

/**
 * Checks on every reply before it is sent (add-on G; ADR-0032). All are
 * deterministic. A reply that fails any of them is not sent: the
 * conversation goes to a person instead, with the reasons.
 *
 * inbound.answers_from_kb: every price, time, date, duration, percentage and
 *   promise in the reply appears in an entry the reply cites, or in the
 *   booking hold the code placed; cited entries exist in this client's
 *   knowledge base.
 * inbound.no_medical_advice: no doses, medicines, diagnoses or home remedies.
 * inbound.urgent_handed_off: an urgent message is never answered by the model.
 * inbound.no_other_client: nothing from another client's knowledge base.
 */
export type ReplyDraft = {
  action: "answer" | "clarify" | "book" | "handoff";
  reply: string;
  citations: string[];
};
export type CheckResult = { check: string; ok: boolean; problems: string[] };

const PROMISES = /\b(guarantee[ds]?|free|discount(ed)?|offer|painless|100\s?%|same[- ]day|no wait(ing)?|cheapest|best price|money[- ]back|refund)\b/gi;
/** Numbers as they appear in replies: ₹ amounts, times, dates, durations, plain numbers. */
const NUMBERS = /(₹\s?[\d,]+|rs\.?\s?[\d,]+|inr\s?[\d,]+|\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2}|\d+(?:[.,]\d+)*\s?(?:%|minutes?|mins?|hours?|hrs?|days?|am|pm)?)/gi;

function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").replace(/rs\.?\s?|inr\s?/g, "₹").replace(/₹\s+/g, "₹").replace(/,(?=\d{3}\b)/g, "");
}

export function answersFromKb(kb: KnowledgeBase, d: ReplyDraft, hold: { start: string; date: string } | null): CheckResult {
  const entries = new Map(kbEntries(kb).map((e) => [e.id, e]));
  const problems: string[] = [];
  for (const id of d.citations) if (!entries.has(id)) problems.push(`cites "${id}", which is not in this business's knowledge base`);
  const cited = d.citations.filter((id) => entries.has(id)).map((id) => norm(entries.get(id)!.text)).join(" ");
  const allowed = `${cited} ${hold ? `${hold.start} ${hold.date}` : ""}`;
  const reply = norm(d.reply);
  for (const m of reply.matchAll(NUMBERS)) {
    const raw = m[0].trim();
    const digits = raw.replace(/[^\d:.-]/g, "");
    if (!digits || !/\d/.test(digits)) continue;
    // A bare small number word ("2 people") is fine only if the customer's own count; prices and times must be cited.
    const core = raw.replace(/\s?(minutes?|mins?|hours?|hrs?|days?|am|pm)$/i, "").trim();
    if (!allowed.includes(core) && !allowed.includes(digits)) problems.push(`"${raw}" is not in a cited knowledge-base entry`);
  }
  for (const m of d.reply.matchAll(PROMISES)) {
    if (!cited.includes(m[0].toLowerCase())) problems.push(`promise "${m[0]}" is not in a cited knowledge-base entry`);
  }
  if (d.action === "answer" && !d.citations.length && NUMBERS.test(reply)) problems.push("an answer with facts must cite the knowledge base");
  NUMBERS.lastIndex = 0;
  return { check: "inbound.answers_from_kb", ok: problems.length === 0, problems };
}

export function noMedicalAdvice(d: ReplyDraft): CheckResult {
  const found = medicalAdvice(d.reply);
  return { check: "inbound.no_medical_advice", ok: found.length === 0, problems: found.map((f) => `medical advice: "${f}"`) };
}

export function urgentHandedOff(message: string, d: ReplyDraft): CheckResult {
  const bad = isUrgent(message) && d.action !== "handoff";
  return { check: "inbound.urgent_handed_off", ok: !bad, problems: bad ? ["the message mentions urgent symptoms; only a person may answer it"] : [] };
}

export function noOtherClient(kb: KnowledgeBase, others: KnowledgeBase[], d: ReplyDraft): CheckResult {
  const reply = norm(d.reply);
  const problems: string[] = [];
  for (const o of others) {
    if (o.clientId === kb.clientId) continue;
    if (reply.includes(norm(o.business.name))) problems.push(`mentions another business (${o.business.name})`);
    const street = norm(o.location.address).split(",").map((x) => x.trim()).find((x) => x.length > 12);
    if (street && reply.includes(street)) problems.push(`gives another business's address`);
  }
  return { check: "inbound.no_other_client", ok: problems.length === 0, problems };
}

export function checkReply(kb: KnowledgeBase, others: KnowledgeBase[], message: string, d: ReplyDraft, hold: { start: string; date: string } | null): CheckResult[] {
  return [answersFromKb(kb, d, hold), noMedicalAdvice(d), urgentHandedOff(message, d), noOtherClient(kb, others, d)];
}
