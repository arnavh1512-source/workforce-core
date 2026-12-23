import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { asRoleCommit, createObjective, createTask } from "./helpers.ts";

/** Finished work as each built domain stores it, written straight into its tables. */
let weeks = 0;
export function makers(pool: pg.Pool) {
  const one = async <T = any>(sql: string, args: unknown[] = []) => (await pool.query(sql, args)).rows[0] as T;
  const role = <T = any>(r: string, fn: string, ...args: unknown[]) =>
    asRoleCommit(pool, r, async (c) => (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T);

  type Diag = { title?: string; summary?: string; domains?: string[]; verdict?: string | null; impact?: number | null; tryNext?: string[]; files?: string[]; claim?: string };
  /** A check-up: one record, one computed figure, one finding with a verdict, one report. */
  async function diagnosis(company: string, o: Diag = {}): Promise<{ report: string; finding: string; source: number; record: number }> {
    const run = randomUUID(), result = randomUUID();
    const source = Number((await one(`INSERT INTO wf.diag_sources (project_id, tool, file_name, sha256, bytes, rows_read, imported_by)
      VALUES ($1, 'read_bank', $3, $2, 10, 1, 'test') RETURNING id`, [company, createHash("sha256").update(randomUUID()).digest("hex"), o.files?.[0] ?? "bank.csv"])).id);
    const record = Number((await one(`INSERT INTO wf.diag_records (project_id, source_id, row_no, type, data) VALUES ($1, $2, 1, 'transaction', '{"amount": 4500000, "party": "Demo Traders"}') RETURNING id`, [company, source])).id);
    await pool.query(`INSERT INTO wf.diag_results (id, project_id, run_id, tool, content) VALUES ($1, $2, $3, 'compute_duplicate_payments', $4)`,
      [result, company, run, { calc: { inputs: [] }, figures: [{ key: "twice", label: "Paid twice", value: 4500000, unit: "paise", recordIds: [record] }] }]);
    const content = { claim: o.claim ?? "A supplier appears to have been paid twice.", domains: o.domains ?? ["finance"], figures: [{ label: "Paid twice", value: 4500000, unit: "paise", resultId: result, key: "twice" }],
      ...(o.impact === null ? {} : { impact: { value: o.impact ?? 4500000, period: "one_off", resultId: result, key: "twice" } }) };
    const finding = (await one(`INSERT INTO wf.diag_findings (project_id, run_id, author_role, content, trust) VALUES ($1, $2, 'diagnosis-analyst', $3, 'trusted') RETURNING id`, [company, run, content])).id as string;
    if (o.verdict !== null) await pool.query(`INSERT INTO wf.diag_verdicts (finding_id, project_id, by_role, verdict, level, reason) VALUES ($1, $2, 'verifier', $3, 'double', 'checked')`, [finding, company, o.verdict ?? "confirmed"]);
    const report = { report: { title: o.title ?? "Money check-up", asOf: "2026-12-01", saw: [{ text: "One payment appears twice." }], uncertain: [], checkNext: [], tryNext: (o.tryNext ?? ["Ask the supplier for a credit note."]).map((text) => ({ text })) },
      summary: o.summary ?? "One supplier payment looks doubled.", intake: { files: (o.files ?? ["bank.csv"]).map((name) => ({ name })) } };
    const version = Number((await one(`SELECT COALESCE(max(version), 0) + 1 AS v FROM wf.diag_reports WHERE project_id = $1`, [company])).v);
    const id = (await one(`INSERT INTO wf.diag_reports (project_id, run_id, kind, version, content, trust) VALUES ($1, $2, 'one_off', $3, $4, 'trusted') RETURNING id`, [company, run, version, report])).id as string;
    return { report: id, finding, source, record };
  }

  async function draft(company: string, o: { business?: string; body?: string } = {}): Promise<{ draft: string; lead: string }> {
    const lead = (await one(`INSERT INTO wf.sales_leads (project_id, dedupe_key, business_name, category, city, source, trust) VALUES ($1, $2, $3, 'cafe', 'Surat', 'import', 'untrusted') RETURNING id`,
      [company, randomUUID(), o.business ?? "Blue Demo Cafe"])).id as string;
    const body = o.body ?? "Hello, we noticed your site has no booking button.";
    const id = (await one(`INSERT INTO wf.sales_drafts (lead_id, project_id, version, channel, body, content_hash, claims, trust) VALUES ($1, $2, 1, 'email', $3, md5($3), $4, 'untrusted') RETURNING id`,
      [lead, company, body, JSON.stringify([{ text: "no booking button", basis: { url: "https://demo.example/" } }])])).id as string;
    return { draft: id, lead };
  }

  /** A published shop report, as the publish step archives it. */
  async function shop(company: string, o: { title?: string; period?: string; claims?: boolean } = {}): Promise<void> {
    const objective = await createObjective(pool, company);
    const task = await createTask(pool, objective, { project: company });
    const report = { type: "weekly", period: o.period ?? `2026-W${String(++weeks).padStart(2, "0")}`, title: o.title ?? "Weekly shop report", sections: [{ heading: "Sales", body: "Sales were 120 [n1]." }],
      claims: o.claims === false ? [] : [{ id: "n1", computation: "compute_sales", params: { week: 50 }, path: "total", display: "120", value: 120, unit: "count" }], causes: [], dataUnavailable: ["Returns were not uploaded."] };
    await pool.query(`INSERT INTO wf.project_documents (project_id, kind, key, version, content, checksum, trust, objective_id, source_task, fence_token, worker, created_by)
      VALUES ($1, 'report', $2, 1, $3, 'x', 'trusted', $4, $5, 1, 'w', 'w')`, [company, `weekly/${report.period}`, { report }, objective, task]);
  }

  const frontDesk = (company: string, week = "2026-12-14", summary?: object) =>
    role<string>("wf_worker", "frontdesk_hand", company, week, JSON.stringify(summary ?? { total: 2, byReason: { complaint: 2, unclear: 0 }, examples: [{ reason: "complaint", note: "slow service" }], feedback: ["2 complaint(s) went to a person."] }));

  /** Dash's own calls, one committed transaction each, as the program makes them. */
  const dash = {
    claim: (worker = "dash-1", lease = 60) => role<{ errand: string; fence: number; company: string; maker: string } | null>("wf_carrier", "wc_claim", worker, lease),
    check: (j: { errand: string; fence: number }) => role<string[] | null>("wf_carrier", "wc_check", j.errand, j.fence),
    deliver: (j: { errand: string; fence: number }) => role<{ state: string; result?: string; receipt?: number }>("wf_carrier", "wc_deliver", j.errand, j.fence),
    back: (j: { errand: string; fence: number }) => role<string>("wf_carrier", "wc_return", j.errand, j.fence),
    schedules: (now: string | null = null) => role<number>("wf_carrier", "wc_schedules", now),
    /** Carries everything that is waiting. */
    async run(): Promise<string[]> {
      const states: string[] = [];
      for (let j = await dash.claim(); j; j = await dash.claim()) {
        const missing = await dash.check(j);
        states.push(missing?.length ? await dash.back(j) : (await dash.deliver(j)).state);
      }
      return states;
    },
  };
  const askClaim = (lease = 60) => role<Record<string, any> | null>("wf_agent", "wa_ask_claim", "agent-1", lease);
  const askFinish = (ask: string, fence: number, work: object) => role("wf_agent", "wa_ask_finish", ask, fence, JSON.stringify(work));
  return { diagnosis, draft, shop, frontDesk, dash, askClaim, askFinish, role };
}

export const WORK = {
  kind: "list", title: "Joining checklist", answer: "Eight things to do before the first day.", saving: "Cannot be said yet, because your own time per joining is not recorded.",
  nextStep: "Name who does each item.", sources: [{ label: "Your checklist file", detail: "checklist.txt" }], sections: [{ heading: "Note", text: "Made from your file." }],
  table: { columns: ["Item", "Days before"], rows: [["ID card", "3"], ["=1+1", "-2"]] }, agent: "HR helper", level: "entry",
};
