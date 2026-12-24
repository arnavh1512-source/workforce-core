import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadProjects, stale, suggestable } from "../../src/agents/projects.ts";
import { TOWN_ORDER } from "../../src/workspace/look/art.ts";

/** The checked list of free tools (ADR-0072). Made-up entries; only one test reads the real files. */
const entry = (id: string, over: object = {}) => ({
  id, name: id, need: "Count the stock in one place", what: "Keeps a list of what is in stock and what runs low.",
  repo: `https://github.com/made-up/${id}`, site: `https://${id}.example.org`, licence: "MIT", setup: "easy", careful: "Somebody has to keep it up to date.",
  checked: "2026-12-01", sources: ["https://example.org/licence", "https://example.org/releases"], ...over,
});
const folder = (files: Record<string, unknown>) => {
  const dir = mkdtempSync(join(tmpdir(), "wf-projects-"));
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  return dir;
};
const run = (dir: string) => {
  try {
    return { code: 0, out: execFileSync(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, "../../src/cli/projects-check.ts"), dir], { encoding: "utf8", stdio: "pipe" }) };
  } catch (err) {
    const e = err as { status: number; stdout: string; stderr: string };
    return { code: e.status, out: e.stdout + e.stderr };
  }
};

describe("the list of free tools", () => {
  it("reads one file per department, leaves out what is switched off, and names what is due", () => {
    const all = loadProjects(folder({ "inventory.json": [entry("fresh-one"), entry("old-one", { checked: "2024-01-01" }), entry("off-one", { checked: "2024-01-01", off: true })] }));
    expect(all.map((p) => [p.department, p.id])).toContainEqual(["inventory", "fresh-one"]);
    expect(suggestable(all).map((p) => p.id)).toEqual(["fresh-one", "old-one"]);
    expect(stale(all, "2026-12-24")).toEqual(["inventory/old-one"]);
  });
  it("refuses a broken file and an unknown department", () => {
    expect(() => loadProjects(folder({ "inventory.json": "{" }))).toThrow(/not JSON/);
    expect(() => loadProjects(folder({ "cooking.json": [entry("one-thing")] }))).toThrow(/no such department/);
    expect(() => loadProjects(folder({ "inventory.json": [entry("one-thing", { site: "http://example.org" })] }))).toThrow(/site/);
  });
  it("pnpm projects:check says what is due, and fails if anything is", () => {
    const good = run(folder({ "it.json": [entry("fresh-one", { checked: new Date().toISOString().slice(0, 10) })] }));
    expect(good).toMatchObject({ code: 0 });
    expect(good.out).toContain("Nothing is due");
    const due = run(folder({ "it.json": [entry("old-one", { checked: "2020-01-01" })] }));
    expect(due.code).toBe(1);
    expect(due.out).toContain("it/old-one");
    const broken = run(folder({ "it.json": "{" }));
    expect(broken.code).toBe(1);
    expect(broken.out).toContain("open-source/it.json: not JSON");
  });
  it("the real files load, none is overdue, and every department of the town has one", () => {
    const all = loadProjects();
    expect(stale(all, new Date().toISOString().slice(0, 10))).toEqual([]);
    expect(TOWN_ORDER.filter((d) => !suggestable(all).some((p) => p.department === d))).toEqual([]);
  });
});
