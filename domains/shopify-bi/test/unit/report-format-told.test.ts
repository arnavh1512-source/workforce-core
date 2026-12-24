import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Claim, Report } from "../../src/report/schema.ts";

/**
 * First real run (docs/first-runs.md, step 2): the figures were right and every
 * check failed, because the agent was never told which words the format takes.
 * Whatever the checks demand, each agent that writes a report must be told.
 */
const told = (name: string) => readFileSync(new URL(`../../agents/instructions/${name}.md`, import.meta.url), "utf8");

describe.each(["report-agent", "alert-agent", "review-pack-agent"])("%s is told the report format", (name) => {
  const text = told(name);
  it("names every report type and unit the schema takes", () => {
    for (const word of [...Report.shape.type.options, ...Claim.shape.unit.options]) expect(text, word).toContain(`\`${word}\``);
  });
  it("names every field of a report and of a claim", () => {
    for (const field of [...Object.keys(Report.shape), ...Object.keys(Claim.shape)]) expect(text, field).toContain(`\`${field}\``);
  });
  it("says where the citation goes, how dates look and that an unavailable figure has no claim", () => {
    expect(text).toContain("directly after the `display` text");
    expect(text).toContain("YYYY-MM-DD");
    expect(text).toContain("gets no claim");
  });
  it("gives a right example that the citation rule accepts", () => {
    const [, display, id] = /Right: "Orders: (\d+) \[(n\d+)\]/.exec(text)!;
    expect(`Orders: ${display} [${id}]`).toMatch(/\d \[n\d+\]$/);
  });
});
