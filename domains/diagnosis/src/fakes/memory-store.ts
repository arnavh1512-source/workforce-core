import { randomUUID } from "node:crypto";
import type { TaskServices } from "../../../../src/tools/types.ts";
import type { Domain } from "../store.ts";

/**
 * The store in memory, for evals and unit tests that need no database. It
 * mirrors migration 0030's behaviour and has no consent gate; the rules themselves are proven against
 * Postgres in test/db/store.test.ts.
 */
type Row = { id: string; authorRole: string; content: Record<string, unknown>; mergedFrom: string[]; challenges: object[]; verdict: string | null; level: string | null; reason: string | null };
export function memoryServices(): TaskServices {
  const files = new Map<string, number>();
  const records: Array<{ id: number; type: string; data: unknown; source: { file: string; row: number } }> = [];
  const results = new Set<string>();
  const findings: Row[] = [];
  let version = 0;
  const mergedInto = (id: string) => findings.find((m) => m.mergedFrom.includes(id) && m.verdict !== "rejected")?.id ?? null;
  const refuse = (sqlState: string) => Object.assign(new Error(sqlState), { sqlState });
  const call = async (fn: string, a: readonly any[]): Promise<unknown> => {
    switch (fn) {
      case "d_diag_import": {
        if (files.has(a[0].sha256)) return { sourceId: files.get(a[0].sha256), duplicate: true, records: 0, consentProblems: [] };
        files.set(a[0].sha256, files.size + 1);
        for (const r of a[1]) records.push({ id: records.length + 1, type: r.type, data: r.data, source: { file: a[0].fileName, row: r.row } });
        return { sourceId: files.size, duplicate: false, records: a[1].length, consentProblems: [] };
      }
      case "d_diag_ai_check": return []; // only made-up businesses live here, so there is nobody's consent to check
      case "d_diag_records": return records.filter((r) => r.id > a[0]).slice(0, a[1]);
      case "d_diag_result_add": return results.add(a[0]), a[0];
      case "d_diag_finding_add": {
        const c = a[2] as { figures: Array<{ resultId: string }>; twelveMonthValue?: { resultId: string }; impact?: { resultId: string } };
        if ([...c.figures, c.twelveMonthValue, c.impact].some((x) => x && !results.has(x.resultId))) throw refuse("WF132");
        const id = randomUUID();
        findings.push({ id, authorRole: a[1], content: structuredClone(a[2]), mergedFrom: a[3], challenges: [], verdict: null, level: null, reason: null });
        return id;
      }
      case "d_diag_challenge_add": return findings.find((f) => f.id === a[0])!.challenges.push({ outcome: a[2], content: a[3] });
      case "d_diag_verdict_add": return Object.assign(findings.find((f) => f.id === a[0])!, { verdict: a[2], level: a[3], reason: a[4] }), 1;
      case "d_diag_findings": return structuredClone(findings.map((f) => {
        const content = { ...f.content };
        if (a[1] === "synthesiser" && f.verdict === "needs_data") for (const k of ["figures", "impact", "twelveMonthValue", "whatIfs", "breakEven"]) delete content[k];
        return { ...f, content, mergedInto: mergedInto(f.id) };
      }));
      case "d_diag_report_add": return { id: randomUUID(), version: ++version };
      default: throw new Error(`the memory store has no ${fn}`);
    }
  };
  let held = false;
  return { domain: { call } as Domain, lane: { acquire: async () => (held ? null : ((held = true), { fence: "1" })), renew: async () => held, release: async () => ((held = false), true) } as unknown as NonNullable<TaskServices["lane"]> };
}
