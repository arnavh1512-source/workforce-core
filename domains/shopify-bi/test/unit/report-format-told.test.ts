import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { Claim, Report } from "../../src/report/schema.ts";
import { keyedSecret } from "../../../../src/core/keyed-hash.ts";
import { importOrders } from "../../src/console/csv-import.ts";
import { sourcesFromImports } from "../../src/console/imports.ts";
import { FakeEmail, FakeWhatsApp as BiWhatsApp } from "../../src/fakes/messaging.ts";
import { BiHost, DEFAULT_SETTINGS } from "../../src/host.ts";
import { localizeSources } from "../../src/timezone.ts";
import { reportChecks } from "../../src/verification/report-checks.ts";

const ZONE = "Asia/Kolkata";
const KEY = keyedSecret(createHash("sha256").update("report format").digest("hex"), "test key", "tests only");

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
  it("gives an example claim and sentence that pass every check", async () => {
    // The orders of the first real run, so the example is judged by the checks themselves.
    const csv = "Name,Created at,Total,Payment Method\n#101,2026-12-07 10:00:00,500,COD\n#102,2026-12-09 10:00:00,700,UPI\n#103,2026-12-13 10:00:00,800,UPI\n";
    const orders = { ...importOrders("acme", csv, ZONE, undefined, KEY), fileName: "orders.csv" };
    const { sources, label } = sourcesFromImports({ version: 1, content: orders }, null);
    const host = new BiHost();
    host.replace("acme", { sources: localizeSources(sources, ZONE), calls: [], settings: DEFAULT_SETTINGS, outbound: { whatsapp: new BiWhatsApp(), email: new FakeEmail() }, timezone: ZONE, dataLabel: label });
    const claim = JSON.parse(/Example claim: `(\{.*\})`/.exec(text)![1]!);
    const right = /Right: "([^"]+)"/.exec(text)![1]!;
    const wrong = /Wrong: "([^"]+)"/.exec(text)![1]!;
    const source = /say exactly "([^"]+)"/.exec(text)![1]!;
    const report = (body: string) => ({
      type: "weekly", period: "2026-W50", title: "Weekly report 2026-W50", claims: [claim], causes: [], dataUnavailable: ["Refunds"],
      sections: [{ heading: "Source", body: `${source}, ${label.from} to ${label.to}` }, { heading: "Sales", body }],
    });
    const failed = async (body: string) => {
      const out: string[] = [];
      for (const [name, check] of reportChecks(host)) if (!(await check({ content: report(body), projectId: "acme" } as Parameters<typeof check>[0])).passed) out.push(name);
      return out;
    };
    expect(await failed(right)).toEqual([]);
    expect(await failed(wrong)).toEqual(["bi.report_numbers_match"]);
  });
  it("warns that a sentence with a causal word needs a figure", () => {
    for (const word of ["because", "due to"]) expect(text).toContain(`"${word}"`);
  });
});
