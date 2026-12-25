import { describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { layout } from "../../src/console/frame.ts";
import { CONSOLE_CSS } from "../../src/console/look/assets.ts";
import { sendPage } from "../../src/workspace/courier-pages.ts";
import { feedbackPage } from "../../src/workspace/feedback-pages.ts";
import { filePage } from "../../src/workspace/file-pages.ts";
import { requestPage } from "../../src/workspace/maker-pages.ts";
import { changesPage, loginPage, peoplePage, signedIn } from "../../src/workspace/pages.ts";
import { departmentName } from "../../src/maker/console.ts";
import { topicsFor } from "../../src/workspace/guide-topics.ts";
import type { AgentRequest, Change, Me } from "../../src/workspace/store.ts";

/** Small faults found by using the two sites (basics check, 2026-12-23). */
const me: Me = { userId: "u", company: "made-co", companyName: "Made Co", email: "a@made.example", name: "Asha", isAdmin: false, csrf: "t", departments: [{ slug: "sales", name: "Sales" }, { slug: "hr", name: "HR" }] };

describe("layout", () => {
  it("the account button stays inside the top bar, and wide tables scroll on a phone", () => {
    // The account button is in the directory, and in the phone's menu.
    const page = layout("x", html``, { user: "operator" });
    expect(page).toMatch(/<header class="rail">[\s\S]*<button>Log out operator<\/button><\/form><\/header>/);
    expect(page).toMatch(/<div class="sheet">[\s\S]*<button>Log out operator<\/button>/);
    expect(CONSOLE_CSS).toMatch(/@media \(max-width: 47\.5rem\) \{[\s\S]*table \{ display: block; overflow-x: auto; \}/);
  });
});

describe("one name for leaving", () => {
  it("the company site says Sign out; the console keeps Log out", () => {
    expect(signedIn(me, "Home", html``)).toContain("<button>Sign out</button>");
    expect(layout("x", html``, { user: "operator" })).toContain("<button>Log out operator</button>");
  });
});

describe("choosing a department", () => {
  const empty = /<select name="(to|department)" required><option value="">Choose a department<\/option>/g;
  it("the Courier does not pick a department by itself", () => {
    expect(String(sendPage(me, me.departments[0]!, [me.departments[1]!], [{ id: "f", name: "a.txt" } as never], null)).match(empty)).toHaveLength(2);
  });
  it("moving a file does not either", () => {
    expect(String(filePage(me, { id: "f", name: "a.txt", kind: "txt", size: 1, addedBy: "Asha", addedAt: "2026-01-01T00:00:00Z", department: "sales", state: "active" } as never, html``)).match(empty)).toHaveLength(1);
  });
});

describe("forgotten password", () => {
  it("is answered on the sign-in page, with and without passkeys", () => {
    for (const passkeys of [false, true]) expect(String(loginPage("t", undefined, passkeys))).toContain("Forgot your password? Ask your company admin for a reset link.");
  });
});

describe("Changes", () => {
  it("says AK, never the operator, and shows nothing before an invite", () => {
    const at = "2026-01-01T00:00:00Z";
    const rows: Change[] = [
      { id: 1, at, by: null, action: "agents_stopped", target: null, before: null, after: { reason: "made up" }, undoable: false, undoneBy: null, undoes: null },
      { id: 2, at, by: "Asha", action: "invited", target: "Ivan", before: { status: "disabled" }, after: { status: "invited" }, undoable: true, undoneBy: null, undoes: null },
    ];
    const page = String(changesPage(me, rows));
    expect(page).toContain('<td data-label="Who">AK</td>');
    expect(page).not.toContain("operator");
    expect(page).not.toContain("disabled");
  });
});

describe("feedback topics", () => {
  it("lists only what is there", () => {
    const page = String(feedbackPage(me, [], null));
    expect(page).toContain("File Sorter (agent)");
    expect(page).not.toMatch(/Competitor Analyst|Marketing/);
  });
});

const request = (more: object): AgentRequest => ({ id: "r", name: "Helper", stage: "live", state: "confirmed", spec: {}, rights: { readFiles: [], readList: false, writeDrafts: false, courierSend: false, suggestFiling: false, askQuestions: false }, departments: ["sales"], outside: [], quote: null, agent: null, ...more }) as unknown as AgentRequest;

describe("a made agent", () => {
  it("shown as live also says it cannot do real work yet", () => {
    const access = { permissions: ["drafts:write"], tools: [], proposes: ["draft"] };
    const agent = { id: "a", state: "live", version: 1, department: "sales", switchedOn: "2026-01-01", previous: null, suggestUntil: null, live: access, latest: { version: 1, access } };
    expect(String(requestPage(me, me.departments, request({ agent })))).toContain("A made agent cannot do real work yet");
  });
});

describe("a waived fee", () => {
  const quote = { id: "q", version: 1, state: "accepted", size: "simple", setupPaise: 100000, monthlyPaise: 100000, extras: [], duePaise: 100000, paid: true, waived: true, aiUsdMonth: 0, delivery: "two weeks", included: "a", notIncluded: "b", validUntil: null, reference: "AQ" };
  it("shows nothing to pay", () => {
    expect(String(requestPage(me, me.departments, request({ quote })))).toContain("\u20b90.00 (the setup fee was waived)");
  });
});

describe("the owner's words for a request", () => {
  it("names departments", () => {
    expect(["hr", "it", "legal", "front_desk", "sales"].map(departmentName)).toEqual(["HR", "IT", "Legal/Compliance", "Front desk", "Sales"]);
  });
});

describe("People", () => {
  it("is one line per person; the departments and actions are behind Edit", () => {
    const page = String(peoplePage({ ...me, isAdmin: true }, [{ id: "p1", name: "Ivan", email: "ivan@made.example", status: "active", isAdmin: false, departments: ["sales", "hr"] } as never]));
    const line = page.slice(page.indexOf('<details class="person">'), page.indexOf("</summary>", page.indexOf('<details class="person">')));
    for (const part of ["<bdi>Ivan</bdi>", "ivan@made.example", "Sales</span>", "HR</span>", ">active</span>"]) expect(line, part).toContain(part);
    const folded = page.slice(page.indexOf("</summary>"), page.indexOf("</details>"));
    for (const action of ["departments", "rename", "admin", "disable", "link"]) expect(folded).toContain(`action="/people/p1/${action}"`);
    expect(page.slice(0, page.indexOf("</summary>"))).not.toContain("<button>Disable");
  });
});

describe("the Guide matches whole words", () => {
  it("does not find add inside address; a plural still counts", () => {
    expect(topicsFor("what is our address", false)).toEqual([]);
    expect(topicsFor("where are my files", false).map((t) => t.id)).toContain("find");
  });
});
