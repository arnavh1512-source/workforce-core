import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SORTED_BY_AI } from "../../domains/diagnosis/src/advisor/sort.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Sorting a long list inside a job of the runner: money, limit, stop and lease (ADR-0078). */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`); });
afterAll(async () => w?.close());

const tickets = (n: number, text: (i: number) => string = (i) => `Parcel is late ${i}`) => Buffer.from(`Ticket,Message\n${Array.from({ length: n }, (_, i) => `T-${i + 1},${text(i)}`).join("\n")}\n`);
type Seen = { batches: number; refused: string[] };
/** A scripted model: the adviser sorts the tickets and answers; the sorter puts every row in the first bucket. */
function agent(seen: Seen, o: { delayMs?: number; onBatch?: () => Promise<unknown> } = {}): () => ModelProvider {
  const act: FakeBehavior = async (t) => {
    if ("buckets" in t.input) {
      seen.batches++;
      await o.onBatch?.();
      const submit = { rows: (t.input.rows as Array<{ row: number }>).map((r) => ({ row: r.row, bucket: 1 })) };
      return o.delayMs ? { delayMs: o.delayMs, then: { submit } } : { submit };
    }
    if ("files" in t.input) return { submit: { size: "normal", why: "made up" } };
    if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (t.turn === 0) return { call: [{ name: "sort_rows", input: { file: "tickets.csv", columns: ["Message"], buckets: [{ name: "Delivery", what: "late parcels" }, { name: "Size", what: "wrong size" }], where: [], amount: null } }] };
    const data = (JSON.parse(t.lastResults[0]!.content) as { data: { resultId?: string; refused?: string } }).data;
    if (data.refused) seen.refused.push(data.refused);
    const answer = { text: data.resultId ? "Late: {a}." : "I could not sort them.", cites: data.resultId ? [{ name: "a", resultId: data.resultId, key: "Delivery" }] : [], suggestion: false };
    return { submit: { kind: "delivered", title: "Complaints", short: { answer, actions: [] }, sections: [], question: null, missing: [] } };
  };
  return () => new FakeAgentProvider(act);
}

async function company(id: string, file: Buffer) {
  const boss = await w.company(id);
  await w.setKey(boss);
  await w.files.add(boss.token, "sales", "tickets.csv", file);
  const sent = await w.ask(boss, "sales", "What do people complain about?");
  return { boss, sent };
}
const job = async (id: string) => (await w.rows(`SELECT state, attempts FROM wf.ws_jobs WHERE company = $1`, [id]))[0]!;
const left = async (id: string) => (await w.rows<{ n: number }>(`SELECT ((SELECT count(*) FROM wf.ws_ai_open WHERE company = $1) + (SELECT count(*) FROM wf.spend_reservations WHERE project_id = $1))::int AS n`, [id]))[0]!.n;
const arrived = async (who: Awaited<ReturnType<typeof company>>) => w.store.result(who.boss.token, (await w.line(who.boss, who.sent)).result!);

describe("sorting inside a job", () => {
  it("every batch is on the company's meter, under the department, and nothing stays reserved", async () => {
    const c = await company("sort-money", tickets(120)), seen: Seen = { batches: 0, refused: [] };
    expect(await w.runner({ realAi: true, providerWithKey: agent(seen) }).runOnce()).toBe(1);
    await w.carry();
    expect(seen.batches).toBe(3);
    const spent = await w.rows(`SELECT department, model, count(*)::int AS calls, bool_and(cost_micro > 0) AS paid FROM wf.ws_ai_spend WHERE company = 'sort-money' AND agent = 'row-sorter' GROUP BY 1, 2`);
    expect(spent).toEqual([{ department: "sales", model: "claude-haiku-5-5", calls: 3, paid: true }]);
    expect(await left("sort-money")).toBe(0);
    const r = await arrived(c);
    expect(r.answer).toBe("Late: 120.");
    expect(JSON.stringify(r.sections)).toContain(SORTED_BY_AI);
  });

  it("a list the company's limit has no room for is not started, and the answer says so", async () => {
    // Long rows of three-byte letters: the sort's worst case is large; one call of the adviser still fits.
    const c = await company("sort-limit", tickets(2000, (i) => `${"क".repeat(285)} ${i}`)), seen: Seen = { batches: 0, refused: [] };
    await w.rows(`SELECT wf.set_project_spend_cap('sort-limit', 0.3, 'test', 'op')`);
    await w.runner({ realAi: true, providerWithKey: agent(seen) }).runOnce();
    await w.carry();
    expect(seen.batches).toBe(0);
    expect(seen.refused.join()).toMatch(/limit/);
    expect((await arrived(c)).answer).toBe("I could not sort them.");
    expect(await left("sort-limit")).toBe(0);
  });

  it("\"stop agents\" ends between batches; the job waits and is done after the start", async () => {
    const c = await company("sort-stop", tickets(1000)), seen: Seen = { batches: 0, refused: [] };
    let stop: Promise<unknown> | undefined;
    await w.runner({ realAi: true, providerWithKey: agent(seen, { delayMs: 50, onBatch: () => (stop ??= w.store.stopAgents(c.boss.token, "now")) }) }).runOnce();
    // Twenty batches were due; only what was already on its way was sent.
    expect(seen.batches).toBeLessThanOrEqual(4);
    expect(await job("sort-stop")).toEqual({ state: "waiting", attempts: 0 });
    expect(await left("sort-stop")).toBe(0);
    await w.store.startAgents(c.boss.token, "");
    expect(await w.runner({ realAi: true, providerWithKey: agent(seen) }).runOnce()).toBe(1);
    expect(await job("sort-stop")).toMatchObject({ state: "done" });
  });

  it("a sort that takes longer than the lease keeps the job: nobody else takes it, and it is done once", async () => {
    await company("sort-lease", tickets(1000));
    const seen: Seen = { batches: 0, refused: [] };
    const first = w.runner({ leaseSeconds: 1, realAi: true, providerWithKey: agent(seen, { delayMs: 500 }) }).runOnce();
    await new Promise((r) => setTimeout(r, 2000));
    expect(await w.runner({ realAi: true, providerWithKey: agent({ batches: 0, refused: [] }) }).runOnce()).toBe(0);
    expect(await first).toBe(1);
    expect(seen.batches).toBe(20);
    expect(await job("sort-lease")).toEqual({ state: "done", attempts: 1 });
    expect(await w.rows(`SELECT count(*)::int AS n FROM wf.ws_ai_spend WHERE company = 'sort-lease' AND agent = 'row-sorter'`)).toEqual([{ n: 20 }]);
  });
});
