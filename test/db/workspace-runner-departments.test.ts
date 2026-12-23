import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Crash } from "../../src/workspace/runner.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Reports, Sales and Front desk through the runner (ADR-0057), each from asking to Outcome. */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); });
afterAll(async () => w?.close());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = async (sql: string, args: unknown[]) => (await w.rows<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, args))[0]!.n;
async function company(id: string) {
  const boss = await w.company(id);
  await w.setKey(boss);
  return boss;
}
/** A made-up Shopify orders export over three weeks. */
function ordersCsv(): string {
  const rows = ["Name,Created at,Total,Subtotal,Discount Amount,Payment Method,Financial Status,Lineitem name,Lineitem quantity,Lineitem price"];
  for (let day = 1; day <= 21; day++) {
    const d = `2026-11-${String(day).padStart(2, "0")} 12:00:00 +0530`;
    rows.push(`#${1000 + day},${d},${500 + day}.00,${500 + day}.00,0.00,${day % 3 ? "Razorpay" : "Cash on Delivery (COD)"},paid,Made-up tea,1,${500 + day}.00`);
  }
  return rows.join("\n") + "\n";
}

describe("Reports", () => {
  it("makes the weekly numbers of the uploaded export, once, marked as a test", async () => {
    const boss = await company("shop-a");
    await w.choose(boss, "reports", [["orders.csv", ordersCsv()]]);
    const ask = await w.ask(boss, "reports");
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await w.line(boss, ask)).toMatchObject({ state: "arrived" });
    const [result] = await w.results(boss);
    expect(result).toMatchObject({ department: "reports", standIn: true });
    const full = await w.store.result(boss.token, result!.id);
    expect(full.title).toContain("2026-W46");
    expect(JSON.stringify(full.table)).toContain("₹");
    // Asked again on the same figures: nothing new is made.
    const again = await w.ask(boss, "reports");
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await w.line(boss, again)).toMatchObject({ state: "nothing_new" });
    expect(await count("wf.ws_results WHERE company = $1", ["shop-a"])).toBe(1);
  });

  it("a crash after the report is stored does not make it again", async () => {
    const boss = await company("shop-b");
    await w.choose(boss, "reports", [["orders.csv", ordersCsv()]]);
    const ask = await w.ask(boss, "reports");
    await expect(w.runner({ leaseSeconds: 1, crash: (p) => { if (p === "made") throw new Crash(); } }).runOnce()).rejects.toBeInstanceOf(Crash);
    await sleep(1100);
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await w.line(boss, ask)).toMatchObject({ state: "arrived" });
    expect([await count("wf.project_documents WHERE project_id = $1 AND kind = 'report'", ["shop-b"]), await count("wf.ws_results WHERE company = $1", ["shop-b"])]).toEqual([1, 1]);
  });

  it("says why when the file is not an orders export", async () => {
    const boss = await company("shop-c");
    await w.choose(boss, "reports", [["notes.csv", "a,b\n1,2\n"]]);
    const ask = await w.ask(boss, "reports");
    expect(await w.runner().runOnce()).toBe(1);
    expect(await w.line(boss, ask)).toMatchObject({ state: "failed", why: "bad_file" });
  });
});
