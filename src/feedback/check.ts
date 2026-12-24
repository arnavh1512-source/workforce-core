import { isTopic, type Kind, type Topic } from "./topics.ts";

/**
 * The Feedback Agent's check, by rules (ADR-0049). The text is data: it is only
 * ever counted and compared, never followed. A duplicate is a repeat by the SAME
 * company; the same wish from another company counts again.
 */
export type Item = {
  id: number; company: string; rating: number; topic: string; text: string; answer: string | null;
  asked: boolean; result: "clear" | "duplicate" | "unclear" | null; kind: string | null; checkedTopic: string | null;
};
export type Check = { result: "clear" | "duplicate" | "unclear"; reason: string; kind: Kind; topic: Topic; duplicateOf: number | null; question: string | null };

export const SAME_MEANING = 0.75;

const STOP = new Set("a an the is are was were be been it its this that these those i we you they he she my our your me us to of in on at for with and or but so as very really just please too also can could would should do does did have has had there here when then from by".split(" "));
/** Words that say how someone feels and not what happened. */
const EMPTY_TALK = new Set("good bad nice great ok okay fine poor terrible awful worst best love hate like app site page thing things stuff something anything nothing not no never more better fix improve please help".split(" "));
const PLACEHOLDER = /\[email removed\]|x{2,}\w*/gi;

export function words(text: string): string[] {
  return text.normalize("NFKC").toLowerCase().replace(PLACEHOLDER, " ").replace(/['’]/g, "").match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
}
const meaningful = (text: string) => words(text).filter((w) => !STOP.has(w) && !/^\d+$/.test(w)).map((w) => (w.length > 3 ? w.replace(/(?:ing|ed|es|s)$/, "") : w));

export function similarity(a: string, b: string): number {
  const x = new Set(meaningful(a)), y = new Set(meaningful(b));
  if (!x.size || !y.size) return 0;
  const both = [...x].filter((w) => y.has(w)).length;
  return both / (x.size + y.size - both);
}

const KIND_WORDS: ReadonlyArray<[Kind, RegExp]> = [
  ["wrong_result", /\b(wrong|incorrect|mistakes?|mixed up|inaccurate)\b/],
  ["not_working", /\b(errors?|crash\w*|broken?|fail\w*|not working|cannot|cant|wont|doesnt|does not|stuck|freez\w*)\b/],
  ["too_slow", /\b(slow\w*|takes (so |too )?long|lags?|hangs?|forever)\b/],
  ["hard_to_understand", /\b(confus\w*|unclear|understand|hard|difficult|complicated|find)\b/],
  ["missing", /\b(add|need\w*|want\w*|missing|wish\w*|no way|should have|would like)\b/],
];
export function kindOf(text: string, rating: number): Kind {
  const t = words(text).join(" ");
  for (const [kind, re] of KIND_WORDS) if (re.test(t)) return kind;
  return rating >= 4 ? "praise" : "other";
}

const TOPIC_WORDS: ReadonlyArray<[Topic, RegExp]> = [
  ["courier", /\b(courier|parcels?)\b/],
  ["files", /\b(files?|upload\w*|download\w*|documents?)\b/],
  ["account", /\b(password|sign ?in|log ?in)\b/],
  ["tools", /\b(integrations?|connect(ed|ing|ion)? (a |an |my |the |our )?tools?)\b/],
  ["answers", /\banswers?\b/],
];
/** Feedback filed under "something else" goes to the topic its words name, when they name one. */
export function topicOf(chosen: string, text: string): Topic {
  if (chosen !== "other" && isTopic(chosen)) return chosen;
  const t = words(text).join(" ");
  return TOPIC_WORDS.find(([, re]) => re.test(t))?.[0] ?? "other";
}

export const QUESTION = "Thank you for your feedback. Could you tell us what you were trying to do, and what happened?";

/** `earlier`: the clear feedback to compare with (only the same company's and topic's counts). */
export function check(item: Item, earlier: ReadonlyArray<Item>): Check {
  const text = [item.text, item.answer ?? ""].join("\n").trim();
  const topic = topicOf(item.topic, text);
  const kind = kindOf(text, item.rating);
  const unclear = (reason: string): Check => ({ result: "unclear", reason, kind, topic, duplicateOf: null, question: item.asked ? null : QUESTION });
  const said = meaningful(text);
  if (!said.length) return unclear("no text");
  // Scripts written without spaces give few "words": long text is not too short.
  if (said.length < 2 && said.join("").length < 12) return unclear("too short to use");
  if (said.every((w) => EMPTY_TALK.has(w))) return unclear("does not say what happened");
  const plain = words(text).join(" ");
  for (const o of earlier) {
    if (o.id === item.id || o.company !== item.company || o.result !== "clear" || o.checkedTopic !== topic) continue;
    const other = [o.text, o.answer ?? ""].join("\n").trim();
    if (words(other).join(" ") === plain) return { result: "duplicate", reason: "the same text again", kind, topic, duplicateOf: o.id, question: null };
    // "not working" and "working" are one word apart and mean the opposite.
    const not = (t: string) => /\b(not|no|never|cannot|cant|wont|doesnt|isnt|dont)\b/.test(words(t).join(" "));
    if (not(other) === not(text) && similarity(other, text) >= SAME_MEANING) return { result: "duplicate", reason: "says the same as an earlier one", kind, topic, duplicateOf: o.id, question: null };
  }
  return { result: "clear", reason: "says what it is about", kind, topic, duplicateOf: null, question: null };
}
