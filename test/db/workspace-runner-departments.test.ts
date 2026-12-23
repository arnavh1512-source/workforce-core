import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Crash } from "../../src/workspace/runner.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Reports, Sales and Front desk through the runner (ADR-0057), each from asking to Outcome. */
let w: RunnerWorld;
beforeAll(async () => {
  process.env.WF_SALES_CONTACT_KEY = randomBytes(32).toString("hex"); // for this test only
  w = await runnerWorld();
});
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

describe("Sales", () => {
  const info = "Name: Asha\nBusiness: Asha Web Studio\nCity: Ahmedabad\nService: a one-page website for your business | 15000";
  const list = "Name,City,Category,Phone,Website\nMade-up Smile Clinic,Ahmedabad,clinic,9876500001,madeup-smile.example\nMade-up Chai,Ahmedabad,cafe,9876500002,\n";
  const setup = async (id: string) => {
    const boss = await company(id);
    await w.choose(boss, "sales", [["leads.csv", list]], info);
    return boss;
  };

  it("writes a checked draft for each lead, sends nothing, and does not draft them twice", async () => {
    const boss = await setup("sales-a");
    const ask = await w.ask(boss, "sales");
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await w.line(boss, ask)).toMatchObject({ state: "arrived" });
    const results = await w.results(boss);
    expect(results.map((r) => [r.department, r.kind, r.standIn])).toEqual([["sales", "text", true], ["sales", "text", true]]);
    for (const r of results) expect((await w.store.result(boss.token, r.id)).sections.map((s) => s.heading)).toEqual(["Draft"]);
    expect(await count("wf.sales_drafts WHERE project_id = $1 AND status <> 'draft'", ["sales-a"])).toBe(0);
    const again = await w.ask(boss, "sales");
    await w.runner().runOnce();
    expect(await w.line(boss, again)).toMatchObject({ state: "nothing_new" });
    expect(await count("wf.sales_drafts WHERE project_id = $1", ["sales-a"])).toBe(2);
  });

  it("a crash part way leaves one draft per lead", async () => {
    const boss = await setup("sales-b");
    await w.ask(boss, "sales");
    await expect(w.runner({ leaseSeconds: 1, crash: (p) => { if (p === "made") throw new Crash(); } }).runOnce()).rejects.toBeInstanceOf(Crash);
    await sleep(1100);
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await count("wf.sales_drafts WHERE project_id = $1", ["sales-b"])).toBe(2);
    expect((await w.results(boss)).map((r) => r.standIn)).toEqual([true, true]);
  });

  it("an admin stops contact with one lead and removes another; neither comes back", async () => {
    const boss = await setup("sales-c");
    await w.ask(boss, "sales");
    await w.runner().runOnce();
    await w.carry();
    const leads = await w.store.salesLeads(boss.token);
    const clinic = leads.find((l) => l.name.includes("Smile"))!, chai = leads.find((l) => l.name.includes("Chai"))!;
    await expect(w.store.salesLeadRemove(boss.token, clinic.id, "Made-up Smile Clinic asked")).rejects.toMatchObject({ code: "WF143" });
    await w.store.salesLeadDnc(boss.token, chai.id, "they asked");
    await w.store.salesLeadRemove(boss.token, clinic.id, "they asked for deletion");
    expect((await w.results(boss)).length).toBe(1);
    expect(await w.store.salesLeads(boss.token)).toEqual([{ id: chai.id, name: "Made-up Chai", city: "Ahmedabad", doNotContact: true }]);
    await w.ask(boss, "sales");
    await w.runner().runOnce();
    expect((await w.store.salesLeads(boss.token)).map((l) => l.name)).toEqual(["Made-up Chai"]);
    expect(await count("wf.sales_drafts WHERE project_id = $1", ["sales-c"])).toBe(1);
    // Another company's lead is not there for me.
    const other = await company("sales-d");
    await expect(w.store.salesLeadDnc(other.token, chai.id, "x")).rejects.toMatchObject({ code: "WF151" });
  });

  it("says what is missing when the owner set no contact key", async () => {
    const boss = await setup("sales-e");
    const had = process.env.WF_SALES_CONTACT_KEY;
    delete process.env.WF_SALES_CONTACT_KEY;
    const ask = await w.ask(boss, "sales");
    await w.runner().runOnce();
    process.env.WF_SALES_CONTACT_KEY = had;
    expect(await w.line(boss, ask)).toMatchObject({ state: "failed", why: "no_contact_key" });
  });
});

describe("Front desk", () => {
  const info = "Business: Made-up Chai\nKind: cafe\nAddress: 1 Made-up Road, Ahmedabad\nOpen: mon tue wed thu fri sat 09:00-18:00\nService: Masala chai | 40\nA person answers: 10 to 6\nEmergency: call 112";
  const setup = async (id: string) => {
    const boss = await company(id);
    await w.choose(boss, "front_desk", [], info);
    return boss;
  };

  it("drafts a reply from the company's own information, once", async () => {
    const boss = await setup("desk-a");
    const ask = await w.ask(boss, "front_desk", "How much is the masala chai?");
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect(await w.line(boss, ask)).toMatchObject({ state: "arrived" });
    const [r] = await w.results(boss);
    const full = await w.store.result(boss.token, r!.id);
    expect([full.kind, full.standIn]).toEqual(["text", true]);
    expect(full.sections.at(-1)).toMatchObject({ heading: "Draft", text: expect.stringContaining("₹40") });
    expect(await w.runner().runOnce()).toBe(0);
  });

  it("hands a medical or unanswerable message to a person, still only as a draft", async () => {
    const boss = await setup("desk-b");
    await w.ask(boss, "front_desk", "I want a person, I have a complaint about yesterday");
    await w.runner().runOnce();
    await w.carry();
    const full = await w.store.result(boss.token, (await w.results(boss))[0]!.id);
    expect(full.sections.map((s) => s.heading)).toEqual(["Why a person should answer", "Draft"]);
  });

  it("a crash before the draft is stored gives one draft", async () => {
    const boss = await setup("desk-c");
    await w.ask(boss, "front_desk", "Where are you?");
    await expect(w.runner({ leaseSeconds: 1, crash: (p) => { if (p === "finish") throw new Crash(); } }).runOnce()).rejects.toBeInstanceOf(Crash);
    await sleep(1100);
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect((await w.results(boss)).length).toBe(1);
  });

  it("a mistake in the information is refused in the runner too", async () => {
    const boss = await company("desk-d");
    await w.choose(boss, "front_desk", [], "Business: x");
    const ask = await w.ask(boss, "front_desk", "hi");
    await w.runner().runOnce();
    expect(await w.line(boss, ask)).toMatchObject({ state: "failed", why: "bad_info" });
  });
});

describe("money", () => {
  it("no AI ran in any of these departments, so nothing was spent: the calls are recorded, at no cost", async () => {
    const used = await w.rows<{ project: string; calls: number; usd: number }>(`SELECT COALESCE(u.project_id, o.project_id) AS project, count(*)::int AS calls, sum(u.cost_usd)::float AS usd
      FROM wf.usage_records u LEFT JOIN wf.objectives o ON o.id = u.objective_id GROUP BY 1`, []);
    expect(used.length).toBeGreaterThan(2);
    for (const u of used) expect(u, u.project).toMatchObject({ usd: 0 });
  });
});
