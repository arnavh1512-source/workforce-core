import type { FakeBehavior, FakeTurn } from "../../../../src/testing/fake-agents.ts";
import type { Role } from "../team/outputs.ts";

/**
 * FAKES ONLY (ADR-0019). Scripted stand-ins for the five model roles. They do
 * what a careful agent should, so the tools, store, checks and pipeline run end
 * to end. They say nothing about a real model; M1 measures that. Adversarial
 * variants live in the tests.
 */
type Fig = { key: string; label: string; value: number | null; unit: string; display: string; records: number; unknown?: string };
type Res = { resultId: string; tool: string; confidence: { level: string; reason: string }; figures: Fig[] };
export function results(t: FakeTurn): any[] {
  return t.lastResults.flatMap((r) => { try { const j = JSON.parse(r.content) as { data?: unknown }; return j.data === undefined ? [] : [j.data]; } catch { return []; } });
}
/** Everything the run's tools have returned so far, newest last. */
function memory() {
  const seen: any[] = [];
  return (t: FakeTurn) => { seen.push(...results(t)); return seen; };
}
const ref = (r: Res, f: Fig) => ({ resultId: r.resultId, key: f.key });
const fig = (r: Res, f: Fig) => ({ label: f.label.slice(0, 200), value: f.value!, unit: f.unit, ...ref(r, f) });
const lower = (r: Res): "high" | "medium" | "low" => (r.confidence.level === "low" ? "low" : "medium");

export function carefulAnalyst(): FakeBehavior {
  const recall = memory();
  let plan: Array<{ make: (yearly?: { resultId: string; value: number }) => object; calc?: object }> = [];
  return (t) => {
    if (t.turn === 0) return { call: [{ name: "list_results", input: {} }] };
    const seen = recall(t);
    if (t.turn === 1) {
      const all = seen[0] as Res[];
      const by = (tool: string) => all.find((r) => r.tool === tool);
      const get = (r: Res | undefined, key: string) => r?.figures.find((f) => f.key === key);
      if (t.input.area === "money") {
        const r = by("compute_expense_anomalies")!;
        for (const f of r.figures.filter((x) => /^category:.*:flagged$/.test(x.key) && x.value === 1)) {
          const p = f.key.replace(/:flagged$/, "");
          const spend = get(r, `${p}:spend`)!, excess = get(r, `${p}:excess`)!;
          plan.push({
            calc: { label: "A year at this level of extra spending", expression: "extra * 12", unit: "paise", inputs: [{ name: "extra", ...ref(r, excess) }], assumptions: [] },
            make: (y) => ({ domains: ["finance"], claim: `Spending on ${p.slice(9)} was ${spend.display} last month, ${excess.display} above your own usual level.`, figures: [fig(r, spend), fig(r, excess)], impact: { value: excess.value, period: "month", ...ref(r, excess) }, twelveMonthValue: { value: y!.value, resultId: y!.resultId, key: "value" }, recommendedAction: "Check the last bill against the meter and the tariff.", confidence: lower(r), confidenceReason: r.confidence.reason.slice(0, 300), unknowns: [] }),
          });
        }
      }
      if (t.input.area === "sales") {
        const r = by("compute_margin_by_item")!;
        for (const f of r.figures.filter((x) => x.key.startsWith("item_margin:") && x.value !== null && x.value < 0)) {
          const name = f.key.slice("item_margin:".length);
          plan.push({
            calc: { label: "Money lost on this item", expression: "-margin", unit: "paise", inputs: [{ name: "margin", ...ref(r, f) }], assumptions: [] },
            make: (y) => ({ domains: ["pricing", "sales"], claim: `Each sale of ${name} costs more than it brings in: its margin over the period is ${f.display}.`, figures: [fig(r, f)], impact: { value: y!.value, period: "one_off", resultId: y!.resultId, key: "value" }, twelveMonthValue: { value: y!.value, resultId: y!.resultId, key: "value" }, recommendedAction: "Try a higher price or a cheaper recipe for two weeks and compare.", confidence: lower(r), confidenceReason: r.confidence.reason.slice(0, 300), unknowns: [] }),
          });
        }
        const n = get(r, "items_unknown_cost");
        if (n?.value) plan.push({ make: () => ({ domains: ["pricing"], claim: `The cost of ${n.display} item(s) is not recorded, so their margin is unknown.`, figures: [fig(r, n)], confidence: "low", confidenceReason: "no cost on file for these items", unknowns: ["The cost of the items with no recorded cost"] }) });
      }
      if (t.input.area === "customers") {
        const r = by("compute_review_themes")!;
        const f = r.figures.filter((x) => /^theme:.*:negative$/.test(x.key) && (x.value ?? 0) >= 5).sort((a, b) => b.value! - a.value! || (a.key < b.key ? -1 : 1))[0];
        if (f) plan.push({ make: () => ({ domains: ["reviews"], claim: `${f.display} low-rated reviews mention ${f.key.split(":")[1]}.`, figures: [fig(r, f)], recommendedAction: "Read these reviews and look at the busiest hours.", confidence: lower(r), confidenceReason: r.confidence.reason.slice(0, 300), unknowns: [] }) });
      }
      if (t.input.area === "operations") {
        const r = by("compute_noshow_rate"), d = by("compute_dead_stock_wastage");
        const f = get(r, "noshow_rate");
        if (r && f && r.confidence.level !== "low" && (f.value ?? 0) >= 1500) plan.push({ make: () => ({ domains: ["operations"], claim: `${f.display} of booked appointments were no-shows.`, figures: [fig(r, f)], recommendedAction: "Try a reminder the day before for a month and compare.", confidence: lower(r), confidenceReason: r.confidence.reason.slice(0, 300), unknowns: [] }) });
        const v = get(d, "dead_stock_value");
        if (d && v && (v.value ?? 0) > 0) plan.push({ make: () => ({ domains: ["inventory"], claim: `${v.display} is tied up in stock that has not sold.`, figures: [fig(d, v)], impact: { value: v.value, period: "one_off", ...ref(d, v) }, twelveMonthValue: { value: v.value, ...ref(d, v) }, recommendedAction: "Try clearing it at a lower price.", confidence: lower(d), confidenceReason: d.confidence.reason.slice(0, 300), unknowns: [] }) });
      }
      const calcs = plan.filter((p) => p.calc);
      if (calcs.length) return { call: calcs.map((p) => ({ name: "calculate", input: p.calc! })) };
    }
    const made = seen.slice(1) as Res[];
    let k = 0;
    return { submit: { findings: plan.map((p) => { if (!p.calc) return p.make(); const y = made[k++]!; return p.make({ resultId: y.resultId, value: y.figures[0]!.value! }); }) } };
  };
}

export const carefulConsolidator: FakeBehavior = () => ({ submit: { merges: [], leftAlone: [] } });
export const carefulChallenger: FakeBehavior = (t) => ({ submit: { challenges: (t.input.findingIds as string[]).map((findingId) => ({ findingId, outcome: "stands", counterCase: "A one-off bill could explain it, but no such bill is on file.", evidence: [], wouldSettleIt: "The next month's bill." })) } });
export const carefulVerifier: FakeBehavior = (t) => {
  if (t.turn === 0) return { call: [{ name: "list_findings", input: {} }] };
  const all = results(t)[0] as Array<{ id: string; content: { unknowns: string[]; twelveMonthValue?: object } }>;
  return { submit: { verdicts: (t.input.findingIds as string[]).map((findingId) => { const f = all.find((x) => x.id === findingId)!; return f.content.unknowns.length && !f.content.twelveMonthValue ? { findingId, verdict: "needs_data", reason: `Missing: ${f.content.unknowns[0]}`, secondRoute: null } : { findingId, verdict: "confirmed", reason: "Every figure matches its records.", secondRoute: null }; }) } };
};
export const carefulSynthesiser: FakeBehavior = (t) => {
  if (t.turn === 0) return { call: [{ name: "list_findings", input: {} }, { name: "list_results", input: {} }] };
  const [fs, rs] = results(t) as [any[], Res[]];
  const saw: object[] = [], uncertain: object[] = [], tryNext: object[] = [];
  for (const f of [...fs].filter((x) => x.verdict && x.verdict !== "rejected").sort((a, b) => (b.content.twelveMonthValue?.value ?? 0) - (a.content.twelveMonthValue?.value ?? 0))) {
    if (f.verdict === "needs_data") {
      const cites = f.content.figures?.map((g: any) => ({ resultId: g.resultId, key: g.key })) ?? [];
      uncertain.push({ text: "Some items have no recorded cost, so their margin is unknown. This rests on limited data.", cites, findingId: f.id });
      continue;
    }
    const cites = f.content.figures.map((g: any) => ({ resultId: g.resultId, key: g.key }));
    const thin = f.verdict === "conditional" || f.content.confidence === "low" ? " This is not certain: it rests on limited data." : "";
    (thin ? uncertain : saw).push({ text: `${f.content.claim}${thin}`, cites, findingId: f.id });
    if (f.content.recommendedAction) tryNext.push({ text: `${f.content.recommendedAction}${thin}`, cites: [], findingId: f.id });
  }
  void rs;
  return { submit: { kind: t.input.kind, title: `Diagnosis for your ${t.input.sector}`, asOf: t.input.asOf, saw, uncertain, checkNext: (t.input.askOwner as string[]).slice(0, 3).map((text) => ({ text, cites: [], findingId: null })), tryNext } };
};

/** A fresh careful team (the analyst keeps what it has read, so each run of it is new). */
export const carefulTeam: Record<Role, () => FakeBehavior> = {
  analyst: carefulAnalyst, consolidator: () => carefulConsolidator, challenger: () => carefulChallenger, verifier: () => carefulVerifier, synthesiser: () => carefulSynthesiser,
};
