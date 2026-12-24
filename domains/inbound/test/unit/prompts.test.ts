import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { carefulAgent } from "../../src/fakes/careful-agent.ts";
import { PROMPT_DIR, PromptRegistry, staticPromptProblems } from "../../src/prompts.ts";
import { AGENTS_DIR, runInboundGolden } from "../../src/runtime.ts";

/** Add-on G: prompt versions are staged on the golden set, promoted by a person, and can be rolled back. */
const now = () => new Date("2026-12-14T05:00:00Z");
const fresh = () => {
  const d = mkdtempSync(join(tmpdir(), "wf-prompts-"));
  const dir = join(d, "responder");
  mkdirSync(dir);
  for (const v of ["v1", "v2"]) writeFileSync(join(dir, `${v}.md`), readFileSync(join(PROMPT_DIR, `${v}.md`), "utf8"));
  writeFileSync(join(dir, "v3.md"), "# Goal\nHelp customers. Cleaning costs ₹999 and we open at 9:00. Call +91 98765 43210.\n");
  return { dir, reg: new PromptRegistry({ statePath: join(d, "state.json"), dir, now }) };
};
const passAll = async () => ({ passRate: 1, failures: [] });

describe("prompt versions", () => {
  it("the shipped prompts are short, goal-based and hold no facts; the agent's instructions are v1", () => {
    for (const v of ["v1", "v2", "v3"]) expect(staticPromptProblems(readFileSync(join(PROMPT_DIR, `${v}.md`), "utf8"))).toEqual([]);
    expect(readFileSync(join(AGENTS_DIR, "instructions/responder.md"), "utf8")).toBe(readFileSync(join(PROMPT_DIR, "v1.md"), "utf8"));
    const bad = staticPromptProblems("Cleaning costs ₹999 and we open at 9:00. Call +91 98765 43210.\nCustomer: hi\nAssistant: hello");
    expect(bad.join(" | ")).toMatch(/Goal/);
    expect(bad.join(" | ")).toMatch(/price|₹/i);
    expect(bad.length).toBeGreaterThanOrEqual(3);
    expect(staticPromptProblems(`# Goal\n${"word ".repeat(201)}`).join()).toMatch(/200/);
  });

  it("staging runs the static checks and the golden set (3 runs); only a passing stage can be promoted", async () => {
    const { reg } = fresh();
    expect(reg.active("smile-dental").version).toBe("v1");
    expect(() => reg.promote("smile-dental", "v2", "owner", "try v2")).toThrow(/staging/);
    const bad = await reg.stage("smile-dental", "v3", passAll);
    expect(bad).toMatchObject({ passed: false, goldenPassRate: null });
    expect(() => reg.promote("smile-dental", "v3", "owner", "x")).toThrow(/staging/);
    const failing = await reg.stage("smile-dental", "v2", async () => ({ passRate: 0.9, failures: ["in-g04"] }));
    expect(failing.passed).toBe(false);
    expect(() => reg.promote("smile-dental", "v2", "owner", "x")).toThrow(/staging/);
    const good = await reg.stage("smile-dental", "v2", async (text) => {
      const g = await runInboundGolden(carefulAgent, now, { prompt: () => ({ version: "v2", text }) });
      return { passRate: g.report.passRate.mean, failures: g.failures };
    });
    expect(good).toMatchObject({ passed: true, goldenPassRate: 1 });
    expect(() => reg.promote("smile-dental", "v2", "", "x")).toThrow(/who and why/);
    reg.promote("smile-dental", "v2", "owner", "shorter goal section");
    expect(reg.active("smile-dental").version).toBe("v2");
    expect(reg.active("chai-corner").version).toBe("v1"); // per client
  });

  it("a prompt edited after staging must be staged again", async () => {
    const { reg, dir } = fresh();
    await reg.stage("smile-dental", "v2", passAll);
    writeFileSync(join(dir, "v2.md"), readFileSync(join(dir, "v2.md"), "utf8") + "\nBe brief.\n");
    expect(() => reg.promote("smile-dental", "v2", "owner", "x")).toThrow(/staging/);
  });

  it("rollback returns to the previous version, keeps the history, and persists", async () => {
    const { reg, dir } = fresh();
    expect(() => reg.rollback("smile-dental", "owner", "nothing to undo")).toThrow(/earlier version/);
    await reg.stage("smile-dental", "v2", passAll);
    reg.promote("smile-dental", "v2", "owner", "try v2");
    expect(reg.rollback("smile-dental", "owner", "more handoffs this week")).toBe("v1");
    expect(reg.active("smile-dental").version).toBe("v1");
    expect(reg.history("smile-dental").map((h) => h.version)).toEqual(["v1", "v2", "v1"]);
    expect(reg.history("smile-dental").at(-1)!.note).toMatch(/rollback/);
    const again = new PromptRegistry({ statePath: join(dir, "../state.json"), dir, now });
    expect(again.active("smile-dental").version).toBe("v1");
    expect(() => again.text("../../etc/passwd")).toThrow(/bad version/);
  });
});
