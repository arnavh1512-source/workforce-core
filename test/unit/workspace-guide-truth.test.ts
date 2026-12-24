import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ROLE_CARDS } from "../../domains/diagnosis/src/advisor/roles.ts";
import { departmentAdapters } from "../../apps/agent-adapters.ts";
import { DEPARTMENTS, README_STATE, TOUR, TOUR_HELP } from "../../src/workspace/guide-words.ts";
import { PRACTICE } from "../../src/workspace/practice.ts";
import { AGENT_DEPARTMENTS } from "../../src/workspace/runner-pages.ts";
import { TOWN_ORDER } from "../../src/workspace/look/art.ts";
import { at, stopsFor } from "../../src/workspace/tour.ts";

/** What the Guide says must be true (ADR-0061): one table, held to the adapters, README and the town. */
const root = resolve(import.meta.dirname, "../..");
const read = (p: string) => readFileSync(resolve(root, p), "utf8");
const works = Object.entries(DEPARTMENTS).filter(([, d]) => d.status === "works").map(([s]) => s).sort();
const town = (await import(resolve(root, "apps/town/js/data.js"))) as { DOMAINS: Record<string, { planned?: boolean; blurb: string }> };
const TOWN_ID: Record<string, string> = { invoices: "invoice", customer_support: "support", front_desk: "frontdesk" };

describe("the one table of what the departments can do", () => {
  it("has each of the thirteen departments", () => {
    expect(Object.keys(DEPARTMENTS).sort()).toEqual([...TOWN_ORDER].sort());
  });
  it("every department has an agent with a role; those with a job of their own have an adapter for it, and every adapter is said", () => {
    expect(Object.keys(ROLE_CARDS).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
    expect([...works, "role"].sort()).toEqual(Object.keys(departmentAdapters()).sort());
    expect(works).toEqual(Object.keys(AGENT_DEPARTMENTS).sort());
    expect(works).toEqual(Object.keys(PRACTICE).sort());
  });
  it("names no job of its own where none is built", () => {
    for (const [slug, d] of Object.entries(DEPARTMENTS)) {
      if (d.status === "works") expect([slug, d.today.length > 0, d.result !== undefined]).toEqual([slug, true, true]);
      else expect([slug, d.today, d.result, /^Will /.test(d.does), d.planned.length > 0]).toEqual([slug, [], undefined, true, true]);
    }
  });
  it("is what README's table says", () => {
    const rows = [...read("README.md").split("## The departments and what they can do")[1]!.split("\n## ")[0]!.matchAll(/^\| \*\*(.+?)\*\* \| (.+?) \| (.+?) \|$/gm)].map((m) => [m[1], m[2], m[3]]);
    expect(rows).toEqual(Object.values(DEPARTMENTS).map((d) => [d.name, d.does, README_STATE[d.status]]));
  });
  it("is what the town says: planned there is planned here", () => {
    for (const [slug, d] of Object.entries(DEPARTMENTS)) {
      const house = town.DOMAINS[TOWN_ID[slug] ?? slug]!;
      expect([slug, !!house.planned]).toEqual([slug, d.status === "planned"]);
      if (d.status === "works") expect(house.blurb, slug).toContain("connected, not tried with a real model");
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
    expect(JSON.stringify(PRACTICE.finance.work())).toContain("M-104 of Made-up Paper Co, ₹4,200, looks paid 2 times");
    expect(JSON.stringify(PRACTICE.reports.work())).toContain("₹4,000 in all; the best day was Saturday");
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
