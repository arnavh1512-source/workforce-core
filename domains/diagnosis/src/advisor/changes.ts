import { z } from "zod";
import type { Action, PreparedChange, Tool } from "../../../../src/connectors/types.ts";
import type { ToolAdapter } from "../../../../src/tools/types.ts";
import type { ComputeResult, Figure, Unit } from "../compute/result.ts";
import { clean, safeFileName } from "../ingest/common.ts";
import type { RunState } from "../team/run-state.ts";
import { display } from "../team/types.ts";
import type { Library, Row, Table } from "./tables.ts";

/**
 * Changes the advisor prepares (ADR-0070). Nothing here reaches a tool: a wish is
 * noted in this run's memory, and a company admin says yes or no later. The model
 * names the row and the new value; code finds the one row and reads the value now.
 */
export type MayChange = { link: string; tool: string; department: string };
const MOST = 20;
/** What masking leaves of a long number. */
const HIDDEN = /X{4}/;
const NUMERIC = new Set<Action["id"]>(["set_price", "set_stock"]);

type Wish = { change: PreparedChange; what: string; file: string; rowId: number; action: Action; unit: Unit | null; resultId: string | null };
type Input = { tool: string; action: string; target: Array<{ name: string; value: string }>; to: string; because: string };

const figure = (w: Wish, value: string): number => Math.round(Number(value) * (w.unit === "paise" ? 100 : 1) * 100) / 100;
const shown = (w: Wish, value: string): string => (w.unit ? display({ value: figure(w, value), unit: w.unit }) : value);

export function changeBook(lib: Library, tools: readonly Tool[], allowed: readonly MayChange[]) {
  const can = allowed.flatMap((a) => { const tool = tools.find((t) => t.id === a.tool); return tool?.actions?.length ? [{ link: a.link, tool }] : []; });
  const wishes = new Map<string, Wish>();

  /** The two figures of one wish, worked out again from the file: a wish taken back or replaced cannot be cited. */
  const compute = (_records: unknown, p: { wish: string; to: string }): ComputeResult => {
    const w = wishes.get(p.wish);
    if (!w || w.change.to !== p.to || !w.unit) throw new Error("that change is not prepared any more");
    const of = `${w.action.value} of ${Object.values(w.change.target).filter(Boolean).join(", ")}`;
    const one = (key: string, label: string, v: string): Figure => ({ key, label: label.slice(0, 400), value: figure(w, v), unit: w.unit!, recordIds: [w.rowId] });
    return {
      tool: "prepared_change", params: { wish: p.wish, to: p.to },
      figures: [
        one("from", `the value NOW: ${of}, in ${w.file}`, w.change.from),
        one("to", `the NEW value the agent proposes: ${of} (chosen by the agent, not in the files; nothing is changed yet)`, w.change.to),
      ],
      confidence: { level: "high", reason: "one row of the file, and the value proposed" }, assumptions: [], skipped: [], notes: [],
    };
  };

  function prepare(s: RunState, i: Input): object {
    const found = can.filter((c) => [c.tool.id, c.tool.name].some((n) => n.toLowerCase() === i.tool.trim().toLowerCase()));
    if (!found.length) return { refused: `changes are not allowed for that tool here (allowed: ${can.map((c) => c.tool.id).join(", ")})` };
    if (found.length > 1) return { refused: "that tool is connected more than once, so which one is meant cannot be told: nothing can be prepared" };
    const { link, tool } = found[0]!;
    const action = tool.actions!.find((a) => a.id === i.action);
    if (!action) return { refused: `${tool.id} has no such action (actions: ${tool.actions!.map((a) => a.id).join(", ")})` };
    const to = i.to.trim();
    if (to.length > 60 || !action.shape.test(to)) return { refused: `\`to\` must be ${action.as}` };

    // Only the file that this tool gave: anybody can upload one of the same name.
    const tables = lib.tables.filter((t) => t.link === link && t.file.toLowerCase() === safeFileName(action.file).toLowerCase());
    if (tables.length !== 1) return { refused: tables.length ? `there is more than one file named ${action.file}, so which is the tool's cannot be told` : `the file ${action.file} from ${tool.name} is not among the files, so nothing can be prepared from here` };
    const table = tables[0]!;
    const column = (name: string) => table.columns.find((c) => c.name.toLowerCase() === name.toLowerCase())?.name;
    const keys = action.target.map((t) => ({ name: t.name, column: column(t.column) }));
    const now = column(action.value);
    if (!now || keys.some((k) => !k.column)) return { refused: `${action.file} does not have the columns this needs` };

    const given = new Map<string, string>();
    for (const g of i.target) {
      const key = keys.find((k) => [k.name, k.column!].some((n) => n.toLowerCase() === g.name.trim().toLowerCase()));
      if (!key || given.has(key.name)) return { refused: `\`target\` takes each of these names once: ${keys.map((k) => k.name).join(", ")}` };
      given.set(key.name, g.value);
    }
    const hidden = { refused: "the name holds a long number that is hidden from you, so this row cannot be changed from here: a person must do it in the tool" };
    if ([...given.values()].some((v) => HIDDEN.test(v) || HIDDEN.test(clean(v)))) return hidden;
    const cell = (r: Row, c: string) => r.cells[c] ?? "";
    const fits = (t: Table) => t.rows.filter((r) => keys.every((k) => { const want = given.get(k.name); return want === undefined || cell(r, k.column!) === want; }));
    let rows = fits(table);
    const named = (r: Row) => Object.fromEntries(keys.map((k) => [k.name, cell(r, k.column!)]));
    // A product is shown or hidden with all its variants: its rows, alike in name and status, are one thing.
    if (action.id === "set_status" && new Set(rows.map((r) => JSON.stringify([named(r), cell(r, now)]))).size === 1) rows = rows.slice(0, 1);
    if (!rows.length) return { refused: `no row of ${action.file} has exactly those names. Write them as the file does (read_rows shows them), capitals and spaces included` };
    if (rows.length > 1) return { refused: `${rows.length} rows fit: name one exactly, with ${keys.map((k) => k.name).join(" and ")}. If they cannot be told apart, a person must do it in the tool`, rows: rows.slice(0, 5).map((r) => ({ ...named(r), now: cell(r, now) })) };
    const row = rows[0]!;
    // As the file writes it: the tool's own code knows how the file writes a name.
    const target = named(row);
    // A long code such as a barcode is hidden from us. It is left out where the other names fit this one row alone; the tool looks for exactly one, too.
    const open = keys.filter((k) => !HIDDEN.test(target[k.name]!));
    if (open.length < keys.length) {
      if (open[0] !== keys[0] || table.rows.filter((r) => open.every((k) => cell(r, k.column!) === target[k.name])).length !== 1) return hidden;
      for (const k of keys) if (!open.includes(k)) delete target[k.name];
    }
    if (Buffer.byteLength(JSON.stringify(target)) > 1800) return { refused: "the name of that row is too long to be changed from here" };

    let from = cell(row, now);
    // Meta writes ACTIVE; a change says active.
    if (!action.shape.test(from) && action.shape.test(from.toLowerCase())) from = from.toLowerCase();
    const numeric = NUMERIC.has(action.id);
    if (!from || from.length > 60 || HIDDEN.test(from) || (numeric && !/^-?\d+(\.\d+)?$/.test(from))) return { refused: `the file has no ${action.value} that can be read for that row, so it cannot be changed from here` };

    const currency = column("Currency");
    const unit: Unit | null = action.id === "set_stock" ? "count" : action.id !== "set_price" ? null : !currency || cell(row, currency) === "INR" || !cell(row, currency) ? "paise" : "count";
    const key = `${link} ${action.id} ${row.id}`;
    const what = `${action.does}: ${Object.values(target).filter(Boolean).join(", ")}`;
    if (numeric ? Number(to) === Number(from) : to.toLowerCase() === from.toLowerCase()) {
      return wishes.delete(key) ? { withdrawn: what, note: "Nothing is prepared for that row any more." } : { refused: `that is already the value now (${from}): there is nothing to change` };
    }
    if (!wishes.has(key) && wishes.size >= MOST) return { refused: `at most ${MOST} changes can be prepared at once: leave out the least important, or take one back` };
    const wish: Wish = { change: { link, action: action.id, target, from, to, why: clean(i.because).slice(0, 300) }, what, file: action.file, rowId: row.id, action, unit, resultId: null };
    wishes.set(key, wish);
    if (unit) wish.resultId = s.compute("prepared_change", { wish: key, to });
    return {
      prepared: { what, from: shown(wish, from), to: shown(wish, to) },
      ...(wish.resultId ? { resultId: wish.resultId, keys: ["from", "to"] } : {}),
      note: "A company admin must say yes. Nothing has been changed.",
    };
  }

  const Name = z.string().min(1).max(100);
  const list = () => [...wishes.values()];
  return {
    /** Whether anything may be changed in this job: without that the tool is not given. */
    offered: can.length > 0,
    compute,
    list: (): PreparedChange[] => list().map((w) => w.change),
    /** For a later round, which starts fresh: what is noted already. */
    noted: (): string[] => list().map((w) => `still prepared from before (not a mistake): ${w.what}: from ${shown(w, w.change.from)} to ${shown(w, w.change.to)}${w.resultId ? ` (resultId ${w.resultId}, keys from and to)` : ""}. To take it back: prepare_change with to = ${w.change.from}`.slice(0, 500)),
    /** For the second reader, never for the person: the page shows the changes itself. */
    audit: (): string => (wishes.size ? `\n\nPREPARED CHANGES (shown to a company admin beside this answer, who says yes or no; nothing has been changed). A change that does not fit the request or contradicts the answer is a mistake:\n${list().map((w) => `- ${w.what}: ${shown(w, w.change.from)} to ${shown(w, w.change.to)}. Reason: ${w.change.why}`).join("\n")}` : ""),
    tool(s: RunState): ToolAdapter {
      const what = can.map(({ tool }) => `tool "${tool.id}": ${tool.actions!.map((a) => `action ${a.id} (${a.does}; rows of ${a.file}, named by ${a.target.map((t) => `${t.name} = column ${t.column}`).join(", ")}; to: ${a.as})`).join("; ")}`).join(". ");
      const adapter: ToolAdapter<Input> = {
        name: "prepare_change", intent: "compute", sideEffects: "none", outputTrust: "untrusted", idempotency: "not_applicable", interruptible: true, timeoutMs: 20_000, requiredPermissions: ["diagnosis:read"],
        description: `Notes one change in a connected tool for a company admin to say yes or no to. It changes nothing. Name the row exactly as the file does, and the new value. The same row again replaces it; \`to\` equal to the value now takes it back. Cite the old and new figure by the resultId and the keys from and to. Possible here: ${what}.`,
        inputSchema: z.strictObject({ tool: Name, action: Name, target: z.array(z.strictObject({ name: Name, value: z.string().max(2000) })).max(6), to: z.string().min(1).max(100), because: z.string().min(3).max(300) }),
        execute: async (i, ctx) => {
          if (ctx.identity.projectId !== s.project) throw new Error("this run belongs to another client");
          return prepare(s, i);
        },
      };
      return adapter as ToolAdapter;
    },
  };
}
