import { describe, expect, it } from "vitest";
import { dayGroup, newForYou, newsPage, placeOf, type News } from "../../src/workspace/news-pages.ts";

/** What's new (ADR-0075): grouping, links and the pages' words. */
const me = { userId: "u", company: "c", companyName: "C", email: "a@c.example", name: "A", isAdmin: false, csrf: "t", departments: [] };
const notice = (id: number, over: Partial<News> = {}): News => ({ id, at: "2026-12-25T06:00:00Z", kind: "files_new", security: false, text: `made-up ${id}`, department: "sales", place: "sales", ...over });

describe("where a notice is dealt with", () => {
  it("is chosen by our code from its kind and department", () => {
    const at = (kind: string, place: string | null = "sales") => placeOf({ kind, place })?.href ?? null;
    expect(at("files_new")).toBe("/d/sales");
    expect(at("parcel_new", "marketing")).toBe("/d/marketing/courier");
    expect(at("work_ready")).toBe("/outcome");
    expect(at("result_new")).toBe("/outcome?department=sales");
    expect(at("goal_task")).toBe("/d/sales");
    expect(at("file_wanted", "marketing")).toBe("/d/marketing");
    expect(at("file_wanted", null)).toBe("/wanted");
    expect(at("wanted_done", "sales")).toBe("/d/sales");
    expect([at("goal_stuck", null), at("goal_done", null)]).toEqual(["/goals", "/goals"]);
    expect(at("files_new", null)).toBe("/");
    expect(at("something_else")).toBeNull();
    expect(placeOf({ kind: "goal_task", place: "sales" })?.sign).toBe("sales");
  });
  it("never takes a link from words", () => {
    for (const place of ["https://evil.example", "../people", "a\"b", "//evil"]) expect(placeOf({ kind: "files_new", place })?.href).toBe("/");
    const page = String(newsPage(me, { new: [notice(1, { kind: "help_news", text: '<a href="https://evil.example">x</a>', department: null, place: null })], read: [] }));
    expect(page).not.toContain('<a href="https://evil');
    expect([...page.matchAll(/href="([^"]*)"/g)].map((m) => m[1])).toEqual(["/help", "/account"]);
  });
});

describe("the page", () => {
  const now = new Date("2026-12-25T10:00:00Z");
  it("groups by India's days", () => {
    expect(dayGroup("2026-12-24T18:31:00Z", now)).toBe("Today"); // 00:01 on the 25th in India
    expect(dayGroup("2026-12-24T18:29:00Z", now)).toBe("Yesterday");
    expect(dayGroup("2026-12-22T10:00:00Z", now)).toBe("Earlier");
  });
  it("puts warnings first, then Today, Yesterday, Earlier, then what was read", () => {
    const page = String(newsPage(me, {
      new: [notice(1, { at: "2026-12-20T00:00:00Z" }), notice(2, { at: "2026-12-24T06:00:00Z" }), notice(3), notice(4, { kind: "codes_made", security: true, at: "2026-12-01T00:00:00Z" })],
      read: [notice(5, { at: "2026-12-10T00:00:00Z" })],
    }, now));
    const at = ["About your account", "made-up 4", "Mark all as read", "<h2>Today</h2>", "made-up 3", "<h2>Yesterday</h2>", "made-up 2", "<h2>Earlier</h2>", "made-up 1", "<h2>Read</h2>", "made-up 5"].map((s) => page.indexOf(s));
    expect(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!)), String(at)).toBe(true);
    // A read one has no button and no link.
    expect(page.slice(page.indexOf("<h2>Read</h2>"), page.indexOf("Choose what you hear of"))).not.toMatch(/<form|<a /);
  });
  it("says so when nothing is new, and offers no box to type in", () => {
    const page = String(newsPage(me, { new: [], read: [] }, now));
    expect(page).toContain("Nothing new.");
    expect(page).not.toMatch(/Mark all|type="text"|<textarea/);
  });
  it("shows the newest three on Home, and nothing when there is nothing", () => {
    expect(String(newForYou([]))).toBe("");
    expect(String(newForYou([notice(1, { security: true })]))).toBe("");
    const home = String(newForYou([1, 2, 3, 4].map((i) => notice(i))));
    expect(home).toContain("See all that is new (4)");
    expect(home).not.toContain("made-up 4");
  });
});
