import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The owner's town on the console (ADR-0084): what changes between two readings, and each company's sign. Pure. */
const events = (await import(resolve(import.meta.dirname, "../../apps/owner-town/js/feed-events.js"))) as any;
const { diffEvents, memoryOf, signOf, cardsOf } = events;

const company = (id: string, more: object = {}) => ({ id, name: `Company ${id}`, health: "fine", why: "Fine", feedback: 0, help: 0, ...more });
const letter = (id: number, c: string) => ({ id, company: c, stars: 4, topic: "Files", date: "2026-12-25" });
const reading = (ids: string[], letters: ReturnType<typeof letter>[] = [], paid: Array<{ company: string; date: string }> = []) =>
  ({ companies: ids.map((i) => company(i)), letters, payments: { paid }, waiting: [], notices: { stopped: false, backups: false } });
const types = (list: any[]) => list.map((e) => [e.type, e.id ?? e.company, ...(e.type === "companyAdded" ? [e.fresh] : [])]);

describe("readings into events", () => {
  it("on the first look ever, puts what is there into the town without any show", () => {
    expect(types(diffEvents(null, reading(["a", "b"], [letter(1, "a")]), true))).toEqual([["companyAdded", "a", false], ["companyAdded", "b", false], ["letterWaiting", 1]]);
  });

  it("springs a company up that was not there at the last look, and carries a letter that was not there", () => {
    const before = memoryOf(reading(["a"], [letter(1, "a")]));
    expect(types(diffEvents(before, reading(["a", "b"], [letter(1, "a"), letter(2, "b")])))).toEqual([["companyAdded", "b", true], ["letterArrived", 2]]);
  });

  it("does the same on a page opened again, and still puts the old letters on the desk", () => {
    const before = memoryOf(reading(["a"], [letter(1, "a")]));
    expect(types(diffEvents(before, reading(["a", "b"], [letter(1, "a"), letter(2, "b")]), true))).toEqual(
      [["companyAdded", "a", false], ["companyAdded", "b", true], ["letterWaiting", 1], ["letterArrived", 2]]);
  });

  it("says nothing when nothing changed, and takes a checked letter off the desk", () => {
    const now = reading(["a"], [letter(1, "a")]);
    expect(diffEvents(memoryOf(now), now)).toEqual([]);
    expect(types(diffEvents(memoryOf(now), reading(["a"])))).toEqual([["letterSettled", 1]]);
  });

  it("tells a new payment by its company and date, and a company that is gone", () => {
    const before = memoryOf(reading(["a", "b"], [], [{ company: "a", date: "2026-11-01" }]));
    expect(types(diffEvents(before, reading(["a"], [], [{ company: "a", date: "2026-12-01" }])))).toEqual([["companyGone", "b"], ["paymentArrived", "a"]]);
    expect(diffEvents(null, reading(["a"], [], [{ company: "a", date: "2026-12-01" }]), true).filter((e: any) => e.type === "paymentArrived")).toEqual([]);
  });

  it("gives each state a word and a shape of its own, not only a colour", () => {
    const signs = ["fine", "quiet", "needs", "closed", "noadmin"].map((health) => signOf({ health }));
    expect(signs.map((s: any) => s.word)).toEqual(["Fine", "Quiet", "Needs you", "Closed", "No admin yet"]);
    for (const k of ["mark", "cls"]) expect(new Set(signs.map((s: any) => s[k])).size).toBe(5);
  });

  it("makes a card, a link to the page that does it, only for what is waiting or wrong", () => {
    expect(cardsOf(reading(["a"]))).toEqual([]);
    const cards = cardsOf({ ...reading(["a"]), waiting: [{ label: "New feedback", count: 2, href: "/owner" }, { label: "Urgent help messages", count: 0, href: "/help" }, { label: "System warnings about companies", count: 1, href: "/help" }], notices: { stopped: true, backups: true } });
    expect(cards.map((c: any) => [c.href, c.warning])).toEqual([["/stop", true], ["/backups", true], ["/help", true], ["/owner", false]]);
    expect(cards.at(-1).text).toBe("New feedback: 2");
    expect(cards.map((c: any) => c.text)).not.toContain("Urgent help messages: 0");
  });
});
