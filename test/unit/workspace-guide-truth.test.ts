import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLE_CARDS } from "../../domains/diagnosis/src/advisor/roles.ts";
import { departmentAdapters } from "../../apps/agent-adapters.ts";
import { DEPARTMENTS, TOUR, TOUR_HELP } from "../../src/workspace/guide-words.ts";
import { PRACTICE } from "../../src/workspace/practice.ts";
import { TOWN_ORDER } from "../../src/workspace/look/art.ts";
import { at, stopsFor } from "../../src/workspace/tour.ts";

/** What the Guide says must be true (ADR-0061): one table, held to the adapters, README and the town. */
const root = resolve(import.meta.dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const town = (await import(resolve(root, "apps/town/js/data.js"))) as { DOMAINS: Record<string, { planned?: boolean; blurb: string }> };
const TOWN_ID: Record<string, string> = { invoices: "invoice", customer_support: "support", front_desk: "frontdesk" };

describe("the one table of what the departments can do", () => {
  it("has each of the thirteen departments", () => {
    expect(Object.keys(DEPARTMENTS).sort()).toEqual([...TOWN_ORDER].sort());
  });
  it("every department has an agent with a role, and the site runs it", () => {
    expect(Object.keys(ROLE_CARDS).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
    expect(departmentAdapters().role).toBeTypeOf("function");
  });
  it("says for each what it looks after, three things to ask and what it never does, and calls none planned", () => {
    for (const [slug, d] of Object.entries(DEPARTMENTS)) {
      expect([slug, d.examples.length, d.never.length > 0]).toEqual([slug, 3, true]);
      expect(d.does, slug).not.toMatch(/^Will |planned|not built/i);
    }
  });
  it("is what README's table says", () => {
    const rows = [...read("README.md").split("## The departments and what they can do")[1]!.split("\n## ")[0]!.matchAll(/^\| \*\*(.+?)\*\* \| (.+?) \|$/gm)].map((m) => [m[1], m[2]]);
    expect(rows).toEqual(Object.values(DEPARTMENTS).map((d) => [d.name, d.does]));
  });
  it("is what the town says: every house has its agent", () => {
    for (const slug of Object.keys(DEPARTMENTS)) {
      const house = town.DOMAINS[TOWN_ID[slug] ?? slug]!;
      expect([slug, !!house.planned]).toEqual([slug, false]);
      expect(house.blurb, slug).toContain("connected, not tried with a real model");
    }
  });
  it("says two sentences at each stop of the tour", () => {
    for (const w of [...Object.values(TOUR), TOUR_HELP]) {
      expect(w.say).toHaveLength(2);
      for (const s of w.say) expect(s.match(/[.?!](\s|$)/g), s).toHaveLength(1);
    }
  });
  it("keeps the practice files made up", () => {
    for (const [slug, p] of Object.entries(PRACTICE)) {
      const made = p.work() as { title: string; answer: string; sources: Array<{ detail: string }> };
      expect([slug, p.file.text.toLowerCase().includes("made-up") || p.file.name.startsWith("practice-")]).toEqual([slug, true]);
      expect(made.title.startsWith("Practice: ")).toBe(true);
      expect(made.answer.startsWith("Made-up data.")).toBe(true);
      expect(made.sources[0]!.detail).toBe(p.file.text);
    }
  });
  it("answers each practice task with what its file says", () => {
    const lines = (slug: keyof typeof PRACTICE) => PRACTICE[slug].file.text.trim().split("\n").slice(1).map((l) => l.split(","));
    const answer = (slug: keyof typeof PRACTICE) => (PRACTICE[slug].work() as { answer: string }).answer;
    const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
    const add = (l: string[][], at: number) => l.reduce((a, r) => a + Number(r[at]), 0);
    // Finance: forty invoices. More than 60 days late on 31 March is due before 30 January.
    const debtors = lines("finance");
    const old = debtors.filter((r) => r[3]! < "2026-01-30");
    expect([debtors.length, new Set(debtors.map((r) => r[2])).size]).toEqual([40, 40]);
    expect([add(debtors, 4), add(old, 4)]).toEqual([11_630_000, 3_397_800]);
    expect(answer("finance")).toBe(`Made-up data. 40 open invoices, ${rupees(11_630_000)} in all; ${rupees(3_397_800)} is more than 60 days late. Follow up Made-up Sunrise Traders first.`);
    for (const name of new Set(old.map((r) => r[0]))) expect(add(old.filter((r) => r[0] === name), 4), name).toBeLessThanOrEqual(584_000);
    expect(add(old.filter((r) => r[0] === "Made-up Sunrise Traders"), 4)).toBe(584_000);
    // Sales: the open quotations, and those with no contact since before 17 March.
    const open = lines("sales").filter((r) => r[5] === "open");
    const quiet = open.filter((r) => r[4]! < "2026-03-17");
    expect([open.length, add(open, 3), quiet.length, add(quiet, 3)]).toEqual([7, 7_405_000, 4, 3_425_000]);
    expect(answer("sales")).toContain(`7 quotations are open, worth ${rupees(7_405_000)}. 4 of them, worth ${rupees(3_425_000)}, have had no contact`);
    // Reports: the dispatch log.
    const log = lines("reports");
    const sent = log.filter((r) => r[3]);
    expect([log.length, sent.filter((r) => r[3]! <= r[2]!).length, sent.filter((r) => r[3]! > r[2]!).length]).toEqual([12, 6, 3]);
    const unsent = log.filter((r) => !r[3] && r[2]! < "2026-03-31");
    expect([unsent.length, add(unsent, 4)]).toEqual([2, 1_510_000]);
    expect(answer("reports")).toContain(`6 left on time, 3 left late, and 2 are past their date and not sent, worth ${rupees(1_510_000)}.`);
  });
});

describe("the tour's stops", () => {
  const dept = (...slugs: string[]) => slugs.map((slug) => ({ slug, name: slug }));
  const ids = (me: Parameters<typeof stopsFor>[0]) => stopsFor(me).map((s) => s.id);
  it("are seven for an admin, on real pages", () => {
    const stops = stopsFor({ isAdmin: true, departments: dept(...TOWN_ORDER) });
    expect(stops.map((s) => s.href)).toEqual(["/", "/meet", "/d/finance/ask", "/outcome", "/people", "/ai-key", "/stop"]);
  });
  it("are only what a person can open", () => {
    const stops = stopsFor({ isAdmin: false, departments: dept("hr", "sales") });
    expect(stops.map((s) => s.href)).toEqual(["/", "/meet", "/d/sales/ask", "/outcome", "/help"]);
    expect(stops.at(-1)!.title).toBe("Get help");
    expect(ids({ isAdmin: false, departments: [] })).toEqual(["home", "departments", "stop"]);
    expect(stopsFor({ isAdmin: false, departments: dept("hr") })[2]!.href).toBe("/d/hr/ask");
  });
  it("goes to the next stop a person has when theirs is gone", () => {
    const stops = stopsFor({ isAdmin: false, departments: dept("hr") });
    expect(stops[at(stops, "people")]!.id).toBe("stop");
    expect(stops[at(stops, "nonsense")]!.id).toBe("home");
  });
});
