import { z } from "zod";
import type { ToolAdapter } from "../../../../src/tools/types.ts";

/**
 * Asking another department for a file (ADR-0074). Nothing here reads or sends anything: a wish is
 * noted in this run's memory, and the program records it in the asker's name when the answer is
 * handed over. What the tool says never depends on what the other department has: it is not looked at.
 */
export type Askable = { slug: string; name: string };
/** `department` null: the asker does not know which. */
export type WantedFile = { department: string | null; what: string };
const MOST = 3;

export function requestBook(departments: readonly Askable[]) {
  const wished: WantedFile[] = [];
  const nameOf = (slug: string | null) => departments.find((d) => d.slug === slug)?.name ?? null;
  return {
    /** Only where the database named departments: without that the tool is not given. */
    offered: departments.length > 0,
    list: (): WantedFile[] => [...wished],
    /** For a later round, which starts fresh. */
    noted: (): string[] => wished.map((w) => `still noted from before (not a mistake): a request for a file to ${nameOf(w.department) ?? "whoever has it"}; do not ask again`),
    tool(project: string): ToolAdapter {
      type Input = { department: string | null; what: string };
      const adapter: ToolAdapter<Input> = {
        name: "request_file", intent: "communicate", sideEffects: "none", outputTrust: "trusted", idempotency: "not_applicable", interruptible: true, timeoutMs: 20_000, requiredPermissions: ["diagnosis:read"],
        description: `Asks another department for a file, in the name of the person you work for. Only when the person asks for something that another department has, or when the files the work needs are not among those you can read. It does not show you anything: you cannot learn whether they have it. A person there decides, and the asker is told when it arrives. department: ${departments.map((d) => d.slug).join(", ")}, or null if you do not know which. what: the file, in a few plain words, at most 500 characters. At most ${MOST}.`,
        inputSchema: z.strictObject({ department: z.string().max(60).nullable(), what: z.string().trim().min(1).max(500) }),
        execute: async (i, ctx) => {
          if (ctx.identity.projectId !== project) throw new Error("this run belongs to another client");
          const said = i.department?.trim().toLowerCase() || null;
          const found = said === null ? null : departments.find((d) => d.slug === said || d.name.toLowerCase() === said);
          if (said !== null && !found) return { refused: `no such department here (departments: ${departments.map((d) => d.slug).join(", ")}; or null)` };
          const department = found?.slug ?? null;
          if (!wished.some((w) => w.department === department && w.what === i.what)) {
            if (wished.length >= MOST) return { refused: `at most ${MOST} requests for one piece of work` };
            wished.push({ department, what: i.what });
          }
          return { noted: found ? `${found.name} will be asked` : "it will be asked around", note: "The request is made when you hand over your answer, and the answer says so by itself. You have not seen any file of theirs: say nothing about whether they have it." };
        },
      };
      return adapter as ToolAdapter;
    },
  };
}
