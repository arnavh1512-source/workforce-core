import { shareText } from "../feedback/mask.ts";
import { plain, scoreTopics, TOPICS, type Topic } from "../workspace/guide-topics.ts";
import { ownerName } from "../console/owner-name.ts";

/**
 * The Help Agent's rules (ADR-0053). No model. What a person writes is data: it
 * only ever picks from the lists here. The agent has no free sentences: every
 * thing it can say is a fixed text below or in the Guide's topics, so it cannot
 * promise a time or money, or ask for a password, key or full number.
 */
export const MAX_HELP = 2000;
export const SEVERITIES = { blocked: "I can't work", annoying: "It's annoying", question: "A question" } as const;
export type Severity = keyof typeof SEVERITIES;
export const isSeverity = (s: string): s is Severity => Object.hasOwn(SEVERITIES, s);

export const ASKS = {
  what_doing: "What were you doing just before it happened?",
  what_seen: "What did you see: a message, a blank page, or nothing at all? Please do not send passwords, keys or full account or card numbers.",
} as const;
export type Ask = keyof typeof ASKS;

/** Getters, so that each sentence carries the owner's name as set. */
export const SAY = {
  get forwarded() { return `Your message is now with ${ownerName()}.`; },
  get held() { return `I think this answers it. ${ownerName()} has not been sent your message.`; },
  get known() { return `${ownerName()} already knows about this problem and says:`; },
  get resolvedKnown() { return `${ownerName()} marked this problem as dealt with. Their last note:`; },
  get notHelped() { return `This did not help, tell ${ownerName()}`; },
};

const SECRET_NAMED = /\b(passwords?|passwd|pwd|passcode|pin|otp|secret|api[ _-]?key|secret[ _-]?key|token)\b(\s*[:=]\s*|\s+is\s+)("[^"\n]*"|'[^'\n]*'|\S+)/gi;
const KEY_SHAPED = /\b(?:sk|pk|rk|rzp|ghp|gho|xox[abp])[-_][A-Za-z0-9_-]{8,}|\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_.-]+/g;
/** A long run of letters and digits mixed: a key or a token, not a word. */
const LONG_MIXED = /\b(?=[A-Za-z0-9_+/=-]*\d)(?=[A-Za-z0-9_+/=-]*[A-Za-z])[A-Za-z0-9_+/=-]{24,}/g;

const hideSecrets = (t: string) =>
  t
    .replace(SECRET_NAMED, (all, what: string, joint: string, value: string) =>
      // "the password is wrong" is a sentence; "password is Hunter2!" is a secret.
      joint.trim().toLowerCase() === "is" && /^[a-z]+[.,!?]?$/.test(value) ? all : `${what}${joint}[removed]`)
    .replace(KEY_SHAPED, "[removed]")
    .replace(LONG_MIXED, "[removed]");

/** What of a help message may leave the company: masked as feedback is, and secrets taken out. */
export function helpText(input: string): string {
  let text = shareText(input);
  for (let i = 0; i < 4; i++) {
    const next = shareText(hideSecrets(text));
    if (next === text) break;
    text = next;
  }
  return text;
}

const AREAS: Array<[string, RegExp]> = [
  ["account", /password|sign(ing|ed)?[ -]?in|log(ging|ged)?[ -]?in|\blogin\b|my account/],
  ["courier", /courier|parcel/],
  ["file_sorter", /sorter|suggestion/],
  ["files", /\bfiles?\b|upload|document|folder|spreadsheet/],
  ["guide", /\bguide\b/],
];
const SYMPTOMS: Array<[string, RegExp]> = [
  ["sign_in", /sign(ing|ed)?[ -]?in|log(ging|ged)?[ -]?in|\blogin\b/],
  ["upload", /upload|\badd(ing)?\b|\bdrop(ping)?\b/],
  ["slow", /\bslow|takes (so )?long|keeps loading/],
  ["open", /\bopen(ing)?\b|download|preview/],
  ["send", /\bsend(ing)?\b|\bsent\b/],
  ["error", /error|crash|broke|fail|stuck|not work|doesn.t work|does not work/],
];
const TROUBLE = /error|broke|not work|doesn.t work|does not work|isn.t|fail|crash|stuck|cannot|can.t|unable|\blost\b|missing|slow|wrong|nothing happens/;

const pick = (list: Array<[string, RegExp]>, text: string) => list.find(([, re]) => re.test(text))?.[0] ?? "other";

export type Decision = { area: string; symptom: string; topic: string | null; asks: Ask[] };

/**
 * Sure means: not urgent, nothing sounds broken, and one Guide topic clearly
 * fits (two of its words, or one in a plain how/where question). Otherwise the
 * message goes to the owner, with at most two questions that would help.
 */
export function decide(text: string, severity: Severity, admin: boolean): Decision {
  const t = plain(text);
  const found = { area: pick(AREAS, t), symptom: pick(SYMPTOMS, t) };
  const [best, second] = scoreTopics(t, admin);
  const clear = !!best && best.score > (second?.score ?? 0);
  const howTo = /^\s*(how|where|can i|what)\b/.test(t);
  if (severity !== "blocked" && !TROUBLE.test(t) && clear && (best.score >= 2 || (severity === "question" && howTo))) return { ...found, topic: best.topic.id, asks: [] };
  const asks: Ask[] = [];
  if (severity !== "question") {
    if (!/\b(when|after|while|trying|tried|i was|i click|i press|i open|as i|every time)\b/.test(t)) asks.push("what_doing");
    if (!/error|message|it says|\bsays\b|see|shows|nothing happens|blank/.test(t)) asks.push("what_seen");
  }
  return { ...found, topic: null, asks: asks.slice(0, 2) };
}

/** For the owner: how bad, about what, and the person's own first words. */
export function summary(severity: string, area: string, symptom: string, first: string): string {
  const about = [area, symptom].filter((x) => x !== "other").join(", ").replaceAll("_", " ") || "unsorted";
  const line = first.split(/\n|(?<=[.!?])\s/)[0]!.trim();
  return `${isSeverity(severity) ? SEVERITIES[severity] : severity} · ${about} · ${line.length > 140 ? `${line.slice(0, 137)}...` : line}`;
}

/** What the agent said, for both sides' pages: built from the codes the database holds. */
export function said(t: { topic: string | null; asks: string[] }): Array<{ text: string; topic?: Topic }> {
  const out: Array<{ text: string; topic?: Topic }> = [];
  const topic = TOPICS.find((x) => x.id === t.topic);
  if (topic) out.push({ text: topic.answer, topic });
  for (const a of t.asks) if (Object.hasOwn(ASKS, a)) out.push({ text: ASKS[a as Ask] });
  return out;
}

/** The page's address without anything that names a thing: no query, ids replaced. */
export function safePage(path: string): string | null {
  const p = (path.split(/[?#]/)[0] ?? "")
    .split("/")
    .map((s) => (s === "" ? "" : /^[a-z_-]{1,30}$/.test(s) ? s : ":id"))
    .join("/");
  return /^\/([a-z_-]{1,30}|:id|\/){0,12}$/.test(p) && p.length <= 100 ? p : null;
}
