import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/** The town on the company site (ADR-0083): the feed says how things stand; the page turns differences into town events. */
const root = resolve(import.meta.dirname, "../..");
const events = (await import(resolve(root, "apps/town/js/feed-events.js"))) as {
  BUILDING: Record<string, string>;
  diffEvents(prev: unknown, next: unknown): Array<Record<string, any>>;
  waitingCards(feed: unknown): Array<{ href: string; text: string }>;
};
const data = (await import(resolve(root, "apps/town/js/data.js"))) as { DOMAINS: Record<string, { lead: string }> };
const { diffEvents, waitingCards, BUILDING } = events;

const dept = (slug: string, o: Record<string, number> = {}) => ({ slug, name: slug, working: 0, waiting: 0, newResults: 0, newParcels: 0, files: 0, wanted: 0, ...o });
const feed = (o: Record<string, unknown> = {}) => ({
  admin: false, stopped: false, outage: null, warnings: 0, waiting: { suggestions: 0, questions: 0 },
  departments: [dept("sales"), dept("front_desk")], requests: [], results: [], parcels: [], files: [], ...o,
});
const request = (id: string, state: string, o: Record<string, unknown> = {}) => ({ id, department: "sales", advisor: false, state, why: null, whyText: null, at: "2026-12-25T10:00:00Z", ...o });
const result = (id: string, status = "new", department = "sales") => ({ id, department, title: `<img src=x> ${id}`, status, at: "2026-12-25T10:00:00Z", standIn: false });
const parcel = (id: string, status = "new", o: Record<string, unknown> = {}) => ({ id, from: "sales", to: "front_desk", kind: "file", status, title: "a.txt", at: "2026-12-25T10:00:00Z", ...o });

describe("departments are the town's buildings", () => {
  it("maps each of the thirteen departments to a building that has a lead", () => {
    expect(Object.keys(BUILDING)).toEqual(["hr", "finance", "sales", "customer_support", "legal", "it", "procurement", "marketing", "invoices", "reports", "front_desk", "inventory", "operations"]);
    for (const b of Object.values(BUILDING)) expect(data.DOMAINS[b]?.lead, b).toBeDefined();
  });
});

describe("differences become town events", () => {
  it("says nothing when nothing is there, and nothing when nothing changes", () => {
    expect(diffEvents(null, feed())).toEqual([]);
    const full = feed({ requests: [request("r1", "working")], results: [result("o1")], parcels: [parcel("p1")], files: [{ id: "f1", department: "sales", name: "a.txt", at: "x" }] });
    expect(diffEvents(full, structuredClone(full))).toEqual([]);
  });

  it("starts, finishes and puts back a request: the department's lead works on it", () => {
    const working = feed({ departments: [dept("sales", { working: 1 }), dept("front_desk")], requests: [request("r1", "working")] });
    const start = [{ type: "busy", building: "sales", busy: true, count: 1 }, { type: "start", agent: "remy", job: "r1", title: "A request", label: "working on a request" }];
    expect(diffEvents(null, working)).toEqual(start);
    expect(diffEvents(feed({ requests: [request("r1", "asked")] }), working)).toEqual(start);
    expect(diffEvents(working, feed({ requests: [request("r1", "being_carried")] }))).toEqual([
      { type: "busy", building: "sales", busy: false, count: 0 }, { type: "progress", agent: "remy", job: "r1", progress: 0.99, label: "finished, on its way to Outcome" }, { type: "done", agent: "remy", job: "r1" },
    ]);
    expect(diffEvents(working, feed({ requests: [request("r1", "asked")] })).map((e) => e.type)).toEqual(["busy", "waiting"]);
    expect(diffEvents(working, feed()).map((e) => e.type)).toEqual(["busy", "done"]);
    // A request that only waits starts nothing.
    expect(diffEvents(null, feed({ requests: [request("r2", "asked", { why: "no_key" })] }))).toEqual([]);
  });

  it("gives Ambrose his own work", () => {
    const e = diffEvents(null, feed({ requests: [request("a1", "working", { advisor: true })] }));
    expect(e).toEqual([{ type: "start", agent: "ambrose", job: "a1", title: "A request", label: "working on a request" }]);
  });

  it("puts what already arrived straight on its shelf, and lets Dash fetch only what is new", () => {
    expect(diffEvents(null, feed({ results: [result("o1"), result("o2", "accepted")] }))).toEqual([
      { type: "resultDelivered", id: "o2", from: "sales", title: "<img src=x> o2" }, { type: "resultAccepted", id: "o2" },
      { type: "resultDelivered", id: "o1", from: "sales", title: "<img src=x> o1" },
    ]);
    expect(diffEvents(feed(), feed({ results: [result("o3")] }))).toEqual([{ type: "resultReady", id: "o3", from: "sales", title: "<img src=x> o3" }]);
    expect(diffEvents(feed({ results: [result("o3")] }), feed({ results: [result("o3", "accepted")] }))).toEqual([{ type: "resultAccepted", id: "o3" }]);
  });

  it("sends, accepts and returns parcels between the buildings", () => {
    expect(diffEvents(feed(), feed({ parcels: [parcel("p1")] }))).toEqual([{ type: "parcel_sent", id: "p1", from: "sales", to: "frontdesk", title: "a.txt" }]);
    expect(diffEvents(feed({ parcels: [parcel("p1")] }), feed({ parcels: [parcel("p1", "accepted")] }))).toEqual([{ type: "parcel_accepted", id: "p1" }]);
    expect(diffEvents(null, feed({ parcels: [parcel("p2", "returned", { title: null })] }))).toEqual([
      { type: "parcel_sent", id: "p2", from: "sales", to: "frontdesk", title: "A parcel" }, { type: "parcel_returned", id: "p2" },
    ]);
  });

  it("files a new file under its building, and skips what it has no building for", () => {
    expect(diffEvents(feed(), feed({ files: [{ id: "f1", department: "front_desk", name: "hours.txt", at: "x" }] }))).toEqual([{ type: "filed", name: "hours.txt", building: "frontdesk" }]);
    expect(diffEvents(feed(), feed({ files: [{ id: "f2", department: "secret_lab", name: "x", at: "x" }], results: [result("o9", "new", "secret_lab")], parcels: [parcel("p9", "new", { to: "secret_lab" })] }))).toEqual([]);
  });
});

describe("what waits for this person", () => {
  it("is a short list of ordinary links into the pages, warnings first", () => {
    const cards = waitingCards(feed({
      warnings: 1, waiting: { suggestions: 2, questions: 1 }, departments: [dept("sales", { newParcels: 1, newResults: 3, wanted: 1 }), dept("front_desk")],
      requests: [request("r1", "asked", { why: "no_key", whyText: "Your admin must add an AI key." })],
    }));
    expect(cards[0]!.href).toBe("/");
    expect(cards.map((c) => c.href)).toEqual(["/", "/outcome", "/d/sales/courier", "/d/sales/courier", "/suggestions", "/questions", "/d/sales/ask"]);
    expect(waitingCards(feed())).toEqual([]);
  });
});
