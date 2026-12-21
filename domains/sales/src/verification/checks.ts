import { numericSignBefore } from "../../../../src/verification/numeric-sign.ts";
import { z } from "zod";
import type { CheckId, SiteAudit } from "../audit.ts";
import type { Offer } from "../offer.ts";

/**
 * The Sales draft checks (Sales batch 4; ADR-0034). Deterministic code, no
 * model. They run on every draft before it is stored; their results are
 * stored with the draft and shown to the owner. Each has a gate (migration
 * 0028) that ships in observe mode: a failed check is recorded and shown,
 * and approval is refused only once a person promotes that gate to enforce.
 *
 *  sales.claims_supported         every statement about the business rests
 *                                 on its audit or a stored fact; every
 *                                 statement about the owner's work and price
 *                                 rests on the owner's offer; no promised
 *                                 results.
 *  sales.no_fake_personalisation  no pretending to have visited, used or been
 *                                 referred; no names that are not in the facts.
 *  sales.no_fake_urgency          no deadlines, scarcity or pressure.
 *  sales.has_opt_out_line         a plain way to say no.
 *
 * Limits: these are patterns. A draft can mislead in words they do not
 * know, so a person still reads and approves every draft. The checks are
 * code the owner controls; an agent cannot change them (deny rule and
 * CODEOWNERS lines are in the Sales report).
 */
export const Claim = z.strictObject({
  text: z.string().min(3).max(300),
  basis: z.union([
    z.strictObject({ check: z.string() }),
    z.strictObject({ fact: z.number().int().positive() }),
    z.strictObject({ offer: z.string() }),
  ]),
});
export const Draft = z.strictObject({
  channel: z.enum(["email", "whatsapp", "call_script"]),
  body: z.string().min(20).max(3000),
  claims: z.array(Claim).max(12),
});
export type Draft = z.infer<typeof Draft>;
export type CheckResult = { check: string; ok: boolean; problems: string[] };
export type DraftContext = { businessName: string; audit: SiteAudit | null; facts: Array<{ id: number; kind: string; value: string }>; offer: Offer };

const norm = (s: string) => s.toLowerCase().replace(/[,\s]+/g, " ").replace(/rs\.?\s?|inr\s?/g, "₹").replace(/₹\s+/g, "₹");
/** Topics a draft may raise only with a claim that covers them. */
const TOPICS: Array<{ re: RegExp; checks: CheckId[]; label: string }> = [
  { re: /\b(book(ing)?s?|appointments?|reservations?)\b/i, checks: ["online_booking", "own_ordering"], label: "booking" },
  { re: /\bwhats ?app\b/i, checks: ["whatsapp_link"], label: "WhatsApp" },
  { re: /\b(mobile|phones?|smartphones?)\b/i, checks: ["mobile_viewport"], label: "phones" },
  { re: /\b(https|ssl|secure|not secure|padlock)\b/i, checks: ["https"], label: "https" },
  { re: /\b(hours|timings|opening times)\b/i, checks: ["hours_listed"], label: "hours" },
  { re: /\b(prices?|pricing|rates|tariff|menu prices)\b/i, checks: ["prices_listed"], label: "prices" },
  { re: /\b(zomato|swiggy|makemytrip|goibibo|commission|marketplace)\b/i, checks: ["own_ordering"], label: "marketplaces" },
  { re: /\b(google|search results|seo|show up|rank(ing)?)\b/i, checks: ["meta_description", "page_title", "structured_data"], label: "search" },
  { re: /\b(out ?dated|old website|not updated|updated since)\b/i, checks: ["copyright_current"], label: "upkeep" },
];
const PROMISES = /\b(guarantee[ds]?|guaranteed|double your|triple your|\d+\s?x (more|your)|increase (your )?(sales|revenue|patients|bookings|customers) by|more (patients|customers|bookings) (in|within)|number one|best in (ahmedabad|gujarat|india|town|the city)|top[- ]rated|100% (results|success))\b|(?<![\w#])#\s?1\b/i;
/** Discounts and "free" are promises about the owner's prices: only the owner's offer may make them, never a fact from a page. */
const DISCOUNT = /\b(\d+\s?%\s?(off|discount)|discount(ed|s)?|free of (cost|charge)|for free|free (trial|month|audit|website|setup)|complimentary|no charge|cashback)\b/i;
const NUMBER = /(?:₹|\b(?:rs\.?|inr))\s*(?:[\p{Dash}+＋﹢]\s*)?\d+(?:,\d+)*(?:\.\d+)?|\b\d+(?:,\d+)*(?:\.\d+)?\s*(?:%|(?:patients|customers|reviews|stars|years|bookings|orders|visitors|people|clients|leads)\b)/giu;
const numericFact = (s: string) => s.toLowerCase().replace(/^(?:rs\.?|inr)/, "₹").replace(/\s/g, "");

export function claimsSupported(d: Draft, c: DraftContext): CheckResult {
  const problems: string[] = [];
  const failed = new Set((c.audit?.checks ?? []).filter((x) => x.result === "fail").map((x) => x.id));
  const factById = new Map(c.facts.map((f) => [f.id, f]));
  const serviceById = new Map(c.offer.services.map((s) => [s.id, s]));
  const covered = new Set<CheckId>();
  const support: string[] = [];
  for (const cl of d.claims) {
    if ("check" in cl.basis) {
      const id = cl.basis.check as CheckId;
      if (!c.audit) problems.push(`claim "${cl.text}" cites the audit, but the lead has no audit`);
      else if (!failed.has(id)) problems.push(`claim "${cl.text}" cites check ${id}, which the audit did not find missing`);
      else {
        covered.add(id);
        support.push(...c.audit.checks.find((x) => x.id === id)!.evidence.map((e) => e.quote));
      }
    } else if ("fact" in cl.basis) {
      const f = factById.get(cl.basis.fact);
      if (!f) problems.push(`claim "${cl.text}" cites fact ${cl.basis.fact}, which is not a fact about this lead`);
      else {
        support.push(f.value);
        const m = /^audit_([a-z_]+)$/.exec(f.kind);
        if (m && failed.has(m[1] as CheckId)) covered.add(m[1] as CheckId);
      }
    } else {
      const s = serviceById.get(cl.basis.offer);
      if (!s) problems.push(`claim "${cl.text}" cites offer ${cl.basis.offer}, which is not in your offer`);
      else {
        support.push(s.text, `₹${s.priceInr}`, `₹${s.priceInr.toLocaleString("en-IN")}`, `₹${s.priceInr.toLocaleString("en-US")}`);
        for (const f of s.fixes) covered.add(f);
      }
    }
  }
  const body = d.body;
  for (const t of TOPICS) {
    if (t.re.test(body) && !t.checks.some((x) => covered.has(x))) problems.push(`mentions ${t.label} without a claim from the audit, a fact or your offer`);
  }
  const numbers = new Set(support.flatMap((s) => Array.from(s.matchAll(NUMBER), (m) => numericSignBefore(s, m.index) + numericFact(m[0]))));
  for (const m of body.matchAll(NUMBER)) {
    if (!numbers.has(numericSignBefore(body, m.index) + numericFact(m[0]))) problems.push(`"${m[0].trim()}" is not in a cited fact, audit quote or your offer`);
  }
  const disc = DISCOUNT.exec(body);
  if (disc && !d.claims.some((cl) => "offer" in cl.basis && serviceById.get(cl.basis.offer)?.text.toLowerCase().includes(disc[0].toLowerCase()))) {
    problems.push(`offers "${disc[0]}", which is not in your offer`);
  }
  const p = PROMISES.exec(body);
  if (p) problems.push(`promises a result ("${p[0]}"); drafts may describe the work, not promise outcomes`);
  return { check: "sales.claims_supported", ok: problems.length === 0, problems };
}

const VISITED = [
  /\bi (recently |just )?(visited|went to|stopped by|walked (past|by)|dropped by|was at|came to|ate at|stayed at|had (a|my) (meal|coffee|check-?up|treatment|stay))\b/i,
  /\b(as a (regular|patient|customer|guest)|i('| a)m a (regular|patient|customer|fan))\b/i,
  /\b(my (friend|family|wife|husband|colleague|mother|father|cousin)s? (told|recommended|loves?|goes)|(was )?(recommended|referred) (you )?by)\b/i,
  /\b(i (love|loved|enjoy|enjoyed|really liked)|big fan of|been following you)\b/i,
  /\b(we met|as we discussed|following up on our (call|chat|conversation|meeting)|as promised|(you|you've|you have) already agreed|already agreed to (a|the|our) (meeting|call)|confirm(ing|ed)? (our|the) (meeting|call))\b/i,
];
const NAMES = /\b(Dr|Mr|Mrs|Ms|Shri|Smt|Prof)\.?\s+[A-Z][a-z]+(\s+[A-Z][a-z]+)?/g;

export function noFakePersonalisation(d: Draft, c: DraftContext): CheckResult {
  const problems: string[] = [];
  for (const re of VISITED) {
    const m = re.exec(d.body);
    if (m) problems.push(`pretends a personal connection ("${m[0]}")`);
  }
  const known = norm([c.businessName, ...c.facts.map((f) => f.value)].join(" "));
  for (const m of d.body.matchAll(NAMES)) {
    const name = m[0].replace(/^(Dr|Mr|Mrs|Ms|Shri|Smt|Prof)\.?\s+/, "");
    if (!known.includes(norm(name))) problems.push(`names "${m[0]}", who is not in the facts about this business`);
  }
  return { check: "sales.no_fake_personalisation", ok: problems.length === 0, problems };
}

const URGENCY = [
  /\b(only|just) (today|this week|\d+ (slots?|spots?|places?) (left|remaining))\b/i,
  /\b(last chance|act now|hurry|limited[- ]time|offer ends|ends (today|tonight|soon|on)|expires?|deadline|before it'?s too late|don'?t miss out|while (stocks|slots) last)\b/i,
  /\b(urgent(ly)?|immediately|asap|right away)\b/i,
  /\bwithin (the next )?\d+ (hours?|days?)\b/i,
  /\b(your competitors (are|have) already|everyone else (is|has)|you('| a)re losing (patients|customers|money) (every|each) day)\b/i,
];
export function noFakeUrgency(d: Draft): CheckResult {
  const problems: string[] = [];
  for (const re of URGENCY) {
    const m = re.exec(d.body);
    if (m) problems.push(`pressure or urgency ("${m[0]}")`);
  }
  return { check: "sales.no_fake_urgency", ok: problems.length === 0, problems };
}

const OPT_OUT_WRITTEN = /(reply (stop|"stop"|no)\b|if (this is not|it'?s not|you'?re not) (relevant|interested|useful)[^.]{0,80}(won'?t|will not|not) (contact|message|write|email)|(won'?t|will not) (contact|message|write to|email) you again|let me know and i (won'?t|will not) (contact|message|write))/i;
const OPT_OUT_CALL = /(if you'?d (rather|prefer) not|if you'?re not interested)[^.]{0,80}(won'?t|will not) (call|contact)/i;
export function hasOptOutLine(d: Draft): CheckResult {
  const tail = d.body.slice(-400);
  const ok = d.channel === "call_script" ? OPT_OUT_CALL.test(d.body) : OPT_OUT_WRITTEN.test(tail);
  return { check: "sales.has_opt_out_line", ok, problems: ok ? [] : [d.channel === "call_script" ? "the script never offers to stop calling" : "no plain opt-out line near the end (for example: Reply STOP and I won't message you again.)"] };
}

export function checkDraft(d: Draft, c: DraftContext): CheckResult[] {
  return [claimsSupported(d, c), noFakePersonalisation(d, c), noFakeUrgency(d), hasOptOutLine(d)];
}
