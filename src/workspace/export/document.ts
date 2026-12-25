import { maskAll } from "../extract.ts";

/**
 * A result as it leaves the site (ADR-0055): the person's version where they
 * changed it, long numbers masked in every part, and one line saying that it is
 * advice, who made it, when, and who checked it. PDF, Word, Excel and the text
 * to copy are all made from this and nothing else.
 */
/** What a result says it can save when that stands in the answer itself: then no page repeats it. */
export const IN_THE_ANSWER = "It is in the answer, where the files show it.";
export type ResultData = {
  kind: "report" | "list" | "text";
  title: string;
  answer: string;
  saving: string;
  nextStep: string;
  departmentName: string;
  agent: string;
  level: string;
  madeAt: string;
  status: "new" | "accepted" | "not_right";
  decidedBy: string | null;
  decidedAt: string | null;
  sources: Array<{ label: string }>;
  sections: Array<{ heading: string; text: string }>;
  table: { columns: unknown[]; rows: unknown[][] } | null;
  edited: { answer?: string; nextStep?: string; text?: string } | null;
  /** Made without real AI (ADR-0057): the document says so first, in its title and its advice line. */
  standIn?: boolean;
};
export type Document = {
  title: string;
  advice: string;
  sections: Array<{ heading: string; text: string }>;
  table: { columns: string[]; rows: string[][] } | null;
};

/** A number that is not allowed to leave in full is never shown: if masking will not settle, the text is withheld. */
export const masked = (v: unknown): string => maskAll(typeof v === "string" ? v : v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v)) ?? "[withheld: a number could not be masked]";

const day = (at: string) => new Date(at).toISOString().slice(0, 10);
export function adviceLine(r: ResultData): string {
  const checked = r.status === "accepted" && r.decidedBy && r.decidedAt ? `checked by ${r.decidedBy} on ${day(r.decidedAt)}`
    : r.status === "not_right" ? `marked NOT RIGHT by ${r.decidedBy ?? "a person"}` : "not yet checked by a person";
  return masked(`Advice, ${checked}. Made by ${r.agent} (${r.level}-level job) on ${day(r.madeAt)}, ${r.departmentName}.`);
}

export function toDocument(r: ResultData): Document {
  const own = r.edited?.text;
  const sections = [
    { heading: "Answer", text: r.edited?.answer ?? r.answer },
    ...(r.saving === IN_THE_ANSWER ? [] : [{ heading: "What this can save", text: r.saving }]),
    { heading: "Next step", text: r.edited?.nextStep ?? r.nextStep },
    ...(own !== undefined ? [{ heading: "Text (changed by a person)", text: own }] : r.sections),
    { heading: "Evidence", text: r.sources.map((s) => `- ${s.label}`).join("\n") },
  ].map((s) => ({ heading: masked(s.heading), text: masked(s.text) }));
  return {
    title: masked(r.standIn ? `TEST RESULT MADE WITHOUT REAL AI: ${r.title}` : r.title),
    advice: adviceLine(r),
    sections,
    table: r.table ? { columns: r.table.columns.map(masked), rows: r.table.rows.map((row) => row.map(masked)) } : null,
  };
}

/**
 * A cell as it may be pasted into a spreadsheet. One that starts like a formula gets an apostrophe, as in
 * connectors/csv.ts; a tab or line break inside would start another cell, so it becomes a space.
 */
const pasted = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s).replace(/[\t\r\n]+/g, " ");

/** The whole result as plain text, to copy. A draft is given as the draft alone. */
export function toText(r: ResultData): string {
  const d = toDocument(r);
  const line = (cells: string[]) => cells.map(pasted).join("\t");
  const table = d.table ? [line(d.table.columns), ...d.table.rows.map(line)].join("\n") : "";
  // A line of words can start a formula too, when all of it is pasted into a sheet.
  const words = [d.title, d.advice, ...d.sections.map((s) => `${s.heading}\n${s.text}`)].map((t) => (t ? t.replace(/^(?=[=@])/gm, "'") : t));
  return [...words, table].filter(Boolean).join("\n\n");
}
/** Just the piece of writing itself, for a text result: not the sample that code adds under a sorted list (ADR-0078). */
export const draftText = (r: ResultData): string => masked(r.edited?.text ?? r.sections.filter((x) => !x.heading.startsWith("Sorted by AI, sample of ")).at(-1)?.text ?? r.answer);
