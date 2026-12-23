import { shareText } from "../feedback/mask.ts";

/**
 * What a company tells the Agent Maker (ADR-0052): plain words, masked before
 * they are stored, and the checklist of what the agent may touch. The rules
 * here ask for what is missing (at most five questions) and say back what was
 * understood. No model: nothing here guesses.
 */
export const TYPES = { sort: "Sort things into places", draft: "Write drafts", check: "Check for mistakes or gaps", summarise: "Sum things up", answer: "Prepare answers" } as const;
export type AgentType = keyof typeof TYPES;
export const HOW_OFTEN = { few_a_week: "A few times a week", few_a_day: "A few times a day", dozens_a_day: "Dozens of times a day", hundreds_a_day: "Hundreds of times a day" } as const;
export type HowOften = keyof typeof HOW_OFTEN;
export const OUTSIDE = { email: "Email", bank: "Bank", software: "Other software" } as const;
export const ACTIONS = {
  suggestFiling: "Suggest where a file belongs", writeDrafts: "Write drafts for a person", courierSend: "Propose sending by Courier",
  askQuestions: "Ask questions", readList: "Read a list your company uploads",
} as const;
export type Action = keyof typeof ACTIONS;
export type Rights = { readFiles: string[] } & Record<Action, boolean>;
export const TEXTS = ["name", "purpose", "trigger", "steps", "never", "judged", "type", "howOften", "outsideNote"] as const;
export type Example = { input: string; wanted: string };
export type Spec = Partial<Record<(typeof TEXTS)[number], string>> & { examples?: Example[] };
export type Request = { spec: Spec; rights: Rights; departments: string[]; outside: string[] };

export const MAX_TEXT = 2000;
export const MAX_QUESTIONS = 5;

const clean = (s: string) => shareText(s.slice(0, MAX_TEXT)).slice(0, MAX_TEXT + 500);
const one = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";

/** A posted form to a request. Unknown values are dropped, never kept. */
export function fromForm(f: Map<string, string[]>): Request {
  const spec: Spec = {};
  for (const k of TEXTS) spec[k] = clean(one(f, k)).trim();
  spec.name = spec.name!.replace(/\s+/g, " ").slice(0, 60).trim();
  if (!Object.hasOwn(TYPES, spec.type!)) spec.type = "";
  if (!Object.hasOwn(HOW_OFTEN, spec.howOften!)) spec.howOften = "";
  spec.examples = [1, 2, 3].map((n) => ({ input: clean(one(f, `input${n}`)).trim(), wanted: clean(one(f, `wanted${n}`)).trim() }));
  const rights = { readFiles: [...new Set(f.get("read") ?? [])] } as Rights;
  for (const a of Object.keys(ACTIONS) as Action[]) rights[a] = f.get("may")?.includes(a) ?? false;
  return { spec, rights, departments: [...new Set(f.get("department") ?? [])], outside: Object.keys(OUTSIDE).filter((o) => f.get("outside")?.includes(o)) };
}

const MENTIONS: Array<[string, RegExp]> = [
  ["email", /\be-?mails?\b|\bgmail\b|\boutlook\b/i], ["bank", /\bbank(ing)?\b|\bupi\b|\bpay(ment)?s? out\b/i], ["software", /\bwhatsapp\b|\btally\b|\bcrm\b|\bshopify\b|\bexcel online\b|\bsms\b/i],
];

/** What is still missing or unclear, most important first. */
export function gaps(r: Request): string[] {
  const s = r.spec;
  const out: string[] = [];
  const need = (ok: unknown, q: string) => void (ok || out.push(q));
  need(s.name, "What should the agent be called?");
  need(s.purpose, "In one or two lines, what is it for?");
  need(s.type, "What kind of work is it: sorting, drafting, checking, summing up or answering?");
  need(s.trigger, "What starts it? For example: a new file, a question, a time of day.");
  need(s.steps, "What steps should it follow?");
  need(s.never, "What must it never do?");
  need(r.departments.length, "Which department or departments is it for?");
  need((s.examples ?? []).filter((e) => e.input && e.wanted).length === 3, "Please give three real examples: what comes in, and what you want out.");
  need(s.howOften, "How often will it be used?");
  need(s.judged, "How will you judge whether it does the job well?");
  // Not needed to confirm, but worth asking.
  const words = [s.purpose, s.trigger, s.steps].join(" ");
  for (const [kind, re] of MENTIONS) {
    if (re.test(words) && !r.outside.includes(kind)) out.push(`You mention ${OUTSIDE[kind as keyof typeof OUTSIDE].toLowerCase()}. The agent cannot reach it. Should it be marked as separate work?`);
  }
  if (!r.rights.readFiles.length && !r.rights.readList) out.push("It may read no files and no list. Is it right that it only sees what a person types to it?");
  return out;
}
export const questions = (r: Request) => gaps(r).slice(0, MAX_QUESTIONS);
/** The database decides the same: see wf._wm_complete. */
export function complete(r: Request): boolean {
  const s = r.spec;
  return !!(s.name && s.purpose && s.trigger && s.steps && s.never && s.judged && s.type && s.howOften && r.departments.length
    && s.examples?.length === 3 && s.examples.every((e) => e.input.trim() && e.wanted.trim()));
}

const list = (a: string[]) => (a.length < 2 ? (a[0] ?? "") : `${a.slice(0, -1).join(", ")} and ${a.at(-1)!}`);

/** "This is what I understood": every line comes from what was entered. */
export function understood(r: Request, departmentName: (slug: string) => string): string[] {
  const s = r.spec;
  const may = [
    ...(r.rights.readFiles.length ? [`Read the files of ${list(r.rights.readFiles.map(departmentName))}`] : []),
    ...(Object.keys(ACTIONS) as Action[]).filter((a) => r.rights[a]).map((a) => ACTIONS[a]),
  ];
  return [
    `An agent called "${s.name}" for ${list(r.departments.map(departmentName))}.`,
    `Purpose: ${s.purpose}`,
    `Kind of work: ${TYPES[s.type as AgentType] ?? "not chosen"}. It starts when: ${s.trigger}`,
    `Steps: ${s.steps}`,
    `It must never: ${s.never}`,
    `It may: ${may.length ? may.join("; ") : "only answer what a person types to it"}. Nothing else.`,
    ...(r.outside.length ? [`Needs separate work, not part of this agent: ${list(r.outside.map((o) => OUTSIDE[o as keyof typeof OUTSIDE]))}${s.outsideNote ? ` (${s.outsideNote})` : ""}.`] : []),
    `Used: ${HOW_OFTEN[s.howOften as HowOften] ?? "not said"}. You will judge it by: ${s.judged}`,
    `It only suggests. A person decides everything it proposes.`,
  ];
}

/** What a built version may see and do, in plain words for the company. */
export function accessWords(access: { permissions: string[]; proposes: string[] }, departmentName: (slug: string) => string): { sees: string[]; does: string[] } {
  const reads = access.permissions.filter((p) => p.startsWith("files:read:")).map((p) => departmentName(p.slice(11)));
  const sees = [...(reads.length ? [`The files of ${list(reads)}, with account and ID numbers hidden`] : []),
    ...(access.permissions.includes("list:read") ? ["A list your company uploads for it"] : []), "What a person types to it"];
  const words: Record<string, string> = { note: "Write a note for a person", filing: "Suggest where a file belongs", draft: "Write a draft", send: "Propose a Courier parcel", question: "Ask a question" };
  return { sees, does: access.proposes.map((p) => words[p] ?? p) };
}
