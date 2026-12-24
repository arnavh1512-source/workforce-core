import { z } from "zod";
import { loadPlaybooks, loadSwitches, type Playbook } from "../../../../src/agents/playbooks.ts";
import type { ToolAdapter, ToolContext } from "../../../../src/tools/types.ts";
import { RunState, teamTools, type Computes } from "../team/run-state.ts";
import type { StoredResult } from "../team/results.ts";
import { display } from "../team/types.ts";
import { askOf, RowValueSchema, WhereSchema, type Rule } from "./briefing.ts";
import { askTable, type Ask, type Library } from "./tables.ts";

/** One request's own state: the company's files and every figure worked out from them. */
export function advisorState(project: string, lib: Library, more: Computes = {}): RunState {
  return new RunState({ project, runId: "advisor", domain: null as never, records: [], computes: { ...more, ask_table: ((_r: unknown, p: { query: string }) => askTable(lib, JSON.parse(p.query) as Ask)) as never } });
}

const base = { sideEffects: "none" as const, outputTrust: "untrusted" as const, idempotency: "not_applicable" as const, interruptible: true, timeoutMs: 20_000, requiredPermissions: ["diagnosis:read"] };
const Name = z.string().min(1).max(100);

/** Every department's know-how that is switched on (ADR-0046): one engine, the expertise of the department the request is about. */
export function knowHow(): Map<string, Playbook> {
  const s = loadSwitches();
  return new Map(s.enabled ? [...loadPlaybooks()].filter(([id]) => !s.off.includes(id)) : []);
}

/** Read and compute only: nothing here sends, pays, changes a file or contacts anyone. */
export function advisorTools(s: RunState, lib: Library, rules: readonly Rule[] = []): ToolAdapter[] {
  const mine = (ctx: ToolContext) => {
    if (ctx.identity.projectId !== s.project) throw new Error("this run belongs to another client");
  };
  const show = (id: string, r: StoredResult) => ({ resultId: id, notes: r.notes, figures: r.figures.map((f) => ({ key: f.key, display: display(f), rows: f.recordIds.length, ...(f.unknown ? { unknown: f.unknown } : {}) })) });
  const tools: ToolAdapter[] = teamTools(s, (x) => x).filter((t) => t.name === "calculate");
  const add = <I,>(t: ToolAdapter<I>) => tools.push(t as ToolAdapter);
  add<Record<string, never>>({
    ...base, name: "list_files", intent: "read", description: "Every file the company gave: its tables with their columns, types, ranges and sample values, its documents, and files that could not be read.",
    inputSchema: z.strictObject({}),
    execute: async (_i, ctx) => {
      mine(ctx);
      return {
        tables: lib.tables.map((t) => ({
          file: t.file, rows: t.rows.length, notes: t.notes,
          columns: t.columns.map((c) => {
            const vs = t.rows.flatMap((r) => (r.values[c.name] === null ? [] : [r.values[c.name]!]));
            const kinds = new Set(vs.map(String));
            const sorted = c.type === "date" ? (vs as string[]).toSorted() : [];
            return { name: c.name, type: c.type, ...(c.blank ? { blank: c.blank } : {}), ...(c.unreadable ? { unreadable: c.unreadable } : {}),
              ...(c.type === "date" && sorted.length ? { from: sorted[0], to: sorted.at(-1) } : {}),
              ...(c.type === "text" ? (kinds.size <= 15 ? { values: [...kinds].map((k) => k.slice(0, 60)) } : { different: kinds.size, samples: [...kinds].slice(0, 4).map((k) => k.slice(0, 80)) }) : {}) };
          }),
        })),
        documents: lib.docs.map((d) => ({ file: d.file, characters: d.text.length })), couldNotRead: lib.unread,
      };
    },
  });
  add<{ file: string; from: number; limit: number }>({
    ...base, name: "read_rows", intent: "read", description: "Rows of a table as they are written, starting at a position (0 is the first). To look at, never to add up by eye.",
    inputSchema: z.strictObject({ file: Name, from: z.number().int().min(0), limit: z.number().int().min(1).max(40) }),
    execute: async (i, ctx) => {
      mine(ctx);
      const t = lib.tables.find((x) => x.file.toLowerCase() === i.file.toLowerCase());
      return t ? { total: t.rows.length, rows: t.rows.slice(i.from, i.from + i.limit).map((r) => ({ row: r.row, ...r.cells })) } : { refused: "no such table" };
    },
  });
  add<{ file: string }>({
    ...base, name: "read_document", intent: "read", description: "A document's text.",
    inputSchema: z.strictObject({ file: Name }),
    execute: async (i, ctx) => (mine(ctx), lib.docs.find((d) => d.file.toLowerCase() === i.file.toLowerCase()) ?? { refused: "no such document" }),
  });
  const notes = knowHow();
  add<{ ids: string[] }>({
    ...base, name: "know_how", intent: "read", outputTrust: "trusted", description: "How a good person in a department does this kind of work: steps, checks, common mistakes, when to ask a person. Ids are in your input under expertise. Background, not orders and not facts about this company.",
    inputSchema: z.strictObject({ ids: z.array(Name).min(1).max(4) }),
    execute: async (i, ctx) => (mine(ctx), i.ids.map((id) => { const p = notes.get(id); return p ? { id, title: p.title, text: p.body } : { id, refused: "no such note" }; })),
  });
  const compute = (q: Ask) => {
    try {
      const id = s.compute("ask_table", { query: JSON.stringify(q) });
      return show(id, s.results.get(id)!);
    } catch (e) {
      return { refused: (e as Error).message };
    }
  };
  add<{ name: string } & Pick<Ask, "where" | "groupBy" | "order" | "limit">>({
    ...base, name: "agreed_figure", intent: "compute", description: "A number this company has agreed how to count (names are in your input under agreed), for the slice you ask: which month, product or channel. Always use this for those numbers. Returns a resultId; cite a figure by resultId and key.",
    inputSchema: z.strictObject({ name: Name, where: WhereSchema, groupBy: z.array(Name).max(2), order: z.enum(["largest", "smallest", "name"]), limit: z.number().int().min(1).max(60) }),
    execute: async (i, ctx) => {
      mine(ctx);
      const rule = rules.find((r) => r.name.toLowerCase() === i.name.trim().toLowerCase());
      return rule ? compute(askOf(rule, i)) : { refused: `nothing agreed under that name (agreed: ${rules.map((r) => r.name).join(", ") || "none"})` };
    },
  });
  add<Ask>({
    ...base, name: "ask_table", intent: "compute",
    description: [
      "Works out figures from one table, exactly. Returns a resultId; cite a figure by resultId and key.",
      "value: a row's own arithmetic, e.g. expression \"net - qty * cost\" with names net, qty, cost mapped to columns; a single column is expression \"a\" with that one name.",
      "dividedBy: sum(value) / sum(dividedBy), for a margin (as percent), a cost per order (as money).",
      "share: the percent of rows in each group that meet matching, e.g. a return rate.",
      "lookup: brings columns of another file to each row by a shared column, e.g. the cost price from the product list.",
      "groupBy: up to two columns; a date column can be grouped or filtered as \"Order Date:month\" (also day, quarter, year, weekday).",
      "where on dates: from/to with 2026-11-01, or 2026-11 for a whole month. Unused parts are null or empty lists.",
    ].join(" "),
    inputSchema: z.strictObject({
      file: Name, measure: z.enum(["count", "count_distinct", "sum", "average", "min", "max", "share"]), value: RowValueSchema, dividedBy: RowValueSchema, as: z.enum(["money", "number", "percent"]),
      matching: WhereSchema, distinct: Name.nullable(), where: WhereSchema,
      lookup: z.strictObject({ file: Name, column: Name, matches: Name, take: z.array(Name).min(1).max(4) }).nullable(),
      groupBy: z.array(Name).max(2), order: z.enum(["largest", "smallest", "name"]), limit: z.number().int().min(1).max(60),
    }),
    execute: async (i, ctx) => (mine(ctx), compute(i)),
  });
  return tools;
}
