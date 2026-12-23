import { afterEach, describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { namedOwner, ownerName, ownerWhoRuns } from "../../src/console/owner-name.ts";
import { SAY } from "../../src/help/agent.ts";
import { signedIn } from "../../src/workspace/pages.ts";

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
    const page = signedIn(me, "Home", html``, [{ id: 1, at: "", kind: "help_news", security: false, text: "The maker of the app replied.", department: null }], null, "", { unread: 0, outage: "down" });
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
});
