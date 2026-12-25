import { afterAll, beforeAll, expect, it } from "vitest";
import { holdAfterRestore } from "../../src/backup/hold.ts";
import { makeChanges } from "../../src/connectors/change.ts";
import { TOOLS } from "../../src/connectors/index.ts";
import type { Tool } from "../../src/connectors/types.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

let w: RunnerWorld;
beforeAll(async () => void (w = await runnerWorld()));
afterAll(async () => w?.close());

it("a restore makes no change in a shop on a yes from before it, and asks for the right to change again", async () => {
  const writes: string[] = [];
  const shop: Tool = { ...TOOLS.find((t) => t.id === "shopify")!, change: async (c) => void writes.push(c.change.to) };
  const boss = await w.company("res-a"), h = tokenHash(boss.token);
  await w.setKey(boss);
  await w.store.passwordConfirmed(boss.token, await w.store.myPasswordHash(boss.token), "tool_key", "", true);
  const s = await w.files.sealToolKey(boss.token, "shopify", "{}");
  const link = await w.store.toolSet(boss.token, "sales", "shopify", { shop: "a.test" } as never, s.version, s.nonce, s.content);
  await w.rows("UPDATE wf.ws_links SET may_change = true, status = 'working', wanted_at = NULL WHERE id = $1", [link]);
  await w.ask(boss, "sales", "Make the shirt cheaper");
  const j = (await w.pool.query("SELECT wf.wr_claim('p', 60, true) AS v")).rows[0].v;
  await w.pool.query("SELECT wf.wr_prepare($1, $2, $3)", [j.job, j.fence, JSON.stringify([{ link, action: "set_price", target: { product: "Shirt" }, from: "100", to: "90", why: "x" }])]);
  await w.pool.query("SELECT wf.wr_finish($1, $2, $3)", [j.job, j.fence, JSON.stringify({ kind: "report", scope: j.scope, title: "T", answer: "a", saving: "None.", nextStep: "Read.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Why", text: "a" }], agent: "agent", level: "entry" })]);
  await w.carry();
  const [c] = await w.rows("SELECT id FROM wf.ws_tool_changes");
  await w.api.member("ws_change_decide", h, [c.id], true);

  const db = await w.db.pool.connect();
  await db.query("BEGIN");
  const { held } = await holdAfterRestore(db, new Date().toISOString(), "owner");
  await db.query("COMMIT");
  db.release();
  expect(held.filter((x) => /tool/.test(x.what))).toEqual([
    { what: "approved change in a connected tool, approval withdrawn", company: "res-a", id: c.id },
    { what: "connected tool, check that the company still wants it", company: "res-a", id: link },
  ]);
  await w.rows("SELECT wf.stop_lift(NULL, 'owner', 'checked', 'owner')");
  expect(await makeChanges({ pool: w.pool, masterKeyFile: w.masterKeyFile, tools: [shop], log: () => {} })).toBe(0);
  expect(writes).toEqual([]);
  expect(await w.rows("SELECT state, reason FROM wf.ws_tool_changes")).toEqual([{ state: "failed", reason: "not_allowed" }]);
  expect(await w.rows("SELECT may_change, wanted_at FROM wf.ws_links")).toEqual([{ may_change: false, wanted_at: null }]);
});
