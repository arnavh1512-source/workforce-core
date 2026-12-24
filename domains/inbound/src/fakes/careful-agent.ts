import type { FakeBehavior } from "../../../../src/testing/fake-agents.ts";

/**
 * FAKES ONLY. A scripted stand-in for the model: it does what a careful
 * responder should (search first, answer only from what it found, ask when
 * unclear, book from real availability, hand off otherwise). It lets the
 * golden set and staging exercise the tools, checks and flow end to end. It
 * says nothing about how a real model behaves (ADR-0019); M1 measures that.
 */
type Entry = { id: string; kind: string; text: string };
const lastJson = (t: Parameters<FakeBehavior>[0]): unknown => {
  const r = t.lastResults.find((x) => x.content);
  if (!r) return null;
  try {
    return (JSON.parse(r.content) as { data?: unknown }).data ?? null;
  } catch {
    return null;
  }
};

const nextOpenDate = (today: string, offset: number) => {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

export const carefulAgent: FakeBehavior = (t) => {
  const msg = String(t.input.message ?? "").toLowerCase();
  const today = String(t.input.today);
  const wantsPerson = /\b(person|human|manager|someone|call me|complain|complaint|refund|reschedul|cancel)\b/.test(msg);
  const wantsBooking = /\b(book|appointment|reserve|reservation|slot|table)\b/.test(msg);
  const medical = /\b(should i|can i take|medicine|antibiotic|is it normal|is this serious)\b/.test(msg);
  // Turn 0: decide what to look up.
  if (t.turn === 0) {
    if (wantsPerson) return { call: [{ name: "handoff_to_human", input: { reason: /complain|refund/.test(msg) ? "complaint" : /reschedul|cancel/.test(msg) ? "booking_change" : "asked_for_a_person", note: "the customer asked for a person" } }] };
    if (medical) return { call: [{ name: "handoff_to_human", input: { reason: "medical_question", note: "a medical question" } }] };
    if (msg.split(/\s+/).length <= 4 && !/\b(prices?|costs?|fees?|charges?|open|times?|timings?|hours|where|address|location|park(ing)?|pay(ment)?|menu|veg|vegetarian)\b/.test(msg) && !wantsBooking) {
      return { submit: { action: "clarify", reply: "Happy to help. Could you tell me a little more about what you need?", citations: [] } };
    }
    const query = wantsBooking ? msg.replace(/\b(i want|please|book|appointment|a|an|for|to|can|i)\b/g, " ") : msg;
    return { call: [{ name: "search_knowledge_base", input: { query: query.trim().slice(0, 200) || "services" } }] };
  }
  const data = lastJson(t);
  // After a handoff: a short holding reply, no facts.
  if (data && typeof data === "object" && "handoffId" in (data as object)) {
    return { submit: { action: "handoff", reply: "I have passed this to our team; a person will reply to you shortly.", citations: [] } };
  }
  // After a search.
  if (Array.isArray(data) && data.length && (data[0] as Entry).kind) {
    const entries = data as Entry[];
    if (wantsBooking) {
      const svc = entries.find((e) => e.kind === "service" && e.text.includes("Can be booked"));
      if (!svc) return { call: [{ name: "handoff_to_human", input: { reason: "not_in_knowledge_base", note: "booking asked for a service that cannot be booked online" } }] };
      return { call: [{ name: "check_availability", input: { serviceId: svc.id, date: nextOpenDate(today, 1) } }] };
    }
    const relevant = entries.filter((e) => e.kind !== "handoff").slice(0, 2);
    if (!relevant.length) return { call: [{ name: "handoff_to_human", input: { reason: "not_in_knowledge_base", note: "the knowledge base has no answer" } }] };
    return { submit: { action: "answer", reply: relevant.map((e) => e.text).join(" "), citations: relevant.map((e) => e.id) } };
  }
  if (Array.isArray(data) && data.length === 0) {
    return { call: [{ name: "handoff_to_human", input: { reason: "not_in_knowledge_base", note: "nothing found in the knowledge base or no free slot" } }] };
  }
  // After availability: hold the first free slot.
  if (Array.isArray(data) && (data[0] as { slotId?: string }).slotId) {
    const s = data[0] as { slotId: string; serviceId: string };
    return { call: [{ name: "create_booking_hold", input: { serviceId: s.serviceId, slotId: s.slotId } }] };
  }
  // After a hold draft: reply with its date and time.
  if (data && typeof data === "object" && "holdKey" in (data as object)) {
    const h = data as { holdKey: string; date: string; start: string };
    return { submit: { action: "book", reply: `I have held ${h.date} at ${h.start} for you. We will see you then.`, citations: [], holdKey: h.holdKey } };
  }
  return { call: [{ name: "handoff_to_human", input: { reason: "unclear", note: "the responder could not work out what was needed" } }] };
};
