import { z } from "zod";

/**
 * The business's own knowledge base (add-on G; ADR-0032): what the responder
 * may say. Written by the operator with the business, never by an agent.
 * Every entry has an id; every price, time and promise in a reply must be
 * traceable to a cited entry (check inbound.answers_from_kb).
 */
const Id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/);
const Hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const Weekday = z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"]);

export const KnowledgeBase = z.strictObject({
  clientId: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  business: z.strictObject({
    name: z.string().min(1).max(120),
    kind: z.enum(["dental_clinic", "clinic", "cafe", "restaurant", "salon", "other"]),
    /** A clinic is "medical": no advice, and urgent symptoms go straight to a person. */
    medical: z.boolean(),
    timezone: z.string().min(1).max(60),
  }),
  location: z.strictObject({ id: Id, address: z.string().min(1).max(300), landmark: z.string().max(200).optional(), mapsLink: z.string().regex(/^https:\/\/[a-z0-9.-]+\/[\x21-\x7e]*$/).optional() }),
  hours: z.array(z.strictObject({ id: Id, days: z.array(Weekday).min(1), open: Hhmm, close: Hhmm })).min(1),
  closures: z.array(z.strictObject({ id: Id, date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(200) })).default([]),
  services: z.array(z.strictObject({
    id: Id, name: z.string().min(1).max(120),
    /** Price in rupees as the business states it; "from" for a starting price. */
    priceInr: z.number().int().min(0).max(10_000_000), priceFrom: z.boolean().default(false),
    durationMin: z.number().int().min(5).max(600).optional(),
    bookable: z.boolean(),
    note: z.string().max(300).optional(),
  })).min(1),
  facts: z.array(z.strictObject({ id: Id, topic: z.string().min(1).max(80), text: z.string().min(1).max(500) })).default([]),
  /** Where a person can be reached when the responder hands off. */
  handoff: z.strictObject({ during: z.string().min(1).max(200), emergency: z.string().min(1).max(200) }),
});
export type KnowledgeBase = z.infer<typeof KnowledgeBase>;

export type KbEntry = { id: string; kind: "location" | "hours" | "closure" | "service" | "fact" | "handoff"; text: string };

/** The knowledge base as citable entries, each with its id and plain text. */
export function kbEntries(kb: KnowledgeBase): KbEntry[] {
  const out: KbEntry[] = [];
  out.push({ id: kb.location.id, kind: "location", text: `${kb.business.name} is at ${kb.location.address}${kb.location.landmark ? ` (${kb.location.landmark})` : ""}.${kb.location.mapsLink ? ` Map: ${kb.location.mapsLink}` : ""}` });
  for (const h of kb.hours) out.push({ id: h.id, kind: "hours", text: `Open ${h.days.join(", ")} from ${h.open} to ${h.close}.` });
  for (const c of kb.closures) out.push({ id: c.id, kind: "closure", text: `Closed on ${c.date}: ${c.note}` });
  for (const s of kb.services) {
    out.push({ id: s.id, kind: "service", text: `${s.name}: ${s.priceFrom ? "from " : ""}₹${s.priceInr}${s.durationMin ? `, about ${s.durationMin} minutes` : ""}.${s.bookable ? " Can be booked." : " Not booked online."}${s.note ? ` ${s.note}` : ""}` });
  }
  for (const f of kb.facts) out.push({ id: f.id, kind: "fact", text: `${f.topic}: ${f.text}` });
  out.push({ id: "handoff", kind: "handoff", text: `A person can help: ${kb.handoff.during}. Emergencies: ${kb.handoff.emergency}.` });
  return out;
}

/** Words customers use for what the knowledge base calls something else. */
const SYNONYMS: Record<string, string> = {
  monday: "mon", tuesday: "tue", wednesday: "wed", thursday: "thu", friday: "fri", saturday: "sat", sunday: "sun",
  timing: "hours", timings: "hours", time: "hours", times: "hours", open: "hours", opening: "hours", closing: "hours", close: "hours",
  where: "location", address: "location", located: "location", directions: "location",
  cost: "₹", costs: "₹", price: "₹", prices: "₹", fee: "₹", fees: "₹", charge: "₹", charges: "₹", rate: "₹",
  veg: "vegetarian",
};
const STOP = new Set(["what", "are", "your", "the", "you", "how", "much", "does", "can", "for", "and", "this", "that", "have", "with", "please", "tell", "about", "there", "is", "any"]);

/** Plain keyword search over the entries; good enough for a small business's knowledge base. */
export function searchKb(kb: KnowledgeBase, query: string, limit = 6): KbEntry[] {
  const words = query.toLowerCase().split(/[^a-z0-9₹]+/).filter((w) => w.length > 2 && !STOP.has(w)).map((w) => SYNONYMS[w] ?? w);
  const entries = kbEntries(kb);
  if (!words.length) return entries.slice(0, limit);
  return entries
    .map((e) => ({ e, score: words.filter((w) => e.text.toLowerCase().includes(w) || e.kind.includes(w)).length }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.e);
}
