/**
 * Repeated work (decision 55): noticed by code, so it costs nothing, and held to the owner's five steps
 * (docs/rules/five-step-ops.md): question, delete, simplify, speed up, and only then let the agent take over.
 * Pure functions. No custom agent is ever made (decision 56): the department's own agent does the job.
 */
export type Asked = { id: string; by: string; question: string; at: Date; accepted: boolean; opened: boolean };
export type Rhythm = { every: "day" | "week" | "month"; day: number };
export type Repeat = { by: string; question: string; ids: string[]; times: number; rhythm: Rhythm | null };

const DAY = 86_400_000;
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
/** Words that say when or how politely, not what. "not", "most", "least", "from" and "to" stay: they change the work. */
const FILLER = new Set(("a an the of for in on at by with and or is are was were be been do does did have has had our my we i me us you your it its this that these those there "
  + "please pls kindly can could would will shall want need show give tell make made create prepare send get find which what who how when where "
  + "yet now today tomorrow yesterday current last next previous past recent new again week weekly month monthly year yearly day daily quarter date till until upto "
  + "ka ki ke ko se hai hain mera meri hamara kar karo do de dena banao bana banana chahiye aur ek yeh ye wo kya jo abhi "
  + "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december "
  + "jan feb mar apr jun jul aug sep sept oct nov dec").split(" "));
const stem = (w: string) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

function words(question: string): Set<string> {
  const all = question.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}]+/gu) ?? [];
  return new Set(all.filter((w) => w.length > 1 && !FILLER.has(w)).map(stem));
}

/** Whether two requests ask for the same kind of work. Strict on purpose: a miss is better than a false alarm. */
export function alike(a: string, b: string): boolean {
  const x = words(a), y = words(b);
  if (x.has("not") !== y.has("not")) return false;
  const both = [...x].filter((w) => y.has(w)).length;
  return both >= 2 && both / (x.size + y.size - both) >= 0.65;
}

/** The day in India, as a count of days: 0 is a Thursday. */
const indiaDay = (d: Date) => Math.floor((d.getTime() + 330 * 60_000) / DAY);
const mostOften = (all: number[]) => [...new Set(all)].sort((a, b) => all.filter((x) => x === b).length - all.filter((x) => x === a).length || a - b)[0]!;

export function rhythm(dates: Date[]): Rhythm | null {
  const days = [...new Set(dates.map(indiaDay))].sort((a, b) => a - b);
  const gaps = days.slice(1).map((d, i) => d - days[i]!);
  if (gaps.length < 2) return null;
  const all = (from: number, to: number) => gaps.every((g) => g >= from && g <= to);
  if (all(1, 3) && gaps.filter((g) => g === 1).length * 2 > gaps.length) return { every: "day", day: 1 };
  if (all(5, 9)) return { every: "week", day: mostOften(days.map((d) => ((d + 3) % 7) + 1)) };
  if (all(26, 36)) return { every: "month", day: Math.min(28, mostOften(days.map((d) => new Date(d * DAY).getUTCDate()))) };
  return null;
}

/** The kinds of work one person asked for on three different days within thirty, or month after month. */
export function findRepeats(asked: Asked[], now: Date): Repeat[] {
  const kinds: Asked[][] = [];
  for (const a of [...asked].sort((x, y) => y.at.getTime() - x.at.getTime())) {
    if (now.getTime() - a.at.getTime() > 100 * DAY) continue;
    const kind = kinds.find((k) => k[0]!.by === a.by && k.every((o) => alike(o.question, a.question)));
    if (kind) kind.push(a);
    else kinds.push([a]);
  }
  return kinds.flatMap((k) => {
    const beat = rhythm(k.map((a) => a.at));
    const days = (list: Asked[]) => new Set(list.map((a) => indiaDay(a.at))).size;
    const enough = days(k.filter((a) => now.getTime() - a.at.getTime() <= 30 * DAY)) >= 3 || (beat?.every === "month" && days(k) >= 3);
    return enough ? [{ by: k[0]!.by, question: k[0]!.question, ids: k.map((a) => a.id), times: days(k), rhythm: beat }] : [];
  }).sort((a, b) => b.times - a.times);
}

/** null: nobody has said. It is asked, never assumed. */
export type Facts = {
  times: number; opened: number; accepted: number; changed: number; notRight: number;
  /** The wording and what is wanted have stopped changing. */
  settled: boolean;
  rhythm: Rhythm | null;
  /** Names of the files the accepted answers were made from. */
  files: string[];
  needed: boolean | null; quickCheck: boolean | null; cheapMistake: boolean | null;
};
export type Box = "needed" | "quickCheck" | "cheapMistake";
export type Decision = { verdict: "drop" | "tell_us" | "by_hand_first" | "keep_by_hand" | "take_over"; why: string; questions: Array<{ box: Box; ask: string }> };

export const QUESTIONS: ReadonlyArray<{ box: Box; ask: string }> = [
  { box: "needed", ask: "Does somebody use the result, or would nobody miss it?" },
  { box: "quickCheck", ask: "Can you see within a minute whether the result is right?" },
  { box: "cheapMistake", ask: "If a result is wrong, is it easy to notice and put right?" },
];

/** In the order of the five steps: first whether the job should be there at all. */
export function verdict(f: Facts): Decision {
  const say = (v: Decision["verdict"], why: string, questions: Decision["questions"] = []): Decision => ({ verdict: v, why, questions });
  if (f.needed === false) return say("drop", "Nobody needs the result, so the best step is to stop asking for it.");
  if (f.needed === null && f.times >= 3 && f.opened === 0) return say("drop", `Nobody opened the last ${f.times} results. Perhaps this can stop.`);
  if (f.cheapMistake === false) return say("keep_by_hand", "A wrong result would cost too much here. Keep asking for it yourself and read it each time.");
  if (f.accepted < 3) return say("by_hand_first", `You accepted ${f.accepted} of ${f.times}. After three good ones the agent can take it over.`);
  if (f.notRight * 3 >= f.times) return say("by_hand_first", `${f.notRight} of ${f.times} were not right. Get it right by hand first.`);
  if (!f.settled) return say("by_hand_first", "What you ask for still changes. Let it settle first.");
  if (!f.files.length) return say("by_hand_first", "It is not clear yet which file this is made from.");
  if (f.quickCheck === false) return say("by_hand_first", "Nobody could tell quickly whether a result is right. Agree first on how to check it.");
  const open = QUESTIONS.filter((q) => f[q.box] === null);
  if (open.length) return say("tell_us", "Almost ready. Only you can answer this.", open);
  return say("take_over", `You asked ${f.times} times and accepted ${f.accepted}. The agent can take this over.`);
}

export type Blueprint = { job: string; starts: string; takesIn: string[]; steps: string[]; givesBack: string; saysYes: string; checked: string; ifWrong: string; stops: string; missing: string[] };

/** The whole plan, from what is known. What is not known is listed, never made up. */
export function blueprint(o: { question: string; department: string; agent: string; facts: Facts }): Blueprint {
  const { facts: f } = o;
  const when = f.rhythm;
  return {
    job: o.question,
    starts: !when ? "When you press Do it now" : when.every === "day" ? "Every day, in the morning" : when.every === "week" ? `Every ${WEEKDAYS[when.day - 1]}, in the morning` : `On day ${when.day} of every month, in the morning`,
    takesIn: f.files.map((name) => `${name}, the newest version in ${o.department}`),
    steps: [
      `${o.agent[0]!.toUpperCase()}${o.agent.slice(1)} checks that the file is newer than last time. If not, it asks for it and waits.`,
      "It does the job as you accepted it before.",
      "Our software does the sums again, and a second agent reads the answer.",
      "It says what changed since last time, first.",
    ],
    givesBack: f.accepted ? `The same kind of answer as the ${f.accepted} you accepted, in Outcome under ${o.department}.` : `An answer in Outcome under ${o.department}. You have not accepted one yet.`,
    saysYes: "You. Nothing is sent, paid or changed anywhere.",
    checked: f.quickCheck ? "You can see within a minute whether it is right." : "Not agreed yet.",
    ifWrong: "Press Not right. After two in a row the agent stops and gives the job back to you.",
    stops: "Whenever you press Stop. It also stops by itself when three results in a row were not opened.",
    missing: [...(when ? [] : ["No fixed day found: choose one, or start it yourself."]), ...(f.files.length ? [] : ["Which file it is made from."]), ...(f.quickCheck === null ? ["How you would check a result."] : [])],
  };
}
