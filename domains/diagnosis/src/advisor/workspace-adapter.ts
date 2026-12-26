import { TOOLS } from "../../../../src/connectors/index.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import type { FakeBehavior } from "../../../../src/testing/fake-agents.ts";
import { IN_THE_ANSWER } from "../../../../src/workspace/export/document.ts";
import type { Adapter, Reason } from "../../../../src/workspace/runner.ts";
import { isStale, type Briefing } from "./briefing.ts";
import { pickAnswers, quiet } from "./memory.ts";
import { draftNote, standInDraft } from "./playbook.ts";
import { ADVISOR, ROLE_CARDS, roleCard } from "./roles.ts";
import { advise, makeBriefing, type AdvisorDeps, type AdvisorOutcome } from "./run.ts";
import { LEVEL_FOR } from "./size.ts";
import { splitGoal, splitInput, standInSplit } from "./split.ts";
import { DEPARTMENTS } from "../../../../src/workspace/guide-words.ts";
import { safeFileName } from "../ingest/common.ts";

/**
 * An AI employee on the portal (ADR-0065): a person's request, the files that
 * person may see, a finished answer in Outcome. The database decides which files.
 */
const reasonOf = (detail: string): Reason => (/spend_cap/.test(detail) ? "spend_cap" : /budget_exhausted|token_limit/.test(detail) ? "budget" : /provider/.test(detail) ? "provider" : /no file/.test(detail) ? "bad_file" : "failed");

/** The whole of a long goal, as a file of this job only (ADR-0092). Its words are data, as every document's. */
const GOAL_FILE = "company-goal.txt";
const READ_THE_GOAL = `\n\nThe goal above is cut short. Read the document ${GOAL_FILE} for the whole of it before you answer: something that matters may stand at its end.`;

/** Stands in while real AI is off: it opens the files and says so, and answers nothing it cannot. */
export const standInAdvisor = (): FakeBehavior => {
  let files = 0;
  return (t) => {
    if ("files" in t.input) return { submit: { size: "normal", why: "no real AI looked at it" } };
    if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (t.turn === 0) return { call: [{ name: "list_files", input: {} }] };
    const d = (JSON.parse(t.lastResults[0]!.content) as { data: { tables: unknown[]; documents: unknown[] } }).data;
    files = d.tables.length + d.documents.length;
    const words = files ? "The files could be opened and your request arrived." : "Your request arrived. There are no files here yet: add some first.";
    return { submit: { kind: "delivered", title: "Test answer, made without real AI", short: { answer: { text: `${words} Switch real AI on to get the real answer.`, cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } };
  };
};

const action1 = (short: string): string | undefined => /^1\. (.*)$/m.exec(short)?.[1];
type Section = { heading: string; text: string };
/** The finished answer in Outcome's shape. Nothing is left out: what does not fit the short lines is in the sections. */
export function toWork(out: Extract<AdvisorOutcome, { answer: unknown }>, o: { title: string; scope: string; files: string[] }): Record<string, unknown> {
  const [title, ...rest] = out.text.split("\n");
  const sections: Section[] = [{ heading: "Answer", text: "" }];
  for (const line of rest) {
    const h = /^## (.*)$/.exec(line);
    if (h) sections.push({ heading: h[1]!, text: "" });
    // A table's ruler line is for a screen that draws tables; here it is text.
    else if (!/^\|(?:-+\|)+$/.test(line)) sections.at(-1)!.text += `${line.replace(/\*\*/g, "")}\n`;
  }
  // The short answer stands first; if it has a heading of its own, that one is it.
  const short = (sections.find((s) => s.text.trim())?.text ?? "").trim(), first = short.split("\n")[0]!.replace(/^- /, "");
  // The page shows the first line large: it is not said twice, unless it had to be cut there.
  const lead = sections.find((s) => s.text.trim());
  if (lead && first.length <= 300) {
    lead.text = short.split("\n").slice(1).filter((l) => l !== "Do first:").join("\n");
    if (lead.heading === "Answer") lead.heading = out.problems.length ? "What was wrong" : action1(short) ? "Do first" : "More";
  }
  if (lead?.heading === "Do first" && lead.text.trim().split("\n").length === 1) lead.text = "";
  // A result with nothing under its answer would be sent back as empty.
  if (!sections.some((s) => s.text.trim())) sections[0] = { heading: "Answer", text: short };
  // Nothing a refused answer advised is offered as the next step.
  const action = out.problems.length ? "Do not act on this yet. Have a person check it against your files." : action1(short);
  return {
    kind: "report", scope: o.scope, title: title!.slice(0, 200), answer: first.length <= 300 ? first : `${first.slice(0, 280).replace(/ [^ ]*$/, "")}… (all of it is below)`,
    saving: IN_THE_ANSWER,
    nextStep: (action ?? (out.status === "question" ? "Answer the question below, then ask again." : "Read the answer. Ask again if you want more.")).slice(0, 500),
    sources: o.files.length ? o.files.map((f) => ({ label: f, detail: "The agent could open this file for your request. The answer says what it took from which file." })) : [{ label: "Your request. No files were there to read." }],
    sections: sections.map((s) => ({ heading: s.heading, text: s.text.trim() })).filter((s) => s.text),
    agent: o.title === ADVISOR.title ? "Ambrose, the adviser" : `${o.title} agent`, level: LEVEL_FOR[out.size],
    // What it asked back, so that a reply can be kept with it (ADR-0077). A refused answer's question is not.
    ...(out.status === "question" && !out.problems.length && out.answer.question ? { asksBack: quiet(out.answer.question) } : {}),
  };
}

export const roleAdapter: Adapter = async (c) => {
  const department = c.job.department ?? "", scope = c.job.scope ?? department, all = scope === "*";
  const card = c.job.advisor ? ADVISOR : roleCard(department);
  const files = (await c.files()).map((f) => ({ name: f.name, data: f.data, ...(f.link ? { link: f.link } : {}) }));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const standIn = standInAdvisor();
  const d: AdvisorDeps = {
    project: c.company, company: "this company", provider: () => c.provider(() => standIn), prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: c.honeytokens, audit: c.audit, spend: c.spend, fit: true,
    stopped: async () => !!(await c.spend.stopped?.(c.company)),
  };
  // Without files there is nothing a briefing could stand on.
  const kept = files.length ? ((await c.briefing.get()) as Briefing | null) : null;
  let briefing = kept;
  if (files.length && !c.job.standIn && (!kept || isStale(kept, files, today))) {
    const made = await makeBriefing(d, { today, files, agreed: kept?.rules ?? [] });
    if (made.status === "made") await c.briefing.set((briefing = made.briefing));
    // An old briefing is still used, and its age is said on the answer; without one, that is said.
  }
  if (await c.spend.stopped?.(c.company)) return { status: "stopped" };
  const company = await c.memory?.get();
  const toldBefore = company ? pickAnswers(`${c.job.question ?? ""} ${c.job.about?.asked ?? ""}`, company.answers) : [];
  if (toldBefore.length) await c.memory!.used(toldBefore.map((a) => a.id));
  // Added after the briefing, which is of the company's own files and is kept between jobs.
  const goal = c.job.standIn ? null : await c.goalWords?.();
  const given = goal ? [{ name: GOAL_FILE, data: Buffer.from(goal) }, ...files] : files;
  const request = `${c.job.question ?? ""}${goal ? READ_THE_GOAL : ""}`;
  // Asked just before the work: an admin may have allowed or forbidden changes while the job waited.
  const out = await advise({ ...d, tools: TOOLS, mayChange: await c.changes.allowed(), mayAsk: (await c.asking?.departments()) ?? [] }, { request, today, files: given, role: card.role, earlier: c.job.about ? { asked: (c.job.about.asked ?? "").slice(0, 2000), title: c.job.about.title.slice(0, 200), answer: c.job.about.text.slice(0, 20_000) } : null, briefing, ...(company ? { memory: { ourWay: company.note, toldBefore, notes: company.others } } : {}), who: all ? "owner" : Object.hasOwn(ROLE_CARDS, department) ? [department as never] : [] });
  if (await c.spend.stopped?.(c.company)) return { status: "stopped" };
  if (out.status === "failed") return { status: "failed", reason: reasonOf(out.reason) };
  const work = toWork(out, { title: card.title, scope, files: files.map((f) => safeFileName(f.name)) });
  return { status: "answer", work: out.changes ? { ...work, nextStep: `Look at the ${out.changes.length === 1 ? "change" : `${out.changes.length} changes`} below. A company admin says yes or no.` } : work, ...(out.changes ? { changes: out.changes } : {}), ...(out.requests ? { requests: out.requests } : {}) };
};

/** An admin's goal, proposed as a part for each department (ADR-0073). It reads the goal and no file. */
export const goalAdapter: Adapter = async (c) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const input = splitInput(await c.goal(), today);
  const standIn: FakeBehavior = () => ({ submit: standInSplit(input) });
  const out = await splitGoal({
    project: c.company, company: "this company", provider: () => c.provider(() => standIn), prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: c.honeytokens, audit: c.audit, spend: c.spend,
    stopped: async () => !!(await c.spend.stopped?.(c.company)),
  }, input);
  if (await c.spend.stopped?.(c.company)) return { status: "stopped" };
  return out.status === "failed" ? { status: "failed", reason: reasonOf(out.reason) } : out;
};

/** A first draft of a department's own note, from that department's files (ADR-0077). An admin says yes or no. */
export const howtoAdapter: Adapter = async (c) => {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const { department, name } = await c.howto();
  const files = (await c.files()).map((f) => ({ name: f.name, data: f.data }));
  if (!files.length) return { status: "failed", reason: "no_data" };
  const standIn: FakeBehavior = () => ({ submit: standInDraft() });
  const out = await draftNote({
    project: c.company, company: "this company", provider: () => c.provider(() => standIn), prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: c.honeytokens, audit: c.audit, spend: c.spend,
    stopped: async () => !!(await c.spend.stopped?.(c.company)),
  }, { department: name, does: Object.hasOwn(DEPARTMENTS, department) ? DEPARTMENTS[department]!.does : "", today }, files);
  if (await c.spend.stopped?.(c.company)) return { status: "stopped" };
  return out.status === "failed" ? { status: "failed", reason: reasonOf(out.reason) } : { status: "draft", body: out.body };
};
