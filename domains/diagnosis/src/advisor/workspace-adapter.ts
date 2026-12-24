import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import type { FakeBehavior } from "../../../../src/testing/fake-agents.ts";
import type { Adapter, Reason } from "../../../../src/workspace/runner.ts";
import { isStale, type Briefing } from "./briefing.ts";
import { ROLE_CARDS, roleCard } from "./roles.ts";
import { advise, makeBriefing, type AdvisorDeps, type AdvisorOutcome } from "./run.ts";
import { LEVEL_FOR } from "./size.ts";
import { safeFileName } from "../ingest/common.ts";

/**
 * An AI employee on the portal (ADR-0065): a person's request, the files that
 * person may see, a finished answer in Outcome. The database decides which files.
 */
const reasonOf = (detail: string): Reason => (/spend_cap/.test(detail) ? "spend_cap" : /budget_exhausted|token_limit/.test(detail) ? "budget" : /provider/.test(detail) ? "provider" : /no file/.test(detail) ? "bad_file" : "failed");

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
  const action = /^1\. (.*)$/m.exec(short)?.[1];
  return {
    kind: "report", scope: o.scope, title: title!.slice(0, 200), answer: first.length <= 300 ? first : `${first.slice(0, 280).replace(/ [^ ]*$/, "")}… (all of it is below)`,
    saving: "See the answer: amounts are named where the files show them.",
    nextStep: (action ?? (out.status === "question" ? "Answer the question below, then ask again." : "Read the answer. Ask again if you want more.")).slice(0, 500),
    sources: o.files.length ? o.files.map((f) => ({ label: f, detail: "The agent could open this file for your request. The answer says what it took from which file." })) : [{ label: "Your request. No files were there to read." }],
    sections: sections.map((s) => ({ heading: s.heading, text: s.text.trim() })).filter((s) => s.text),
    agent: `${o.title} agent`, level: LEVEL_FOR[out.size],
  };
}

export const roleAdapter: Adapter = async (c) => {
  const department = c.job.department ?? "", scope = c.job.scope ?? department, all = scope === "*";
  const card = roleCard(department);
  const files = (await c.files()).map((f) => ({ name: f.name, data: f.data }));
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
  const standIn = standInAdvisor();
  const d: AdvisorDeps = {
    project: c.company, company: "this company", provider: () => c.provider(() => standIn), prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: c.honeytokens, audit: c.audit, spend: c.spend, fit: true,
    stopped: async () => !!(await c.spend.stopped?.(c.company)),
  };
  const kept = (await c.briefing.get()) as Briefing | null;
  let briefing = kept;
  if (files.length && !c.job.standIn && (!kept || isStale(kept, files, today))) {
    const made = await makeBriefing(d, { today, files, agreed: kept?.rules ?? [] });
    if (made.status === "made") await c.briefing.set((briefing = made.briefing));
    // An old briefing is still used, and its age is said on the answer; without one, that is said.
  }
  if (await c.spend.stopped?.(c.company)) return { status: "stopped" };
  const out = await advise(d, { request: c.job.question ?? "", today, files, role: card.role, briefing, who: all ? "owner" : Object.hasOwn(ROLE_CARDS, department) ? [department as never] : [] });
  if (await c.spend.stopped?.(c.company)) return { status: "stopped" };
  if (out.status === "failed") return { status: "failed", reason: reasonOf(out.reason) };
  return { status: "answer", work: toWork(out, { title: card.title, scope, files: files.map((f) => safeFileName(f.name)) }) };
};
