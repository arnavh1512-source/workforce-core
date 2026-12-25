import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildDefinition, type AgentDefinition } from "../../../../src/agents/loader.ts";
import { selectModel } from "../../../../src/agents/model-selector.ts";
import { runAgent } from "../../../../src/agents/runtime.ts";
import { spendMeter } from "../../../../src/quality/spend.ts";
import { ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { TaskServices, ToolAdapter, ToolContext } from "../../../../src/tools/types.ts";
import type { ComputeResult, Figure } from "../compute/result.ts";
import type { RunState } from "../team/run-state.ts";
import { display } from "../team/types.ts";
import { WhereSchema } from "./briefing.ts";
import type { AdvisorDeps } from "./run.ts";
import { askTable, type Library, type Row, type Table, type Where } from "./tables.ts";

/**
 * A long list of written texts, sorted into named buckets (ADR-0078): complaints by
 * reason, leads by fit, bank lines by kind. A small model only says which bucket
 * each row goes in; code holds it to the shape, counts, adds up and shows a sample.
 */
export const SORTED_BY_AI = "Sorted by AI, not counted from a column: check the sample";
const NONE = "None of these", UNSORTED = "Could not be sorted";
const MAX_ROWS = 2000, BATCH = 50, PARALLEL = 4, LISTS_A_JOB = 2, TEXT = 300, SAMPLE = 20;
/**
 * The most one list may cost. Haiku 5.5 (src/providers/pricing.ts): $0.125 a million tokens in
 * (written to the cache, the dearest way in) and $0.50 out. 2,000 rows are 40 batches. The price guard
 * counts a byte as a token; the worst is 300 characters of three bytes each: about 52,000 bytes in and
 * 4,000 tokens out, $0.0085 a batch, $0.34 in all. The rest, $0.16, is for batches tried once more.
 */
export const MAX_CALL_USD = 0.5;

export const SortInput = z.strictObject({
  buckets: z.array(z.strictObject({ number: z.number().int(), name: z.string().max(40), what: z.string().max(200) })).max(13),
  rows: z.array(z.strictObject({ row: z.number().int(), text: z.string().max(TEXT) })).max(BATCH),
});
export const Sorted = z.strictObject({ rows: z.array(z.strictObject({ row: z.number().int(), bucket: z.number().int() })).max(BATCH) });

type Item = { id: number; row: number; text: string; /** A place in `buckets`; one past the last: not sorted. */ bucket: number };
type Sorting = { file: string; columns: string[]; /** As asked, with "None of these" last. */ buckets: string[]; items: Item[]; textless: number };
/** What one request has sorted, kept over its rounds and models: nothing is paid for twice. */
export type SortMemory = { lists: number; spent: number; /** A planted token was met: the request must stop. */ tripped: boolean; done: Map<string, Sorting>; ids: Map<string, string> };
export const sortMemory = (): SortMemory => ({ lists: 0, spent: 0, tripped: false, done: new Map(), ids: new Map() });

const DIR = join(import.meta.dirname, "../../agents");
const sorterDefinition = (): Promise<AgentDefinition> => buildDefinition(JSON.parse(readFileSync(join(DIR, "row-sorter.json"), "utf8")), "row-sorter.json", DIR, { registry: new ToolRegistry() });

const columnsOf = (s: Sorting) => `${s.columns.length > 1 ? "columns" : "column"} ${s.columns.join(" and ")} of file ${s.file}`;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

type Query = { sort: string; amount: string | null };
/** The figures of one sorted list, from the rows: worked out the same way every time they are asked for. */
function figuresOf(lib: Library, memory: SortMemory, q: Query): ComputeResult {
  const s = memory.done.get(q.sort);
  if (!s) throw new Error("no such sorted list");
  const table = lib.tables.find((t) => t.file === s.file)!;
  const amount = q.amount === null ? null : table.columns.find((c) => c.name === q.amount)!;
  const value = new Map(amount ? table.rows.map((r) => [r.id, r.values[amount.name]]) : []);
  const unit = amount?.type === "money" ? "paise" as const : "count" as const;
  const figures: Figure[] = [];
  let without = 0;
  const groups = [...s.buckets, UNSORTED].map((name, i) => ({ name, items: s.items.filter((x) => x.bucket === i) })).filter((g) => g.name !== UNSORTED || g.items.length);
  for (const g of [{ name: "all", items: s.items }, ...groups]) {
    const of = g.name === "all" ? "rows sorted" : `rows sorted as "${g.name}"`;
    const add = (key: string, what: string, v: number | null, u: Figure["unit"], rows: number[], unknown?: string) =>
      figures.push({ key, label: `${what}: sorted by a small model from ${columnsOf(s)}, not counted from a column`, value: v, unit: u, recordIds: rows.sort((a, b) => a - b), ...(unknown ? { unknown } : {}) });
    const ids = () => g.items.map((x) => x.id);
    add(g.name, `number of ${of}`, g.items.length, "count", ids());
    if (g.name !== "all") add(`share: ${g.name}`, `share of ${of}, out of all sorted`, Math.round((g.items.length / s.items.length) * 10_000), "bp", ids());
    if (!amount) continue;
    const on = g.items.filter((x) => typeof value.get(x.id) === "number");
    if (g.name === "all") without = g.items.length - on.length;
    const total = on.reduce((n, x) => n + (value.get(x.id) as number), 0);
    const unknown = g.items.length && !on.length ? "no amount is recorded" : undefined;
    add(g.name === "all" ? "total: all" : `total: ${g.name}`, `sum of [${amount.name}] over the ${of}`, unknown ? null : unit === "paise" ? total : Math.round(total * 100) / 100, unit, on.map((x) => x.id), unknown);
  }
  const unsorted = s.items.filter((x) => x.bucket === s.buckets.length).length;
  return {
    tool: "sort_rows", params: { query: JSON.stringify(q) }, figures,
    confidence: { level: "medium", reason: "a small model sorted the rows" }, assumptions: [], skipped: [],
    notes: [SORTED_BY_AI, ...(s.textless ? [`${s.textless} row(s) have no text and are left out`] : []), ...(unsorted ? [`${unsorted} row(s) could not be sorted; they are not guessed`] : []), ...(without ? [`${without} row(s) have no amount and are left out of the totals, not counted as zero`] : [])],
  };
}

/** Up to 20 rows from all the buckets in turn, evenly spread through each: the same every time. */
function sampleOf(s: Sorting): Item[] {
  const groups = [...s.buckets, UNSORTED].map((_, i) => s.items.filter((x) => x.bucket === i)).filter((g) => g.length);
  const take = groups.map(() => 0);
  for (let n = 0, more = true; more && n < SAMPLE;) {
    more = false;
    for (const [i, g] of groups.entries()) if (n < SAMPLE && take[i]! < g.length) take[i]!++, n++, (more = true);
  }
  return groups.flatMap((g, i) => Array.from({ length: take[i]! }, (_, k) => g[Math.floor(((k + 0.5) * g.length) / take[i]!)]!));
}

type Input = { file: string; columns: string[]; buckets: Array<{ name: string; what: string }>; where: Where[]; amount: string | null };
const NAME = /^[\p{L}\p{M} ,&'()/-]{1,40}$/u;
const TAKEN = new Set([NONE, UNSORTED, "all"].map((x) => x.toLowerCase()));

/** Why the model calls ended without a sorted list, in words for the adviser. */
const ENDED = { stopped: "agents are stopped, so the rows were not sorted", limit: "the company's monthly AI limit was reached while sorting, so the list was not finished", tripped: "the task is stopped" } as const;

export function sortBook(d: AdvisorDeps, lib: Library, memory: SortMemory, /** What this request may still spend. */ left: () => number) {
  const used = new Set<string>(), results = new Map<string, string>();

  /** Every batch on the job's own meter, key and stop button. Fills in `bucket`, or says why it ended. */
  async function ask(def: AgentDefinition, batches: Item[][], texts: Map<Item, Item[]>, buckets: z.infer<typeof SortInput>["buckets"], worst: (b: Item[]) => number, signal: AbortSignal): Promise<keyof typeof ENDED | null> {
    const stopped = d.stopped ?? (async () => false);
    let ended: keyof typeof ENDED | null = null, next = 0, spent = 0;
    const one = async (batch: Item[]) => {
      const rows = batch.map((x, i) => ({ row: i + 1, text: x.text }));
      // Once more if the reply does not hold up; after that nothing is guessed.
      for (let attempt = 1; attempt <= 2 && !ended; attempt++) {
        if (signal.aborted || (await stopped())) return void (ended = "stopped");
        if (spent + worst(batch) > MAX_CALL_USD) return;
        const session = new ToolGateway(new ToolRegistry(), d.audit).openSession(
          { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: "advisor:sort", grantedPermissions: new Set(def.permissions), quarantined: true },
          def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
        );
        const run = await runAgent({
          definition: def, input: { buckets, rows }, provider: d.provider(def.id), session, stopped, signal,
          model: selectModel(def), prices: d.prices, honeytokens: d.honeytokens, meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
        });
        spent += run.state.costUsd;
        memory.spent += run.state.costUsd;
        if (run.status === "stopped" || run.status === "cancelled" || run.status === "lost") return void (ended = "stopped");
        if (run.status === "spend_cap") return void (ended = "limit");
        if (run.status === "failed" && run.reason === "honeytoken") return void ((memory.tripped = true), (ended = "tripped"));
        if (run.status !== "submitted") continue;
        const out = Sorted.parse(run.output).rows;
        const by = new Map(out.map((r) => [r.row, r.bucket]));
        // Every row exactly once, and only known buckets.
        if (out.length !== rows.length || by.size !== rows.length || !rows.every((r) => { const b = by.get(r.row); return b !== undefined && b >= 1 && b <= buckets.length; })) continue;
        for (const [i, x] of batch.entries()) for (const same of texts.get(x)!) same.bucket = by.get(i + 1)! - 1;
        return;
      }
    };
    const done = await Promise.allSettled(Array.from({ length: PARALLEL }, async () => {
      try {
        while (!ended && next < batches.length) await one(batches[next++]!);
      } catch (err) {
        next = batches.length;
        throw err;
      }
    }));
    const broke = done.find((x) => x.status === "rejected");
    if (broke) throw (broke as PromiseRejectedResult).reason;
    return ended;
  }

  async function sort(s: RunState, i: Input, signal: AbortSignal): Promise<object> {
    const names = i.buckets.map((b) => oneLine(b.name));
    const bad = names.find((n, k) => !NAME.test(n) || TAKEN.has(n.toLowerCase()) || names.findIndex((x) => x.toLowerCase() === n.toLowerCase()) !== k);
    if (bad !== undefined) return { refused: `"${bad}" cannot be a bucket's name: each a different name of letters only, no numbers, and "${NONE}" is added by itself` };
    const table: Table | undefined = lib.tables.find((t) => t.file.toLowerCase() === i.file.toLowerCase());
    if (!table) return { refused: `no table "${i.file}" (tables: ${lib.tables.map((t) => t.file).join(", ")})` };
    const column = (n: string) => table.columns.find((c) => c.name.toLowerCase() === n.toLowerCase());
    const columns = i.columns.map(column);
    if (columns.some((c) => c?.type !== "text")) return { refused: `name one or two columns of written text in ${table.file} (they are: ${table.columns.filter((c) => c.type === "text").map((c) => c.name).join(", ")})` };
    const amount = i.amount === null ? null : column(i.amount);
    if (i.amount !== null && amount?.type !== "money" && amount?.type !== "number") return { refused: `"${i.amount}" is not a column of amounts in ${table.file}` };
    let matching: ReadonlySet<number>;
    try {
      // The same filter, read the same way, as ask_table's.
      const f = askTable(lib, { file: table.file, measure: "count", value: null, dividedBy: null, as: "number", matching: [], distinct: null, where: i.where, lookup: null, groupBy: [], order: "largest", limit: 1 }).figures[0]!;
      matching = new Set(f.recordIds);
    } catch (e) {
      return { refused: (e as Error).message };
    }
    if (!matching.size) return { refused: "no row matches" };
    if (matching.size > MAX_ROWS) return { refused: `${matching.size} rows match; at most ${MAX_ROWS} are sorted at once: narrow them with where` };
    const textOf = (r: Row) => oneLine(columns.map((c) => r.cells[c!.name] ?? "").filter(Boolean).join(" | ")).slice(0, TEXT);
    const all = table.rows.filter((r) => matching.has(r.id)).map((r): Item => ({ id: r.id, row: r.row, text: textOf(r), bucket: names.length + 1 }));
    const items = all.filter((x) => x.text);
    if (!items.length) return { refused: "those rows have no text" };

    const same = JSON.stringify([table.file, columns.map((c) => c!.name), i.buckets, i.where]);
    let id = memory.ids.get(same);
    if (!id) {
      if (memory.lists >= LISTS_A_JOB) return { refused: `only ${LISTS_A_JOB} lists are sorted in one request` };
      // Identical texts are sorted once.
      const alike = new Map<string, Item[]>();
      for (const x of items) {
        const k = x.text.toLowerCase(), g = alike.get(k);
        if (g) g.push(x);
        else alike.set(k, [x]);
      }
      const texts = new Map([...alike.values()].map((g) => [g[0]!, g]));
      const firsts = [...texts.keys()];
      const batches = Array.from({ length: Math.ceil(firsts.length / BATCH) }, (_, n) => firsts.slice(n * BATCH, (n + 1) * BATCH));
      const def = await sorterDefinition(), model = selectModel(def).model;
      const buckets = [...i.buckets.map((b, n) => ({ number: n + 1, name: names[n]!, what: oneLine(b.what) })), { number: names.length + 1, name: NONE, what: "it fits no other bucket" }];
      // The price guard's own count (bytes), with room for the schema and the runtime's words.
      const worst = (b: Item[]) => d.prices.worstCase(model, Buffer.byteLength(JSON.stringify({ buckets, rows: b.map((x, n) => ({ row: n + 1, text: x.text })) })) + Buffer.byteLength(def.instructions) + 3000, def.model.maxOutputTokensPerCall);
      const estimate = batches.reduce((n, b) => n + worst(b), 0);
      if (estimate > Math.min(MAX_CALL_USD, left())) return { refused: "sorting this list could pass the money limit of this request, so it was not started: narrow the rows with where" };
      // Asked for the whole list before the first batch, and given back: a list is not begun that the month has no room for.
      const room = await spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }).reserve({ model, worstUsd: estimate, ttlSeconds: 60 });
      if (!room.ok) return { refused: room.stopped ? ENDED.stopped : "sorting this list could pass the company's monthly AI limit, so it was not started; a person can raise the limit" };
      await room.release();
      memory.lists++;
      const ended = await ask(def, batches, texts, buckets, worst, signal);
      if (ended) return { refused: ENDED[ended] };
      if (items.every((x) => x.bucket === names.length + 1)) return { refused: "the rows could not be sorted; nothing was guessed" };
      id = `sort-${memory.done.size + 1}`;
      memory.done.set(id, { file: table.file, columns: columns.map((c) => c!.name), buckets: [...names, NONE], items, textless: all.length - items.length });
      memory.ids.set(same, id);
    }
    const resultId = s.compute("sort_rows", { query: JSON.stringify({ sort: id, amount: amount?.name ?? null } satisfies Query) });
    used.add(id);
    results.set(resultId, id);
    const r = s.results.get(resultId)!;
    return { resultId, notes: r.notes, figures: r.figures.map((f) => ({ key: f.key, display: display(f), rows: f.recordIds.length, ...(f.unknown ? { unknown: f.unknown } : {}) })), sample: sampleOf(memory.done.get(id)!).map((x) => ({ row: x.row, text: x.text.slice(0, 100), sortedAs: memory.done.get(id)!.buckets[x.bucket] ?? UNSORTED })) };
  }

  return {
    /** Only where there is written text to sort. */
    offered: lib.tables.some((t) => t.columns.some((c) => c.type === "text")),
    compute: (_records: unknown, p: { query: string }): ComputeResult => figuresOf(lib, memory, JSON.parse(p.query) as Query),
    /** For a later round, which starts fresh. */
    noted: (): string[] => [...results].map(([resultId, id]) => `sorted before (not a mistake): ${columnsOf(memory.done.get(id)!)}: resultId ${resultId}, keys all, ${memory.done.get(id)!.buckets.join(", ")}, and share: <name>`.slice(0, 500)),
    /** Put on the answer by code: the warning and rows a person can check. */
    section: (): string => [...used].map((id) => {
      const s = memory.done.get(id)!;
      const rows = sampleOf(s).map((x) => `| ${x.row} | ${(x.text.length > 100 ? `${x.text.slice(0, 99)}…` : x.text).replaceAll("|", "/")} | ${s.buckets[x.bucket] ?? UNSORTED} |`);
      return `\n\n## Sorted by AI, sample of ${columnsOf(s)}\n- ${SORTED_BY_AI}\n\n| Row | Text | Sorted as |\n|---|---|---|\n${rows.join("\n")}`;
    }).join(""),
    tool(s: RunState): ToolAdapter {
      const Name = z.string().min(1).max(100);
      const adapter: ToolAdapter<Input> = {
        name: "sort_rows", intent: "compute", sideEffects: "none", outputTrust: "untrusted", idempotency: "not_applicable", interruptible: true, timeoutMs: 600_000, requiredPermissions: ["diagnosis:read"],
        description: `A small model reads one or two text columns and puts each row into one of your buckets, "${NONE}" added by itself; code counts and gives shares, and with amount adds a money column up per bucket. Returns a resultId; cite a figure by resultId and key (the bucket's name, "share: name", "total: name"). At most ${MAX_ROWS} rows at once and ${LISTS_A_JOB} lists a request. where as in ask_table; amount: a column, or null. Bucket names: letters only.`,
        inputSchema: z.strictObject({ file: Name, columns: z.array(Name).min(1).max(2), buckets: z.array(z.strictObject({ name: z.string().min(1).max(40), what: z.string().min(1).max(200) })).min(2).max(12), where: WhereSchema, amount: Name.nullable() }),
        execute: async (i, ctx: ToolContext) => {
          if (ctx.identity.projectId !== s.project) throw new Error("this run belongs to another client");
          return sort(s, i, ctx.signal);
        },
      };
      return adapter as ToolAdapter;
    },
  };
}
