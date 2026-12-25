import { tokens } from "../../../../src/workspace/messenger.ts";
import { maskLines } from "./tables.ts";

/**
 * What a company taught its agents (ADR-0077): a department's own way of working, and answers
 * its people gave before. All of it is data, like the words of a file.
 */
export type ToldBefore = { id: string; question: string; reply: string; at: string; by: string };
export type OtherNote = { department: string; name: string; note: string };
export type CompanyMemory = { ourWay: string | null; toldBefore: readonly ToldBefore[]; notes: readonly OtherNote[] };

/** As files are read: invisible and direction-changing characters taken out, numbers and addresses of people hidden. */
export const quiet = (text: string): string => maskLines(text.replace(/[\u2028\u2029]/g, "\n").replace(/[\p{Cf}\p{Default_Ignorable_Code_Point}\0-\x08\x0b-\x1f\x7f-\x9f]/gu, ""));

export const MOST_ANSWERS = 10;
export const MOST_CHARS = 4000;

/** The kept answers that share words with what is asked: most words first, then the newest. No model chooses. */
export function pickAnswers(about: string, all: readonly ToldBefore[]): ToldBefore[] {
  const asked = tokens(about);
  let room = MOST_CHARS;
  return all
    .map((a) => {
      const known = new Set(tokens(`${a.question} ${a.reply}`));
      return { a, n: asked.filter((w) => known.has(w)).length };
    })
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n || Date.parse(y.a.at) - Date.parse(x.a.at))
    .filter(({ a }) => {
      const size = a.question.length + a.reply.length;
      if (size > room) return false;
      room -= size;
      return true;
    })
    .slice(0, MOST_ANSWERS)
    .map((x) => x.a);
}
