import type { TaskServices } from "../../../src/tools/types.ts";
import type { NewRecord, StoredRecord } from "./records.ts";

/**
 * The Diagnosis store (batch 2; migration 0030): thin, typed calls to the
 * fenced wf.d_diag_* functions. The client is always the task's own. Run by
 * code, never by a model: agents read and submit (ADR-0007).
 */
export type Domain = NonNullable<TaskServices["domain"]>;
export type SourceInput = { tool: string; fileName: string; sha256: string; bytes: number; rowsRead: number; errors: unknown[]; truncated: boolean };
export type SourceRow = SourceInput & { id: number; importedAt: string };
export type Verdict = "confirmed" | "conditional" | "needs_data" | "rejected";
export type FindingRow<C = Record<string, unknown>> = {
  id: string; authorRole: string; mergedFrom: string[]; mergedInto: string | null; content: C;
  verdict: Verdict | null; level: "standard" | "double" | null; reason: string | null;
  challenges: Array<{ outcome: "stands" | "weakened" | "refuted"; content: Record<string, unknown> }>;
};

export const importFile = (d: Domain, source: SourceInput, records: readonly NewRecord[]) =>
  d.call<{ sourceId: number; duplicate: boolean; records: number; /** Why the client's consent does not cover this (the gate only observes). */ consentProblems: string[] }>("d_diag_import", [source, records.map((r) => ({ row: r.source.row, type: r.type, data: r.data }))], { untrusted: true });
/** May these live models read this client's records? Returns the problems; refused (WF136) once the consent gate is enforced. */
export const aiConsentProblems = (d: Domain, models: string[]) => d.call<string[]>("d_diag_ai_check", [models]);
export const listSources = (d: Domain) => d.call<SourceRow[]>("d_diag_sources", []);
/** Every record of the client, page by page. */
export async function loadRecords(d: Domain, pageSize = 5000): Promise<StoredRecord[]> {
  const out: StoredRecord[] = [];
  for (let after = 0; ;) {
    const page = await d.call<StoredRecord[]>("d_diag_records", [after, pageSize]);
    out.push(...page);
    if (page.length < pageSize) return out;
    after = page.at(-1)!.id;
  }
}
export const addResult = (d: Domain, id: string, runId: string, tool: string, content: object) => d.call<string>("d_diag_result_add", [id, runId, tool, content], { untrusted: true });
export const addFinding = (d: Domain, runId: string, role: string, content: object, mergedFrom: string[] = []) => d.call<string>("d_diag_finding_add", [runId, role, content, mergedFrom], { untrusted: true });
export const addChallenge = (d: Domain, findingId: string, role: string, outcome: string, content: object) => d.call<number>("d_diag_challenge_add", [findingId, role, outcome, content], { untrusted: true });
export const addVerdict = (d: Domain, findingId: string, role: string, verdict: Verdict, level: "standard" | "double", reason: string) => d.call<number>("d_diag_verdict_add", [findingId, role, verdict, level, reason], { untrusted: true });
export const listFindings = <C = Record<string, unknown>>(d: Domain, runId: string, role: string) => d.call<Array<FindingRow<C>>>("d_diag_findings", [runId, role]);
export const addReport = (d: Domain, runId: string, kind: "one_off" | "weekly", content: object, checks: unknown[], findingIds: string[]) => d.call<{ id: string; version: number }>("d_diag_report_add", [runId, kind, content, checks, findingIds], { untrusted: true });
