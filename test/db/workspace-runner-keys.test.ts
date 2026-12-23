import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ProviderError, type ModelProvider } from "../../src/providers/types.ts";
import { pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** The company's own AI key (ADR-0057): it opens only in the runner, for that company, and appears nowhere. */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); });
afterAll(async () => w?.close());

const code = (p: Promise<unknown>) => pgCode(p);
const enforced = async <T>(job: () => Promise<T>): Promise<T> => {
  await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`);
  try {
    return await job();
  } finally {
    await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'observe', 'test')`);
  }
};
/** A stand-in for the real provider: it notes the key it was made with, and refuses the call, quoting the key. */
function spyProvider(used: string[], made: string[] = []) {
  return (apiKey: string): ModelProvider => {
    made.push(apiKey);
    const refuse = async () => {
      used.push(apiKey);
      throw new ProviderError("auth", `401 the key ${apiKey} is not valid`);
    };
    return { id: "spy", live: false, generate: refuse, countTokens: refuse };
  };
}
async function company(id: string) {
  const boss = await w.company(id);
  const key = await w.setKey(boss, `made-up-SECRET-${id}-0123456789`);
  await w.finance(boss);
  return { boss, key };
}
/** Everything the database holds, as text; byte columns as the text they would be if they were in the clear. */
async function everything(): Promise<string> {
  const tables = await w.rows<{ t: string }>(`SELECT schemaname || '.' || tablename AS t FROM pg_tables WHERE schemaname IN ('wf', 'public')`);
  let out = "";
  for (const { t } of tables) out += JSON.stringify(await w.rows(`SELECT * FROM ${t}`), (_k, v) => (v?.type === "Buffer" ? Buffer.from(v.data).toString("latin1") : v));
  return out;
}

describe("the key", () => {
  it("is stored sealed, shown as four characters, and its removal needs a fresh check", async () => {
    const boss = await w.company("kept");
    expect(await w.store.aiKey(boss.token)).toEqual({ set: false });
    expect(await code(w.store.aiKeySet(boss.token, 1, Buffer.alloc(12), Buffer.alloc(60), "abcd"))).toBe("WF245");
    expect(await code(w.store.aiKeyOpen(boss.token))).toBe("WF245");
    const key = await w.setKey(boss);
    expect(await w.store.aiKey(boss.token)).toMatchObject({ set: true, last4: key.slice(-4), status: "untested" });
    // One confirmation is one change.
    expect(await code(w.store.aiKeyRemove(boss.token))).toBe("WF245");
    await w.confirm(boss);
    await w.store.aiKeyRemove(boss.token);
    expect(await w.store.aiKey(boss.token)).toEqual({ set: false });
    expect(await w.rows(`SELECT 1 FROM wf.ws_ai_keys WHERE company = 'kept'`)).toEqual([]);
    expect((await w.store.listChanges(boss.token, null)).filter((c) => c.action.startsWith("ai_key")).map((c) => [c.action, c.undoable])).toEqual([["ai_key_removed", false], ["ai_key_added", false]]);
  });

  it("opens for its own company's job only, whatever is done to the rows", async () => {
    const [a, b] = [await company("swap-a"), await company("swap-b")];
    const used: string[] = [];
    const runner = () => w.runner({ realAi: true, providerWithKey: spyProvider(used) });
    await enforced(async () => {
      await w.ask(a.boss, "finance");
      expect(await runner().runOnce()).toBe(1);
      expect(new Set(used)).toEqual(new Set([a.key]));
      used.length = 0;
      await w.ask(b.boss, "finance");
      expect(await runner().runOnce()).toBe(1);
      expect(new Set(used)).toEqual(new Set([b.key]));
      used.length = 0;
      // Someone with the database swaps the two sealed keys: neither opens, and no provider is made.
      await w.rows(`UPDATE wf.ws_ai_keys x SET nonce = y.nonce, sealed = y.sealed FROM wf.ws_ai_keys y WHERE x.company = 'swap-a' AND y.company = 'swap-b'`);
      const ask = await w.ask(a.boss, "finance");
      const made: string[] = [];
      expect(await w.runner({ realAi: true, providerWithKey: spyProvider(used, made) }).runOnce()).toBe(1);
      expect([made, used]).toEqual([[], []]);
      expect(await w.line(a.boss, ask)).toMatchObject({ state: "failed", why: "key" });
      // Nor does another company's wrapped data key open it.
      await w.rows(`UPDATE wf.ws_file_keys x SET wrapped = y.wrapped FROM wf.ws_file_keys y WHERE x.company = 'swap-a' AND y.company = 'swap-b'`);
      await w.ask(a.boss, "finance");
      expect(await w.runner({ realAi: true, providerWithKey: spyProvider(used, made) }).runOnce()).toBe(1);
      expect([made, used]).toEqual([[], []]);
    });
  });

  it("appears nowhere: not in any table, log line or result, even when the provider quotes it back", async () => {
    const { boss, key } = await company("hush");
    const said: string[] = [];
    const spies = (["log", "error", "warn"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void said.push(a.join(" "))));
    try {
      await w.ask(boss, "finance");
      await w.store.aiKeyTest(boss.token);
      await enforced(async () => {
        await w.runner({ realAi: true, providerWithKey: spyProvider([]) }).runOnce();
        await w.runner({ realAi: true, providerWithKey: spyProvider([]) }).runOnce();
      });
      // Also when the provider fails in a way nothing expects.
      await w.ask(boss, "finance");
      await enforced(() => w.runner({ realAi: true, providerWithKey: (k) => ({ id: "bad", live: false, generate: async () => { throw new Error(`boom ${k}`); } }) }).runOnce());
    } finally {
      spies.forEach((s) => s.mockRestore());
    }
    const all = (await everything()) + said.join("\n") + w.lines.join("\n") + JSON.stringify([await w.store.outcome(boss.token, {}), await w.store.aiKey(boss.token), await w.store.myNotices(boss.token), await w.store.listChanges(boss.token, null)]);
    for (const form of [key, key.slice(0, -4), Buffer.from(key).toString("base64"), Buffer.from(key).toString("hex")]) expect(all).not.toContain(form);
    expect(await w.api.owner("ws_owner_ai_keys")).toMatchObject({ hush: "not_working" });
    expect(Object.values((await w.api.owner("ws_owner_ai_keys")) as object).every((v) => ["untested", "working", "not_working"].includes(v))).toBe(true);
  });

  it("an error from the provider reaches the pipeline without the key in it", async () => {
    const { boss, key } = await company("quoted");
    await w.ask(boss, "finance");
    let said = "";
    await enforced(() => w.runner({ realAi: true, providerWithKey: spyProvider([]), adapters: { finance: async (c) => {
      said = await c.provider(() => () => ({ text: "" })).generate({} as never).then(() => "", (e: Error) => `${e.message}\n${e.stack}`);
      return { status: "failed", reason: "provider" };
    } } }).runOnce());
    expect(said).toContain("refused");
    expect(said).not.toContain(key);
  });

  it("is never used while the owner's switch is off, and a test then says it was not tested", async () => {
    const { boss } = await company("off");
    const made: string[] = [];
    await w.ask(boss, "finance");
    await w.store.aiKeyTest(boss.token);
    const runner = w.runner({ providerWithKey: spyProvider([], made) });
    await runner.runOnce();
    await runner.runOnce();
    expect(made).toEqual([]);
    expect(await w.store.aiKey(boss.token)).toMatchObject({ status: "untested", testing: false });
    expect((await w.results(boss)).length + (await w.rows(`SELECT 1 FROM wf.diag_reports WHERE project_id = 'off'`)).length).toBe(1);
  });

  it("says working when the provider accepts it, and nothing when the provider cannot be reached", async () => {
    const { boss } = await company("tester");
    await enforced(async () => {
      for (const [answer, status] of [[async () => 3, "working"], [async () => { throw new ProviderError("outage", "down"); }, "untested"]] as const) {
        await w.store.aiKeyTest(boss.token);
        await w.runner({ realAi: true, providerWithKey: () => ({ id: "t", live: false, generate: async () => { throw new Error("no model"); }, countTokens: answer }) }).runOnce();
        expect(await w.store.aiKey(boss.token)).toMatchObject({ status });
      }
    });
  });

  it("the real provider is refused while the monthly cap only warns", async () => {
    await expect(w.runner({ realAi: true }).runOnce()).rejects.toThrow(/does not enforce/);
  });
});
