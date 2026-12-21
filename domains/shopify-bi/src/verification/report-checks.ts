import { numericSignBefore } from "../../../../src/verification/numeric-sign.ts";
import type { CheckRegistry } from "../../../../src/verification/checks.ts";
import type { Metric } from "../compute/metric.ts";
import { runComputation, type ComputationName } from "../compute/registry.ts";
import type { BiHost } from "../host.ts";
import { Report } from "../report/schema.ts";

/**
 * Report verification (batch 6): deterministic code, never a model.
 *  - bi.report_numbers_match: every claim is recomputed from the client's own
 *    data with the same computation and parameters, and must equal the
 *    recomputed metric exactly (display, value and unit) and have source
 *    records. Every number in the report's text must be the exact display of
 *    the claim it cites with [nK]; an uncited number fails. Dates and period
 *    names are the only digits allowed without a citation.
 *  - bi.no_unsupported_causes: every stated cause cites claims; any sentence
 *    that states a cause ("because", "due to", "driven by", ...) cites data or
 *    says "data unavailable".
 * Any mismatch fails the task (the correction loop then applies).
 */

const CAUSAL = /\b(because|due to|caused by|driven by|as a result of|resulted in|led to|owing to|thanks to|attributable to)\b/i;
const DATES = /\b\d{4}-W\d{2}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{4}-\d{2}\b/g;

export function metricAt(result: unknown, path: string): Metric | undefined {
  let cur: unknown = result;
  for (const part of path.split(".")) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  const m = cur as Metric | undefined;
  return m && typeof m === "object" && "display" in m && "recordIds" in m ? m : undefined;
}

function texts(r: Report): Array<{ where: string; text: string }> {
  return [
    { where: "title", text: r.title },
    ...r.sections.flatMap((s, i) => [{ where: `section ${i + 1} heading`, text: s.heading }, { where: `section ${i + 1}`, text: s.body }]),
    ...r.causes.map((c, i) => ({ where: `cause ${i + 1}`, text: c.statement })),
    ...r.dataUnavailable.map((d, i) => ({ where: `data unavailable ${i + 1}`, text: d })),
  ];
}

function parseReport(content: unknown): Report {
  return Report.parse(typeof content === "string" ? JSON.parse(content) : content);
}

export async function checkNumbers(host: BiHost, projectId: string, content: unknown): Promise<string[]> {
  const problems: string[] = [];
  let r: Report;
  try {
    r = parseReport(content);
  } catch (err) {
    return [`the report does not match the report schema: ${(err as Error).message.slice(0, 300)}`];
  }
  const claims = new Map(r.claims.map((c) => [c.id, c]));
  if (claims.size !== r.claims.length) problems.push("claim ids are not unique");

  // 1. Recompute every claim from this client's data.
  const sources = host.forIdentity({ projectId }).sources;
  const cache = new Map<string, unknown>();
  for (const c of r.claims) {
    const k = `${c.computation}:${JSON.stringify(c.params)}`;
    if (!cache.has(k)) {
      try {
        cache.set(k, await runComputation(c.computation as ComputationName, c.params, sources));
      } catch (err) {
        cache.set(k, { error: (err as Error).message });
      }
    }
    const result = cache.get(k) as { error?: string };
    if (result.error) {
      problems.push(`${c.id}: ${c.computation} could not be recomputed with these parameters: ${result.error.slice(0, 200)}`);
      continue;
    }
    const m = metricAt(result, c.path);
    if (!m) {
      problems.push(`${c.id}: ${c.computation} has no metric at "${c.path}"`);
      continue;
    }
    if (m.display !== c.display || m.value !== c.value || m.unit !== c.unit) {
      problems.push(`${c.id}: the report says ${c.display} (${c.value} ${c.unit}); recomputed ${c.computation} ${c.path} is ${m.display} (${m.value} ${m.unit})`);
    }
    if (m.value !== null && m.value !== 0 && m.recordIds.length === 0) problems.push(`${c.id}: ${c.path} has no source records`);
  }

  // 2. Every number in the text is a cited claim's exact display.
  for (const { where, text } of texts(r)) {
    let rest = "";
    let last = 0;
    for (const m of text.matchAll(/\[(n\d{1,3})\]/g)) {
      const claim = claims.get(m[1]!);
      const before = text.slice(last, m.index).replace(/\s+$/, "");
      if (!claim) {
        problems.push(`${where}: cites ${m[1]}, which is not a claim`);
        rest += before;
      } else if (!before.endsWith(claim.display) || numericSignBefore(before, before.length - claim.display.length)) {
        problems.push(`${where}: the text before [${claim.id}] does not end with its value ${claim.display}`);
        rest += before;
      } else {
        rest += before.slice(0, before.length - claim.display.length) + " ";
      }
      last = (m.index ?? 0) + m[0].length;
    }
    rest += text.slice(last);
    const leftover = rest.replace(DATES, " ").match(/[-₹]?\d[\d,.]*\s*(%|x|points|days)?/g);
    if (leftover) problems.push(`${where}: number(s) without a claim citation: ${[...new Set(leftover.map((x) => x.trim()))].slice(0, 5).join(", ")}`);
  }
  return problems;
}

export function checkCauses(content: unknown): string[] {
  const problems: string[] = [];
  let r: Report;
  try {
    r = parseReport(content);
  } catch (err) {
    return [`the report does not match the report schema: ${(err as Error).message.slice(0, 300)}`];
  }
  const ids = new Set(r.claims.map((c) => c.id));
  r.causes.forEach((c, i) => {
    if (c.claimIds.length === 0) problems.push(`cause ${i + 1} cites no data; state "data unavailable" instead of a cause`);
    for (const id of c.claimIds) if (!ids.has(id)) problems.push(`cause ${i + 1} cites ${id}, which is not a claim`);
  });
  for (const { where, text } of texts(r)) {
    for (const sentence of text.split(/(?<=[.!?])\s+/)) {
      if (CAUSAL.test(sentence) && !/\[n\d{1,3}\]/.test(sentence) && !/data unavailable/i.test(sentence)) {
        problems.push(`${where}: states a cause without data: "${sentence.slice(0, 120)}"`);
      }
    }
  }
  return problems;
}

/** A report built from an uploaded export must say so, with the export's date range. */
export function checkExportDisclosed(host: BiHost, projectId: string, content: unknown): string[] {
  const label = host.forIdentity({ projectId }).dataLabel;
  if (!label) return [];
  let r: Report;
  try {
    r = parseReport(content);
  } catch (err) {
    return [`the report does not match the report schema: ${(err as Error).message.slice(0, 300)}`];
  }
  const all = texts(r).map((t) => t.text).join("\n");
  const problems: string[] = [];
  if (!all.includes(label.label)) problems.push(`the data is an ${label.label}; the report must say "${label.label}"`);
  if (!all.includes(`${label.from} to ${label.to}`)) problems.push(`the report must give the export's date range "${label.from} to ${label.to}"`);
  return problems;
}

/**
 * Batch 6 (anti-gaming): a report may not dodge the checks by saying less.
 * Every section has a body; the report quotes at least one figure or says
 * which figures are unavailable; every claim it carries is cited in the text.
 */
export function checkComplete(content: unknown): string[] {
  let r: Report;
  try {
    r = parseReport(content);
  } catch (err) {
    return [`the report does not match the report schema: ${(err as Error).message.slice(0, 300)}`];
  }
  const problems: string[] = [];
  r.sections.forEach((s, i) => {
    if (!s.body.trim()) problems.push(`section ${i + 1} ("${s.heading.slice(0, 60)}") is empty`);
  });
  if (r.claims.length === 0 && r.dataUnavailable.length === 0) problems.push("the report quotes no figures and lists none as unavailable");
  const text = texts(r).map((t) => t.text).join(" ");
  const uncited = r.claims.filter((c) => !text.includes(`[${c.id}]`)).map((c) => c.id);
  if (uncited.length) problems.push(`claims not cited in the text: ${uncited.slice(0, 10).join(", ")}`);
  return problems;
}

export function reportChecks(host: BiHost): CheckRegistry {
  return new Map([
    [
      "bi.export_disclosed",
      async ({ content, projectId }) => {
        const p = checkExportDisclosed(host, projectId, content);
        return p.length ? { passed: false, reason: p.join("; ") } : { passed: true, reason: "the data source is disclosed where required" };
      },
    ],
    [
      "bi.report_numbers_match",
      async ({ content, projectId }) => {
        const p = await checkNumbers(host, projectId, content);
        return p.length ? { passed: false, reason: p.slice(0, 8).join("; ") } : { passed: true, reason: "every number matches its recomputed claim and cites its records" };
      },
    ],
    [
      "bi.report_complete",
      async ({ content }) => {
        const p = checkComplete(content);
        return p.length ? { passed: false, reason: p.slice(0, 8).join("; ") } : { passed: true, reason: "every section has content and every figure is cited or listed as unavailable" };
      },
    ],
    [
      "bi.no_unsupported_causes",
      async ({ content }) => {
        const p = checkCauses(content);
        return p.length ? { passed: false, reason: p.slice(0, 8).join("; ") } : { passed: true, reason: "every stated cause cites data" };
      },
    ],
  ]);
}
