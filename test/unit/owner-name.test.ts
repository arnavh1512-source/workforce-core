import { newForYou, newsPage } from "../../src/workspace/news-pages.ts";
import { afterEach, describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { namedOwner, ownerName, ownerWhoRuns } from "../../src/console/owner-name.ts";
import { SAY } from "../../src/help/agent.ts";
import { outcomePage, why } from "../../src/workspace/outcome-pages.ts";
import { homePage, signedIn } from "../../src/workspace/pages.ts";
import { aiKeyPage } from "../../src/workspace/runner-pages.ts";

/** What companies call the person who runs the app (ADR-0056). */
afterEach(() => void delete process.env.WF_OWNER_NAME);

describe("the owner's name", () => {
  it("is AK unless set, 40 characters at most, without control characters", () => {
    expect([ownerName(), ownerWhoRuns()]).toEqual(["AK", "AK, who runs this app"]);
    process.env.WF_OWNER_NAME = "   ";
    expect(ownerName()).toBe("AK");
    process.env.WF_OWNER_NAME = `Zed\n${"x".repeat(60)}`;
    expect(ownerName()).toBe(`Zed${"x".repeat(37)}`);
    process.env.WF_OWNER_NAME = "Ravi";
    expect(SAY.forwarded).toBe("Your message is now with Ravi.");
  });

  it("is escaped on a page", () => {
    process.env.WF_OWNER_NAME = `<b>"$&`;
    const me = { userId: "u", company: "c", companyName: "C", email: "a@c.example", name: "A", isAdmin: false, csrf: "t", departments: [] };
    const reply = { id: 1, at: "2026-01-01T00:00:00Z", kind: "help_news", security: false, text: "The maker of the app replied.", department: null };
    // ADR-0075: an ordinary notice is read on Home and on What's new, not above every page.
    const page = signedIn(me, "Home", newForYou([reply]), [reply], null, "", { unread: 0, outage: "down" }) + String(newsPage(me, { new: [reply], read: [] }));
    expect(page).toContain("From &lt;b&gt;&quot;$&amp;: down");
    expect(page).toContain("&lt;b&gt;&quot;$&amp; replied.");
    expect(page).not.toContain("<b>");
  });

  it("goes in only at the start of a stored sentence, never into what a person typed", () => {
    expect(namedOwner("The app's owner stopped all agents. Reason: ask the app's owner")).toBe("AK stopped all agents. Reason: ask the app's owner");
    const me = { userId: "u", company: "c", companyName: "C", email: "a@c.example", name: "A", isAdmin: true, csrf: "t", departments: [] };
    const notice = { id: 1, at: "", kind: "owner_reset", security: true, text: "The app's owner made a password reset link.", department: null };
    expect(signedIn(me, "Home", html``, [notice])).toContain("AK, who runs this app, made a password reset link.");
    expect(namedOwner("A company admin stopped them")).toBe("A company admin stopped them");
  });

  it("is used on the Outcome and AI key pages and in why a request waits", () => {
    process.env.WF_OWNER_NAME = "Ravi";
    const me = { userId: "u", company: "c", companyName: "C", email: "a@c.example", name: "A", isAdmin: true, csrf: "t", departments: [] };
    const pages = [
      String(outcomePage(me, { results: [], more: false, departments: [], asks: [], testCompany: true }, {})),
      String(aiKeyPage(me, { set: false }, false)),
      Object.values(why()).join(" "),
    ];
    for (const page of pages) expect(page).not.toMatch(/maker of|owner of the app|app's owner|app&#39;s owner|The owner\b/i);
    expect(pages[0]).toContain("This is a test company of Ravi: Ravi can see its work.");
    expect(why().crashed).toBe("The job stopped three times. Tell Ravi, then ask again.");
  });
});

describe("Home and notices, after the two lines of work were joined", () => {
  const me = { userId: "u", company: "c", companyName: "C", email: "a@c.example", name: "A", isAdmin: false, csrf: "t", departments: [{ slug: "hr", name: "HR" }] };
  it("keeps the drop, my departments, then what waits, and Outcome one step away in the frame", () => {
    const body = homePage(me, {}, null, true);
    const at = ["Drop files", "Your departments", 'href="/d/hr"', "Waiting for you"].map((x) => String(body).indexOf(x));
    expect(at.every((x, i) => x > 0 && (i === 0 || x > at[i - 1]!)), String(at)).toBe(true);
    expect(signedIn(me, "Your desk", body)).toContain('href="/outcome"');
  });
  it("opens a notice about a result in Outcome", () => {
    const n = { id: 1, at: "", kind: "result_new", security: false, text: "A new result.", department: "hr" };
    expect(String(newsPage(me, { new: [{ ...n, at: "2026-01-01T00:00:00Z", place: "hr" }], read: [] }))).toContain('href="/outcome?department&#61;hr"');
  });
});
