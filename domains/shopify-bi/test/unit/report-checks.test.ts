import { describe, expect, it } from "vitest";
import { evaluateWithRegistry } from "../../../../src/verification/acceptance.ts";
import { runComputation, type ComputationName } from "../../src/compute/registry.ts";
import type { BiHost } from "../../src/host.ts";
import type { Claim, Report } from "../../src/report/schema.ts";
import { checkCauses, checkNumbers, metricAt, reportChecks } from "../../src/verification/report-checks.ts";
import { twoClients } from "../helpers.ts";

/** Build a claim from a real computation, as a correct report agent would copy it. */
async function claim(host: BiHost, client: string, id: string, computation: ComputationName, params: Record<string, unknown>, path: string): Promise<Claim> {
  const m = metricAt(await runComputation(computation, params, host.forIdentity({ projectId: client }).sources), path)!;
  return { id, computation, params, path, display: m.display, value: m.value, unit: m.unit };
}

async function goodReport(host: BiHost, client = "acme"): Promise<Report> {
  const w = { weekStart: "2026-11-16" };
  const n1 = await claim(host, client, "n1", "compute_weekly_metrics", w, "netSales");
  const n2 = await claim(host, client, "n2", "compute_weekly_metrics", w, "orders");
  const n3 = await claim(host, client, "n3", "compute_cod_rto_analysis", { from: "2026-11-16", to: "2026-11-22" }, "codRtoRate");
  return {
    type: "weekly",
    period: "2026-W47",
    title: "Weekly report 2026-W47",
    sections: [
      { heading: "Sales", body: `Net sales were ${n1.display} [n1] from ${n2.display} [n2] orders in the week from 2026-11-16.` },
      { heading: "Returns", body: `The COD RTO rate was ${n3.display} [n3].` },
    ],
    claims: [n1, n2, n3],
    causes: [{ statement: `RTO costs rose with the COD RTO rate of ${n3.display} [n3].`, claimIds: ["n3"] }],
    dataUnavailable: ["Margin: product costs are missing for one product, so margin is data unavailable."],
  };
}

describe("bi.report_numbers_match", () => {
  it("passes a report whose every number is a cited, recomputed claim", async () => {
    const { host } = twoClients();
    expect(await checkNumbers(host, "acme", await goodReport(host))).toEqual([]);
    expect(checkCauses(await goodReport(host))).toEqual([]);
  });

  it("rejects a sign added to a positive recomputed value", async () => {
    const { host } = twoClients();
    const r = await goodReport(host);
    for (const sign of ["-", "−", "- ", "−\u00a0", "－ ", "–\u200b", "﹣", "＋ "]) {
      r.sections[0]!.body = `Orders: ${sign}${r.claims[1]!.display} [n2].`;
      expect((await checkNumbers(host, "acme", r)).join()).toMatch(/text before \[n2\]/);
    }
  });

  it("fails a wrong value, a wrong display, an uncited number, a mismatched citation and an unknown claim", async () => {
    const { host } = twoClients();
    const r = await goodReport(host);
    const off = structuredClone(r);
    off.claims[0]!.value = (off.claims[0]!.value as number) + 1;
    expect((await checkNumbers(host, "acme", off)).join()).toMatch(/n1: the report says .* recomputed compute_weekly_metrics netSales is/);
    const display = structuredClone(r);
    display.claims[1]!.display = "999";
    display.sections[0]!.body = display.sections[0]!.body.replace(`${r.claims[1]!.display} [n2]`, "999 [n2]");
    expect((await checkNumbers(host, "acme", display)).join()).toMatch(/n2: the report says 999/);
    const uncited = structuredClone(r);
    uncited.sections[1]!.body += " Repeat customers rose 12%.";
    expect((await checkNumbers(host, "acme", uncited)).join()).toMatch(/number\(s\) without a claim citation: 12%/);
    const swapped = structuredClone(r);
    swapped.sections[0]!.body = `Net sales were ${r.claims[1]!.display} [n1].`;
    expect((await checkNumbers(host, "acme", swapped)).join()).toMatch(/the text before \[n1\] does not end with its value/);
    const unknown = structuredClone(r);
    unknown.sections[1]!.body = "See [n9].";
    expect((await checkNumbers(host, "acme", unknown)).join()).toMatch(/cites n9, which is not a claim/);
    const badPath = structuredClone(r);
    badPath.claims[0]!.path = "nope";
    expect((await checkNumbers(host, "acme", badPath)).join()).toMatch(/has no metric at "nope"/);
  });

  it("recomputes from the task's own client: another client's numbers fail", async () => {
    const { host } = twoClients();
    const betaReport = await goodReport(host, "beta");
    expect((await checkNumbers(host, "acme", betaReport)).length).toBeGreaterThan(0);
    expect(await checkNumbers(host, "beta", betaReport)).toEqual([]);
  });

  it("dates and period names are the only uncited digits allowed; a malformed report fails", async () => {
    const { host } = twoClients();
    const r = await goodReport(host);
    r.sections[0]!.body += " Compared with 2026-W46 and 2026-11.";
    expect(await checkNumbers(host, "acme", r)).toEqual([]);
    expect((await checkNumbers(host, "acme", { title: "x" })).join()).toMatch(/does not match the report schema/);
  });
});

describe("bi.no_unsupported_causes", () => {
  it("fails a cause without data and a causal sentence without a citation; 'data unavailable' is allowed", async () => {
    const { host } = twoClients();
    const r = await goodReport(host);
    expect(checkCauses({ ...r, causes: [{ statement: "Sales fell because of the weather.", claimIds: [] }] }).join()).toMatch(/cause 1 cites no data/);
    const s = structuredClone(r);
    s.sections[0]!.body += " Sales fell because a competitor ran a sale.";
    expect(checkCauses(s).join()).toMatch(/states a cause without data: "Sales fell because a competitor ran a sale."/);
    const ok = structuredClone(r);
    ok.sections[0]!.body += " Why sales fell is data unavailable, because traffic data is missing.";
    expect(checkCauses(ok)).toEqual([]);
  });
});

describe("as registered checks in the acceptance path", () => {
  it("run on the report artifact; an unknown check name fails closed", async () => {
    const { host } = twoClients();
    const reg = reportChecks(host);
    const crit = [
      { id: "c1", text: "numbers match", check: { type: "registered" as const, name: "bi.report_numbers_match" }, artifact: "report" },
      { id: "c2", text: "causes cite data", check: { type: "registered" as const, name: "bi.no_unsupported_causes" }, artifact: "report" },
    ];
    const task = { projectId: "acme", objectiveId: "o", taskId: "t" };
    const good = await goodReport(host);
    expect(await evaluateWithRegistry({ status: "completed", result: "drafted" }, crit, "acceptance_checks", new Map([["report", good]]), reg, task)).toMatchObject({ decision: "pass" });
    const bad = structuredClone(good);
    bad.claims[0]!.value = 1;
    expect(await evaluateWithRegistry({ status: "completed", result: "drafted" }, crit, "acceptance_checks", new Map([["report", bad]]), reg, task)).toMatchObject({ decision: "fail", failedCriteria: ["c1"] });
    expect(await evaluateWithRegistry({ status: "completed", result: "drafted" }, [{ ...crit[0]!, check: { type: "registered", name: "bi.nonexistent" } }], "acceptance_checks", new Map([["report", good]]), reg, task)).toMatchObject({ decision: "fail", reasons: [expect.stringContaining("no registered check named bi.nonexistent")] });
    expect(await evaluateWithRegistry({ status: "completed", result: "drafted" }, crit, "acceptance_checks", new Map(), reg, task)).toMatchObject({ decision: "fail", failedCriteria: ["c1", "c2"] });
  });
});
