import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { currentOf, layout, wayBack } from "../../src/console/frame.ts";
import { greeting, homeBody, needsYou } from "../../src/console/home.ts";
import { CONSOLE_CSS, CONSOLE_FONTS } from "../../src/console/look/assets.ts";
import { addForm, companyCards, DEPARTMENT_NAMES, EMPTY_FORM, lastUsedWords, workBar, type CompanyWork, type Overview } from "../../src/workspace/owner-companies.ts";
import { companyList, companyNeeds, homePart, sumWork, workSummary } from "../../src/workspace/owner-home.ts";
import { weekChart } from "../../src/workspace/week-chart.ts";

/** The owner's console (docs/design-console.md): inside the console's policy, readable, and honest with no, one and many companies. */
const NOW = Date.parse("2026-12-25T06:00:00Z");
const company = (i: number, o: Partial<Overview> = {}): Overview => ({
  id: `co-${i}`, name: `Company ${i}`, createdAt: "2026-12-01T00:00:00Z", disabled: false, test: false, active: 2, admins: 1, departments: ["Sales", "HR"],
  work: { asked: 5, finished: 4, failed: 1, waiting: 0 }, lastUsed: "2026-12-25T01:00:00Z", aiKey: "working", percent: 1, help: 0, feedback: 0, ...o,
});
const many = (n: number) => Array.from({ length: n }, (_, i) => company(i));
const safe = (text: string) => {
  expect(text).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|data:/i);
  expect(text).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\/|url\((?!#|\/static\/)/i);
};
const HOSTILE = `<img src=x onerror=alert(1)>"'`;

const work: CompanyWork = {
  departments: [{ slug: "sales", name: "Sales", on: true, asked: 3, finished: 2, failed: 1, waiting: 0, reasons: {}, averageSeconds: null, accepted: 2, changed: 0, notRight: 0, regular: 0, goalsOpen: 0, goalsDone: 0, filesAsked: 0, filesAskedOfIt: 0 }],
  weeks: [{ week: "2026-12-21", asked: 2, finished: 1, failed: 1 }, { week: "2026-12-14", asked: 1, finished: 1, failed: 0 }],
};

describe("the home, with no, one and many companies", () => {
  it.each([0, 1, 4, 12, 60])("draws %i companies inside the policy", (n) => {
    const all = many(n);
    const part = homePart(all, all.map(() => work), NOW);
    const page = String(homeBody({ waiting: [], parts: [part], notes: html``, own: html`` }));
    safe(page);
    expect((page.match(/<li class="h-/g) ?? []).length).toBe(n);
    expect(page.includes("No company yet.")).toBe(n === 0);
    expect(page.includes('action="/companies" class="search"')).toBe(n > 10);
    expect(page.includes("Nothing waits for you.")).toBe(true);
    if (n) expect(page).toContain(`${5 * n} requests asked, ${4 * n} finished, ${n} failed. ${2 * n} results accepted.`);
    safe(String(companyCards(all, "")));
  });

  it("says who needs the owner, each in a sentence with one link, the worst first", () => {
    const all = [company(1, { aiKey: "not_working" }), company(2, { admins: 0, aiKey: null }), company(3), company(4, { disabled: true, admins: 0 })];
    expect(companyNeeds(all, NOW)).toEqual([
      { href: "/companies/co-2", text: "Company 2: no admin yet." },
      { href: "/companies/co-1", text: "Company 1: AI key not working." },
    ]);
    const folded = String(needsYou(many(9).map((c) => ({ href: `/companies/${c.id}`, text: c.name }))));
    expect(folded).toContain("<summary>3 more</summary>");
    expect((folded.match(/<li>/g) ?? []).length).toBe(9);
  });

  it("escapes names with markup everywhere it draws them", () => {
    const all = [company(1, { name: HOSTILE, admins: 0, departments: [HOSTILE] })];
    for (const text of [String(companyList(all, NOW)), String(companyCards(all, HOSTILE)), String(companyCards(all, "")), String(needsYou(companyNeeds(all, NOW))), layout(HOSTILE, html``, { user: HOSTILE })]) {
      expect(text).not.toContain("<img");
      safe(text.replaceAll(/&[^;]+;/g, ""));
    }
  });

  it("words and sums", () => {
    expect([lastUsedWords(null, NOW), lastUsedWords("2026-12-25T01:00:00Z", NOW), lastUsedWords("2026-12-24T12:00:00Z", NOW), lastUsedWords("2026-12-02T01:00:00Z", NOW)])
      .toEqual(["Never used", "Last used today", "Last used yesterday", "Last used 23 days ago"]);
    expect([greeting("AK", new Date("2026-12-25T03:00:00Z")), greeting("AK", new Date("2026-12-25T08:00:00Z")), greeting("AK", new Date("2026-12-25T13:00:00Z"))])
      .toEqual(["Good morning, AK", "Good afternoon, AK", "Good evening, AK"]);
    expect(sumWork([work, work])).toEqual({ accepted: 4, weeks: [{ week: "2026-12-14", asked: 2, finished: 2, failed: 0 }, { week: "2026-12-21", asked: 4, finished: 2, failed: 2 }] });
    expect(String(workSummary([company(1, { work: { asked: 0, finished: 0, failed: 0, waiting: 0 } })], [{ departments: [], weeks: [] }]))).toContain("Nothing was asked in the last 30 days.");
    expect(String(workBar({ asked: 0, finished: 0, failed: 0 }))).toBe("");
  });

  it("draws the weeks oldest first, striped for failed, with the numbers in a table too", () => {
    const chart = String(weekChart(work.weeks));
    safe(chart);
    expect(chart.indexOf("14 Dec")).toBeLessThan(chart.indexOf("21 Dec"));
    expect(chart).toContain('<pattern id="hatch"');
    expect(chart).toContain("Failed (striped)");
    expect(chart).toMatch(/<div class="sr"><table[\s\S]*2026-12-21/);
    expect(String(weekChart([{ week: "2026-12-21", asked: 0, finished: 0, failed: 0 }]))).not.toContain("<svg");
  });
});

describe("the form that adds a company", () => {
  it("is three steps, keeps its fields, and marks what is suggested", () => {
    const form = String(addForm("t", { ...EMPTY_FORM, kind: "pharma_supply" }, true));
    safe(form);
    for (const name of ["_csrf", "name", "id", "kind", "suggest", "admin_name", "admin_email", "test"]) expect(form).toContain(`name="${name}"`);
    expect((form.match(/class="step"/g) ?? []).length).toBe(3);
    expect((form.match(/name="department"/g) ?? []).length).toBe(DEPARTMENT_NAMES.length);
    expect(form).toContain("<em>Suggested</em>");
    expect(form).toContain('class="add open"');
    expect(String(addForm("t", EMPTY_FORM))).not.toContain("<em>Suggested</em>");
  });
});

describe("the frame", () => {
  const nav = [["/", "Home"], ["/companies", "Companies"], ["/help", "Help messages"], ["/owner", "Feedback"]] as const;
  const more = [["/runs", "Runs"], ["/owner/worth", "Proof"]] as const;
  const page = (path: string) => layout("Title", html``, { user: "owner", nav, more, path, badges: { "/help": 2 } });

  it("marks the current page, counts what waits, and gives a way back", () => {
    const all = [...nav, ...more];
    expect([currentOf("/", all), currentOf("/simple", all), currentOf("/companies/acme", all), currentOf("/owner/worth", all), currentOf("/nowhere", all)]).toEqual(["/", "/", "/companies", "/owner/worth", ""]);
    expect(wayBack("/", all)).toEqual([]);
    expect(wayBack("/simple", all)).toEqual([]);
    expect(wayBack("/companies/acme/reset-link", all).map((a) => a.href)).toEqual(["/", "/companies"]);
    expect(wayBack("/devices/add-start", all).map((a) => a.href)).toEqual(["/"]);
    const companies = page("/companies/acme");
    expect(companies).toContain('<a href="/companies" aria-current="page">');
    expect(companies).toContain('<b>2<span class="sr"> waiting</span></b>');
    expect(companies).toContain(">Back to home</a>");
    expect(page("/runs")).toContain("<details open><summary>More</summary>");
    safe(companies);
  });

  it("is a plain card when nobody is signed in, with the little street only on the sign-in page", () => {
    const signIn = layout("Log in", html``, { welcome: true });
    expect(signIn).toContain("little-street");
    expect(layout("Error", html``)).not.toContain("little-street");
    expect(signIn).not.toContain("<nav");
    safe(signIn);
  });
});

/** Every text colour that may sit on every background it is used on. */
const PAIRS: Array<[string, string]> = [
  ...["ink", "soft", "link"].flatMap((fg) => ["ground", "paper", "well"].map((bg): [string, string] => [fg, bg])),
  ["ink", "well-hover"], ["soft", "well-hover"], ["ink", "field"], ["soft", "field"], ["on-ink", "ink"], ["on-ink", "ink-hover"],
  ["on-ink", "go"], ["on-ink", "go-hover"], ["on-ink", "danger"], ["on-ink", "danger-hover"], ["ink", "go-soft"],
  ["ok", "ok-soft"], ["ok", "paper"], ["wait", "wait-soft"], ["wait", "paper"], ["danger", "danger-soft"], ["danger", "paper"], ["info", "info-soft"],
  ["ink", "ok-soft"], ["ink", "wait-soft"], ["ink", "danger-soft"], ["ink", "info-soft"], ["link", "ok-soft"], ["link", "wait-soft"], ["soft", "danger-soft"],
];
const lum = (s: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
const vars = (block: string) => Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [m[1]!, m[2]!]));

describe("the console's stylesheet", () => {
  const root = vars(CONSOLE_CSS.match(/\n:root\s*\{([^}]*)\}/)![1]!);

  it("asks for nothing from outside: only the company site's typefaces, which are there", () => {
    expect(CONSOLE_CSS).not.toMatch(/@import|\/\/[a-z0-9]|https?:/i);
    const urls = [...CONSOLE_CSS.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]!).filter((u) => u !== "#hatch");
    expect([...new Set(urls)].sort()).toEqual(CONSOLE_FONTS.map((f) => `/static/fonts/${f}`).sort());
    for (const f of CONSOLE_FONTS) expect(existsSync(new URL(`../../src/workspace/look/fonts/${f}`, import.meta.url)), f).toBe(true);
  });

  it("keeps every named text pair at 4.5:1 or more", () => {
    for (const [fg, bg] of PAIRS) {
      expect(root[fg], fg).toBeDefined();
      expect(root[bg], bg).toBeDefined();
      expect(ratio(root[fg]!, root[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
    // The white drawing on each coloured mark in the menu (a graphic: 3:1).
    const marks = [...CONSOLE_CSS.matchAll(/\.m-[a-z]+ \{ background: (#[0-9a-f]{6})/g)].map((m) => m[1]!);
    expect(marks).toHaveLength(7);
    for (const m of marks) expect(ratio("#ffffff", m), m).toBeGreaterThanOrEqual(3);
  });

  it.each(DEPARTMENT_NAMES.map(([slug]) => slug).concat("other"))("gives %s a colour that reads on its tint, on paper and on the ground", (slug) => {
    const d = vars(CONSOLE_CSS.match(new RegExp(`\\.d-${slug} \\{([^}]*)\\}`))![1]!);
    for (const bg of [d["d-soft"]!, root.paper!, root.ground!]) expect(ratio(d["d-ink"]!, bg)).toBeGreaterThanOrEqual(4.5);
    for (const fg of [root.ink!, root.soft!]) expect(ratio(fg, d["d-soft"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("has large enough targets, a visible focus and respect for reduced motion", () => {
    expect(CONSOLE_CSS).toContain("min-height: 44px");
    expect(CONSOLE_CSS).toContain(":focus-visible { outline: 3px solid");
    expect(CONSOLE_CSS).toContain("@media (prefers-reduced-motion: reduce)");
    expect(CONSOLE_CSS).not.toMatch(/text-transform:\s*uppercase|backdrop-filter|(?:^|[^-])linear-gradient\((?!45deg)/);
  });
});
