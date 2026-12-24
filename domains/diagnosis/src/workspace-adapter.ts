import type { Adapter, JobFile, Reason } from "../../../src/workspace/runner.ts";
import { carefulTeam } from "./fakes/agents.ts";
import { readAppointments, readBankStatement, readPaymentSettlements, readPdfInvoice, readPosExport, readReviews, readSpreadsheet, type IngestResult } from "./ingest/readers.ts";
import { DiagnosisPipeline } from "./pipeline.ts";
import type { Sector } from "./presets.ts";

/**
 * Finance (ADR-0057): the business check-up on the files an admin chose, by the
 * Diagnosis team as it is. The report it stores is carried to Outcome.
 */
export function readFile(f: JobFile): IngestResult | null {
  const u = { fileName: f.name, data: f.data };
  if (f.kind === "pdf") {
    const r = readPdfInvoice(u);
    return r.records.length ? r : null;
  }
  if (f.kind !== "csv" && f.kind !== "xlsx") return null;
  // The one that reads the most rows with the fewest problems is taken; of equals, the one that
  // understands more columns (a bank statement keeps its narration), then the narrower kind.
  const readers = [readAppointments, readReviews, readPaymentSettlements, readPosExport, ...(f.kind === "csv" ? [readBankStatement] : []),
    (x: typeof u) => readSpreadsheet(x, { as: "invoices" }), (x: typeof u) => readSpreadsheet(x, { as: "transactions" })];
  let best: IngestResult | null = null;
  const score = (r: IngestResult) => r.records.length - r.errors.length;
  for (const read of readers) {
    const r = read(u);
    if (!r.records.length) continue;
    const ahead = best ? score(r) - score(best) || (r.columnsUsed ?? 0) - (best.columnsUsed ?? 0) : 1;
    if (ahead > 0) best = r;
  }
  return best;
}

const reasonOf = (detail: string): Reason => (/spend_cap/.test(detail) ? "spend_cap" : /budget_exhausted/.test(detail) ? "budget" : /provider/.test(detail) ? "provider" : "failed");

export const financeAdapter: Adapter = async (c) => {
  const files = (await c.files()).map(readFile);
  if (!files.length || files.some((f) => !f)) return { status: "failed", reason: "bad_file" };
  const task = await c.task();
  const pipeline = new DiagnosisPipeline({
    project: c.company,
    services: task.services,
    providerFor: (role) => c.provider(carefulTeam[role]),
    ownership: c.ownership,
    owner: c.owner,
    honeytokens: c.honeytokens,
    spend: c.spend,
    audit: c.audit,
  });
  const out = await pipeline.run({
    sector: c.job.sector as Sector,
    kind: "one_off",
    asOf: new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date()),
    openingBalance: null,
    files: files as IngestResult[],
  });
  if (out.status === "done") return { status: "done" };
  if (out.status === "stopped") return { status: "stopped" };
  if (out.status === "no_data") return { status: "failed", reason: "no_data" };
  return { status: "failed", reason: out.status === "failed" ? reasonOf(out.detail) : "failed" };
};
