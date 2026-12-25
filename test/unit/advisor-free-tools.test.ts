import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renderAnswer, type Answer } from "../../domains/diagnosis/src/advisor/answer.ts";
import { advise, type AdvisorDeps } from "../../domains/diagnosis/src/advisor/run.ts";
import { readLibrary } from "../../domains/diagnosis/src/advisor/tables.ts";
import { advisorState, advisorTools, projectList } from "../../domains/diagnosis/src/advisor/tools.ts";
import { advisorJson, ADVISOR_INSTRUCTIONS } from "../../domains/diagnosis/agents/build-advisor.ts";
import { BENCH_TOOLS } from "../../apps/bench/meter.ts";
import type { Project } from "../../src/agents/projects.ts";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { MemorySpend } from "../../src/quality/spend.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink } from "../../src/tools/gateway.ts";
import type { ToolContext } from "../../src/tools/types.ts";
import { prose, resultPage } from "../../src/workspace/outcome-pages.ts";
import type { Me, Result } from "../../src/workspace/store.ts";

/** The agent suggests from the checked list and from nowhere else (ADR-0072). The entries are made up. */
const project = (id: string, department: string, over: Partial<Project> = {}): Project => ({
  id, department, name: id, need: "Count the stock in one place", what: "Keeps a list of what is in stock.", repo: `https://github.com/made-up/${id}`, site: `https://${id}.example.org`,
  licence: "MIT", setup: "easy", careful: "Somebody has to keep it up to date.", checked: "2026-12-01", sources: ["https://example.org/a", "https://example.org/b"], ...over,
});
const LIST: Project[] = [
  project("shelfbook", "inventory", { need: "Know what is on the shelf", what: "A stock list." }),
  project("barcoder", "inventory", { need: "Print labels", what: "Makes labels for stock.", licence: "BUSL-1.1", setup: "developer" }),
  project("vaultie", "it", { need: "Keep passwords safe", what: "A place for passwords.", setup: "it_person" }),
  project("notebook", "general", { need: "Write things down for the team", what: "Pages for notes, also about stock." }),
  project("gone", "inventory", { off: true }),
];

const ctx = { identity: { projectId: "p" } } as ToolContext;
const toolOf = (projects: readonly Project[] | null | undefined, listed: string[] = []) => advisorTools(advisorState("p", readLibrary([])), readLibrary([]), [], { projects, listed }).find((t) => t.name === "free_tools")!;
const call = async (i: { department: string | null; words: string | null }, projects: readonly Project[] | null = LIST) => (await toolOf(projects).execute(i as never, ctx)) as { projects?: Array<Record<string, string>>; refused?: string };
const names = async (department: string | null, words: string | null) => (await call({ department, words })).projects!.map((p) => p.name);

describe("free_tools", () => {
  it("gives the department's and the general ones, best match first, and none that is switched off", async () => {
    expect(await names("inventory", null)).toEqual(["shelfbook", "barcoder", "notebook"]);
    expect(await names(null, null)).toEqual(["shelfbook", "barcoder", "vaultie", "notebook"]);
    expect(await names(null, "labels for our stock")).toEqual(["barcoder", "shelfbook", "notebook"]);
    expect(await names("it", "passwords")).toEqual(["vaultie"]);
    expect(await names(null, "payroll")).toEqual([]);
    expect(await names(null, "a free tool")).toHaveLength(4);
  });
  it("says licence and set-up in plain words, gives at most eight, and nothing else", async () => {
    const [p] = (await call({ department: "inventory", words: "labels" })).projects!;
    expect(p).toEqual({ name: "barcoder", need: "Print labels", what: "Makes labels for stock.", site: "https://barcoder.example.org", licence: "free with conditions: read them first", setup: "a developer: it needs building work", careful: "Somebody has to keep it up to date.", checked: "2026-12-01" });
    expect((await call({ department: "it", words: null })).projects![0]).toMatchObject({ licence: "free to use", setup: "an IT person: it needs a server" });
    const many = Array.from({ length: 20 }, (_, i) => project(`thing-${i}`, "inventory"));
    expect((await call({ department: null, words: null }, many)).projects).toHaveLength(8);
  });
  it("is read-only, trusted and strict about what it is asked", () => {
    const t = toolOf(LIST);
    expect(t).toMatchObject({ sideEffects: "none", outputTrust: "trusted" });
    expect(t.inputSchema.safeParse({ department: "cooking", words: null }).success).toBe(false);
    expect(t.inputSchema.safeParse({ department: null, words: null, site: "x" }).success).toBe(false);
  });
  it("a broken list does not break the agent: the tool says it cannot be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wf-free-"));
    writeFileSync(join(dir, "it.json"), "{");
    expect(projectList(dir)).toBeNull();
    expect(await call({ department: null, words: null }, null)).toEqual({ refused: "the list of free tools cannot be read" });
  });
  it("is in the advisor's definition, with its rules, and the bench offers it", () => {
    expect(advisorJson().tools).toContain("free_tools");
    expect(advisorJson().version).toBe(10);
    expect(ADVISOR_INSTRUCTIONS).toContain("free_tools");
    expect(ADVISOR_INSTRUCTIONS).toContain("at most three");
    expect(BENCH_TOOLS.has("free_tools")).toBe(true);
    expect(BENCH_TOOLS.has("prepare_change")).toBe(true);
  });
});

const line = (text: string) => ({ text, cites: [], suggestion: false });
const answer = (text: string, over: Partial<Answer> = {}): Answer => ({ kind: "delivered", title: "Answer", short: { answer: line(text), actions: [] }, sections: [], question: null, missing: [], ...over });
const files = [
  { name: "stock.csv", data: Buffer.from("Product,Supplier site\nKurta,https://supplier.example.net/catalogue\n") },
  { name: "about.txt", data: Buffer.from("Our shop is at www.ourshop.in. Write to owner@mailhost.com.") },
];
const lib = readLibrary(files);
const check = (a: Answer, listed: string[] = [], request = "Is there a tool?") => renderAnswer(a, advisorState("p", lib), lib, request, { rules: [], known: [], listed }).problems;
const refused = (address: string) => `the address ${address} is not from the files or the checked list`;

describe("an address in an answer", () => {
  it("is refused when it is in neither the files, the request nor the list", () => {
    for (const a of ["https://madeup.example.com/x", "http://madeup.org", "www.madeup.org", "madeup.com/pricing", "madeup.io", "github.com/made-up/thing"])
      expect(check(answer(`Look at ${a}.`))).toEqual([refused(a)]);
  });
  it("is found in every part of an answer", () => {
    const bad = "See madeup.com.";
    for (const over of [{ title: bad }, { short: { answer: line("Fine."), actions: [line(bad)] } }, { sections: [{ heading: bad, lines: [], table: null }] }, { sections: [{ heading: "A", lines: [line(bad)], table: null }] },
      { sections: [{ heading: "A", lines: [], table: { columns: ["Where"], rows: [[{ text: "madeup.com", resultId: null, key: null }]] } }] }, { question: bad }, { missing: [bad] }] as Partial<Answer>[])
      expect(check(answer("Fine.", over))).toEqual([refused("madeup.com")]);
  });
  it("passes when the files, the request or the checked list hold it", () => {
    expect(check(answer("The supplier is at https://supplier.example.net/catalogue, on supplier.example.net."))).toEqual([]);
    expect(check(answer("Your site ourshop.in (https://www.ourshop.in/) works."))).toEqual([]);
    expect(check(answer("Look at https://asked.example.com/page."), [], "What is https://asked.example.com/page?")).toEqual([]);
    expect(check(answer("Try Shelfbook: https://shelfbook.example.org."), ["https://shelfbook.example.org"])).toEqual([]);
    expect(check(answer("Try shelfbook.example.org."), ["https://shelfbook.example.org"])).toEqual([]);
  });
  it("is not let through by a likeness", () => {
    const listed = ["https://shelfbook.example.org"];
    expect(check(answer("See https://shelfbook.example.org.evil.com now."), listed)).toEqual([refused("https://shelfbook.example.org.evil.com")]);
    expect(check(answer("See https://shelfbook.example.org/download now."), listed)).toEqual([refused("https://shelfbook.example.org/download")]);
    expect(check(answer("See mailhost.com now."))).toEqual([refused("mailhost.com")]);
  });
  it("is not seen in file names, amounts, short forms or email addresses", () => {
    expect(check(answer("Open stock.csv and report.final.xlsx, e.g. today, i.e. the U.S. list.Then stop.In short, ask owner@mailhost.com and/or node.js."))).toEqual([]);
    expect(check(answer("Rs. and No.of items; see about.txt and photos/day.jpg."))).toEqual([]);
  });
});

describe("a run of the agent", () => {
  const deps = (b: FakeBehavior): AdvisorDeps => ({ project: "p", company: "Made-up Co", prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(), provider: () => new FakeAgentProvider(b), projects: LIST });
  const go = (text: string, ask: boolean) => advise(deps((t) => {
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (ask && t.turn === 0) return { call: [{ name: "free_tools", input: { department: "inventory", words: null } }] };
    return { submit: answer(text) as never };
  }), { request: "Is there a free tool for stock?", today: "2026-12-24", files: [], role: "You look after stock." });
  it("may give an address its own free_tools call returned", async () => {
    const out = await go("Try shelfbook at https://shelfbook.example.org.", true);
    expect(out).toMatchObject({ status: "delivered", problems: [], rounds: 1 });
  });
  it("may not give the same address from memory", async () => {
    const out = await go("Try shelfbook at https://shelfbook.example.org.", false);
    expect(out).toMatchObject({ problems: [refused("https://shelfbook.example.org")], rounds: 3 });
  });
});

describe("links on the answer page", () => {
  const sites = new Set(["https://shelfbook.example.org"]);
  const link = '<a href="https://shelfbook.example.org" rel="noopener noreferrer">https://shelfbook.example.org</a>';
  it("only a listed address becomes a link; the rest stays words", () => {
    const page = String(prose("See (https://shelfbook.example.org).\n- https://other.example.org\n- https://shelfbook.example.org/more\n- https://shelfbook.example.org.evil.com\n\n| Tool | Where |\n| Shelfbook | https://shelfbook.example.org |", sites));
    expect(page.split(link)).toHaveLength(3);
    expect(page.match(/<a /g)).toHaveLength(2);
    expect(page).toContain("<p>See (" + link + ").</p>");
    expect(String(prose("See https://shelfbook.example.org."))).not.toContain("<a ");
  });
  it("cannot be used to put anything into the page", () => {
    const page = String(prose('<a href="https://evil.example">x</a> https://shelfbook.example.org"><script>alert(1)</script> javascript:alert(1)', sites));
    expect(page).not.toContain("<script");
    expect(page).not.toContain('<a href="https://evil');
    expect(page).not.toContain('href="javascript');
    expect(page.match(/<a /g)).toHaveLength(1);
    expect(page).toContain(link + "&quot;&gt;&lt;script&gt;");
  });
  it("links the answer, the next step and the sections of a result", () => {
    const at = "2026-12-24T05:00:00Z", text = "Look at https://shelfbook.example.org";
    const r = { id: "r", department: "inventory", departmentName: "Inventory", kind: "report", title: "T", answer: `${text} first.`, saving: "-", nextStep: `${text} next.`, status: "new", madeAt: at, arrivedAt: at, agent: "Agent", level: "entry", sources: [], sections: [{ heading: "More", text: `- ${text}` }], history: [], receipt: 1 } as unknown as Result;
    const me = { name: "Sam", csrf: "c", isAdmin: false, departments: [] } as unknown as Me;
    expect(String(resultPage(me, r, false, undefined, undefined, undefined, undefined, sites)).split(link)).toHaveLength(4);
    expect(String(resultPage(me, r, false))).not.toContain('rel="noopener');
  });
});

describe("names that look like numbers", () => {
  const programs = ["https://n8n.io", "n8n", "https://twenty.com", "Twenty"];
  const say = (text: string, over: Partial<Answer> = {}, p: string[] = programs) => {
    const line = (t: string) => ({ text: t, cites: [], suggestion: false });
    const a = { kind: "delivered", title: "Two programs that could help", short: { answer: line(text), actions: [] }, sections: [], question: null, missing: [], ...over } as Answer;
    return renderAnswer(a, advisorState("p", lib), lib, "Is there a tool?", { rules: [], known: [], listed: p, programs: p }).problems;
  };
  it("a program's name from the checked list is a name, everywhere in the answer", () => {
    expect(say("Look at n8n (https://n8n.io) or Twenty (https://twenty.com). Twenty is for customers, n8n joins tools.")).toEqual([]);
    expect(say("See below.", { title: "n8n or Twenty", sections: [{ heading: "Twenty", lines: [], table: { columns: ["Program", "For"], rows: [[{ text: "n8n", resultId: null, key: null }, { text: "joining tools", resultId: null, key: null }], [{ text: "Twenty", resultId: null, key: null }, { text: "customers", resultId: null, key: null }]] } }] })).toEqual([]);
  });
  it("and nothing else gets through with it", () => {
    for (const bad of ["Twenty orders were late.", "You sold twenty.", "n8n saves 8 hours.", "It costs 20.", "Use n9n instead.", "Twenty customers left, says n8n."]) expect(say(bad), bad).not.toEqual([]);
    expect(say("Look at n8n.", {}, [])).not.toEqual([]); // not from the list in this run
  });
  it("well-known sites are not invented addresses; one with a path still has to come from somewhere", () => {
    expect(say("Sales on Amazon.in fell. Check it on gst.gov.in.")).toEqual([]);
    expect(say("Open gst.gov.in/refunds/new.")).not.toEqual([]);
  });
});

it("when no word fits, the department's list comes back, said as such", async () => {
  const r = (await call({ department: "it", words: "payroll" })) as { projects: Array<{ name: string }>; note?: string };
  expect(r.projects.map((p) => p.name)).toEqual(["vaultie", "notebook"]);
  expect(r.note).toContain("None fits your words");
});
