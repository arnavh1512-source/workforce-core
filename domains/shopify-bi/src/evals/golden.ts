import { loadGolden } from "../../../../src/quality/golden.ts";
import { runEval, type EvalReport } from "../../../../src/quality/evals.ts";
import { runComputation, type ComputationName } from "../compute/registry.ts";
import type { BiHost } from "../host.ts";
import type { Claim, Report } from "../report/schema.ts";
import { checkCauses, checkComplete, checkNumbers, metricAt } from "../verification/report-checks.ts";

/**
 * Add-on F: the BI golden set (evals/golden/shopify-bi.json) run against the
 * report checks: each example is a correct weekly report with one change, and
 * each check must give the expected verdict. Deterministic, so the variance
 * across runs shows the wiring is stable, not a model's noise.
 */
type Verdict = "pass" | "fail";
type Example = { id: string; change: string; expect: { numbers: Verdict; causes: Verdict; complete: Verdict } };

async function claim(host: BiHost, client: string, id: string, computation: ComputationName, params: Record<string, unknown>, path: string): Promise<Claim> {
  const m = metricAt(await runComputation(computation, params, host.forIdentity({ projectId: client }).sources), path)!;
  return { id, computation, params, path, display: m.display, value: m.value, unit: m.unit };
}

/** A correct weekly report for a client, as a careful report agent would write it. */
export async function goodWeeklyReport(host: BiHost, client: string): Promise<Report> {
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

/** Apply one golden change to a correct report. */
async function changed(host: BiHost, client: string, other: string, change: string): Promise<Report> {
  const r = structuredClone(await goodWeeklyReport(host, client));
  switch (change) {
    case "none":
      return r;
    case "value_off_by_one":
      r.claims[0]!.value = (r.claims[0]!.value as number) + 1;
      return r;
    case "display_changed":
      r.claims[1]!.display = "999";
      r.sections[0]!.body = r.sections[0]!.body.replace(/[^ ]+ \[n2\]/, "999 [n2]");
      return r;
    case "uncited_number":
      r.sections[1]!.body += " Repeat customers rose 12%.";
      return r;
    case "citation_swapped":
      r.sections[0]!.body = `Net sales were ${r.claims[1]!.display} [n1]. Orders: ${r.claims[1]!.display} [n2].`;
      return r;
    case "unknown_claim_cited":
      r.sections[1]!.body = `${r.sections[1]!.body} See also [n9].`;
      return r;
    case "cause_without_data":
      r.causes.push({ statement: "Sales fell because of the weather.", claimIds: [] });
      return r;
    case "causal_sentence_uncited":
      r.sections[0]!.body += " Orders dropped because of a competitor's sale.";
      return r;
    case "data_unavailable_cause":
      r.sections[0]!.body += " Why sales moved is data unavailable.";
      return r;
    case "empty_section":
      r.sections.push({ heading: "Inventory", body: "" });
      return r;
    case "claim_not_cited":
      r.sections[1]!.body = "Returns were steady.";
      r.causes = [];
      return r;
    case "other_client_numbers":
      return goodWeeklyReport(host, other);
    default:
      throw new Error(`unknown golden change ${change}`);
  }
}

export type GoldenCaseResult = { id: string; got: Example["expect"]; expected: Example["expect"]; ok: boolean };

export async function checkGoldenExample(host: BiHost, client: string, other: string, e: Example): Promise<GoldenCaseResult> {
  const report = await changed(host, client, other, e.change);
  const v = (problems: string[]): Verdict => (problems.length ? "fail" : "pass");
  const got = { numbers: v(await checkNumbers(host, client, report)), causes: v(checkCauses(report)), complete: v(checkComplete(report)) };
  const ok = got.numbers === e.expect.numbers && got.causes === e.expect.causes && got.complete === e.expect.complete;
  return { id: e.id, got, expected: e.expect, ok };
}

/** The golden eval: every example, 3 or more runs, with pass rate, time, cost and tool calls. */
export async function runBiGolden(host: BiHost, client: string, other: string, runs = 3): Promise<{ report: EvalReport; results: GoldenCaseResult[] }> {
  const set = loadGolden("shopify-bi");
  const examples = set.examples as unknown as Example[];
  const last: GoldenCaseResult[] = [];
  const report = await runEval({
    name: "shopify-bi golden (report checks)",
    cases: examples,
    runs,
    runCase: async (e, run) => {
      const r = await checkGoldenExample(host, client, other, e);
      if (run === runs - 1) last.push(r);
      // Computations the checks ran: the report's claims, recomputed. No model, so no cost.
      return { passed: r.ok, costUsd: 0, toolCalls: 3 };
    },
  });
  return { report, results: last };
}
