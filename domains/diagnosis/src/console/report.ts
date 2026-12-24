import type { Pool } from "pg";
import { companySight, humanRead } from "../../../../src/console/db.ts";
import { html, table, type Safe } from "../../../../src/console/html.ts";
import type { DomainRoute, PageContext } from "../../../../src/console/pages.ts";
import { GATE_IDS } from "../verification/checks.ts";
import { amount, comparisons, duplicates, evidenceLink, fields, findingLink, items, list, notFound, obj, outside, PROJECT, UUID, when, type Clients } from "./show.ts";

/** The report, the findings of a run and the evidence behind a figure. Read only: no form on these pages. */
const MAX_RECORDS = 100;
const SECTION_TITLES = { saw: "What we saw", uncertain: "What is uncertain", checkNext: "What to check next", tryNext: "What to try" } as const;

function checksTable(checks: unknown, gates: ReadonlyMap<string, string>): Safe {
  const stored = list(checks).map(obj);
  const names = [...new Set([...Object.keys(GATE_IDS), ...stored.map((x) => String(x.check ?? ""))])];
  return table(["Check", "Result", "Rule", "Problems"], names.map((name) => {
    const x = stored.find((s) => s.check === name);
    return [
      name in GATE_IDS ? name : outside(name),
      !x ? html`<span class="warn">not recorded</span>` : x.ok === true ? html`<span class="ok">passed</span>` : html`<span class="warn">failed</span>`,
      gates.get(name.replace(".", "_")) === "observe" ? "only warns" : "blocks",
      items(list(x?.problems).map(outside)),
    ];
  }));
}

async function reportPage(pool: Pool, clients: Clients, c: PageContext): Promise<void> {
  const known = await clients();
  const data = await humanRead(pool, async (q) => {
    const r = (await q.query(`SELECT * FROM wf.diag_reports WHERE id = $1 AND project_id = ANY($2::text[])`, [c.params[0], known])).rows[0];
    if (!r) return null;
    const gates = new Map<string, string>((await q.query(`SELECT id, mode FROM wf.gates WHERE id LIKE 'diagnosis\\_%'`)).rows.map((g) => [g.id, g.mode]));
    return { r, gates };
  });
  const want = c.url.searchParams.get("client");
  if (!data || (want !== null && want !== data.r.project_id)) return notFound(c, "report");
  const { r, gates } = data;
  const client = r.project_id as string;
  const content = obj(r.content), report = obj(content.report), intake = obj(content.intake);
  const failed = list(r.checks).filter((x) => obj(x).ok !== true).length;
  const files = list(intake.files).map(obj), suspicious = list(intake.suspicious).map(obj);
  const section = (key: keyof typeof SECTION_TITLES) => html`<h2>${SECTION_TITLES[key]}</h2>${key === "tryNext" ? html`<p><strong>Suggestions only: you decide.</strong></p>` : ""}
    ${list(report[key]).length ? html`<ul>${list(report[key]).map(obj).map((s) => html`<li>${outside(s.text)}${s.findingId ? html` · ${findingLink(client, r.run_id, s.findingId, "finding")}` : ""}${list(s.cites).map((x) => html` · ${evidenceLink(client, x)}`)}${comparisons(client, s.comparisons)}</li>`)}</ul>` : html`<p class="empty">Nothing here.</p>`}`;
  c.page(`Diagnosis report v${r.version}: ${client}`, html`
    <p>Company <a href="/diagnosis?client=${client}">${client}</a> · ${r.kind === "weekly" ? "weekly" : "one-off"} · made ${when(r.created_at)} · data as of ${outside(report.asOf ?? "not recorded")} · <a href="/diagnosis/runs/${client}/${r.run_id}">all findings of this run</a></p>
    <p>${outside(report.title ?? "(no title)")}</p>
    <p><strong>Summary</strong> ${outside(content.summary ?? "(no summary)")}</p>
    ${content.notice ? html`<p>${outside(content.notice)}</p>` : ""}
    ${failed ? html`<p class="warn">${failed} check(s) failed: see the checks below before you rely on this report.</p>` : ""}
    ${list(intake.consent).length ? html`<p class="warn">This run was not covered by the company's consent:</p>${items(list(intake.consent).map(outside))}` : ""}
    ${section("saw")}${section("uncertain")}${section("checkNext")}${section("tryNext")}
    <h2>Checks</h2>${checksTable(r.checks, gates)}
    <h2>Files this run was given</h2>${table(["File", "Records added", "Rows with errors", "Notes"], files.map((f) => [outside(f.name), amount(f.records, "count"), amount(f.errors, "count"), `${f.duplicate ? "already imported before " : ""}${f.truncated ? "cut at the row limit" : ""}` || "-"]))}
    <h2>Entries on file more than once</h2>${intake.duplicates ? duplicates(intake.duplicates) : html`<p class="empty">Not checked in this report.</p>`}
    ${suspicious.length ? html`<p class="warn">Some rows hold text that reads like an instruction to a machine. It was treated as data only:</p>${items(suspicious.map((s) => html`${outside(s.file)} row ${amount(s.row, "count")}`))}` : ""}`);
}

async function runPage(pool: Pool, clients: Clients, c: PageContext): Promise<void> {
  const [client, run] = [c.params[0]!, c.params[1]!];
  if (!(await clients()).includes(client)) return notFound(c, "client");
  const { rows, challenges, reports } = await humanRead(pool, async (q) => ({
    rows: (await q.query(
      `SELECT f.id, f.author_role, f.content, f.merged_from::text[] AS merged_from, v.verdict, v.level, v.reason
         FROM wf.diag_findings f LEFT JOIN LATERAL (SELECT * FROM wf.diag_verdicts x WHERE x.finding_id = f.id ORDER BY x.id DESC LIMIT 1) v ON true
        WHERE f.project_id = $1 AND f.run_id = $2 ORDER BY f.created_at, f.id`, [client, run])).rows,
    challenges: (await q.query(`SELECT c.finding_id, c.outcome, c.content FROM wf.diag_challenges c JOIN wf.diag_findings f ON f.id = c.finding_id WHERE f.project_id = $1 AND f.run_id = $2 ORDER BY c.id`, [client, run])).rows,
    reports: (await q.query(`SELECT id, version FROM wf.diag_reports WHERE project_id = $1 AND run_id = $2 ORDER BY version`, [client, run])).rows,
  }));
  if (!rows.length && !reports.length) return notFound(c, "run");
  const one = (f: (typeof rows)[number], n: number): Safe => {
    const x = obj(f.content);
    // Same rule as the database: merged while a finding that lists it is not rejected.
    const into = rows.find((m) => (m.merged_from as string[]).includes(f.id) && m.verdict !== "rejected");
    const figs: unknown[][] = [
      ...list(x.figures).map(obj).map((g) => [outside(g.label), amount(g.value, g.unit), evidenceLink(client, g)]),
      ...([["Impact", x.impact], ["Value over 12 months", x.twelveMonthValue]] as const).filter(([, v]) => v).map(([label, v]) => [html`${label}${obj(v).period ? html` (${outside(obj(v).period)})` : ""}`, amount(obj(v).value), evidenceLink(client, v)]),
      ...list(x.whatIfs).map(obj).map((w) => [html`What if: ${outside(w.case)}`, amount(w.value), evidenceLink(client, w)]),
      ...(x.breakEven ? [obj(x.breakEven)].map((b) => [html`Break-even: ${outside(b.label)}`, amount(b.value, b.unit), evidenceLink(client, b)]) : []),
    ];
    const against = challenges.filter((k) => k.finding_id === f.id);
    return html`<h2 id="f-${f.id}">Finding ${n}</h2>
      <p>${outside(x.claim)}</p>
      <p>Verdict: <strong>${f.verdict ? String(f.verdict).replace("_", " ") : "none yet"}</strong>${f.level ? ` (${f.level === "double" ? "checked by a second route" : "standard check"})` : ""}${f.reason ? html` · why: ${outside(f.reason)}` : ""}</p>
      ${into ? html`<p>Merged into ${findingLink(client, run, into.id, `finding ${rows.indexOf(into) + 1}`)}.</p>` : ""}
      ${f.merged_from.length ? html`<p>Merged from ${(f.merged_from as string[]).map((id) => html`${findingLink(client, run, id, `finding ${rows.findIndex((r) => r.id === id) + 1}`)} `)}</p>` : ""}
      <p>By ${f.author_role} · areas: ${outside(list(x.domains).join(", "))} · confidence: ${outside(x.confidence)} (${outside(x.confidenceReason)})</p>
      ${table(["Figure", "Value", "Evidence"], figs)}
      ${comparisons(client, x.comparisons)}
      ${x.recommendedAction ? html`<p>Suggestion (you decide): ${outside(x.recommendedAction)}</p>` : ""}
      ${list(x.unknowns).length ? html`<p>Not known:</p>${items(list(x.unknowns).map(outside))}` : ""}
      ${against.length ? html`<h3>Challenges</h3>${table(["Outcome", "The case against", "Evidence", "What would settle it"], against.map((k) => [k.outcome, outside(obj(k.content).counterCase), items(list(obj(k.content).evidence).map((e) => evidenceLink(client, e))), outside(obj(k.content).wouldSettleIt)]))}` : ""}`;
  };
  c.page(`Findings: ${client}`, html`<p>Company <a href="/diagnosis?client=${client}">${client}</a> · run ${run}${reports.map((r) => html` · <a href="/diagnosis/reports/${r.id}">report v${r.version}</a>`)}</p>
    ${rows.length ? rows.map((f, i) => one(f, i + 1)) : html`<p class="empty">No findings in this run.</p>`}`);
}

async function evidencePage(pool: Pool, clients: Clients, c: PageContext): Promise<void> {
  const [client, id] = [c.params[0]!, c.params[1]!];
  if (!(await clients()).includes(client)) return notFound(c, "client");
  const key = c.url.searchParams.get("key");
  const data = await humanRead(pool, async (q) => {
    const r = (await q.query(`SELECT run_id, tool, content FROM wf.diag_results WHERE id = $1 AND project_id = $2`, [id, client])).rows[0];
    if (!r) return null;
    const figure = key === null ? null : list(obj(r.content).figures).map(obj).find((f) => f.key === key);
    if (figure === undefined) return null;
    const ids = [...new Set(list(figure?.recordIds).filter((n): n is number => Number.isSafeInteger(n)))];
    const records = ids.length ? (await q.query(
      `SELECT r.row_no, r.type, r.data, s.file_name FROM wf.diag_records r JOIN wf.diag_sources s ON s.id = r.source_id
        WHERE r.project_id = $1 AND r.id = ANY($2::bigint[]) ORDER BY r.id LIMIT ${MAX_RECORDS}`, [client, ids])).rows : [];
    const deleted = ids.length ? (await q.query(
      `SELECT d.deleted_at, count(*)::int AS n FROM wf.diag_deletions d JOIN unnest($2::bigint[]) AS x(id) ON d.record_ids @> x.id
        WHERE d.project_id = $1 GROUP BY d.id, d.deleted_at ORDER BY d.id`, [client, ids])).rows : [];
    return { r, figure, cited: ids.length, records, deleted };
  });
  if (!data) return notFound(c, "evidence");
  const { r, figure, cited, records, deleted } = data;
  const gone = deleted.reduce((n, d) => n + (d.n as number), 0);
  const content = obj(r.content), calc = obj(content.calc), confidence = obj(content.confidence);
  c.page(`Evidence: ${client}`, html`<p>Company <a href="/diagnosis?client=${client}">${client}</a> · <a href="/diagnosis/runs/${client}/${r.run_id}">findings of this run</a></p>
    ${figure
      ? html`<p>${outside(figure.label)}: <strong>${amount(figure.value, figure.unit)}</strong>${figure.unknown ? html` · why it is unknown: ${outside(figure.unknown)}` : ""}</p>`
      : table(["Figure", "Value", "Evidence"], list(content.figures).map(obj).map((f) => [outside(f.label), amount(f.value, f.unit), evidenceLink(client, { resultId: id, key: f.key })]))}
    <p>Worked out by <code>${r.tool}</code> with ${Object.keys(obj(content.params)).length ? fields(content.params) : "no parameters"}</p>
    ${list(calc.inputs).length ? html`<p>Calculated from:</p>${items(list(calc.inputs).map(obj).map((i) => html`${outside(i.name)}: ${evidenceLink(client, i)}`))}` : ""}
    <p>Confidence: ${outside(confidence.level ?? "not recorded")} ${confidence.reason ? outside(confidence.reason) : ""}</p>
    ${list(content.assumptions).length ? html`<p>Assumes:</p>${items(list(content.assumptions).map(outside))}` : ""}
    ${list(content.notes).length ? html`<p>Notes:</p>${items(list(content.notes).map(outside))}` : ""}
    ${figure ? html`<h2>Records behind it</h2><p>${records.length} of ${cited} shown${cited - gone > MAX_RECORDS ? ` (the first ${MAX_RECORDS})` : records.length + gone < cited ? ": the others are not among this company's records" : ""}.</p>
      ${deleted.map((d) => html`<p class="warn">Source records deleted under the retention period on ${when(d.deleted_at).slice(0, 10)}: ${d.n} of ${cited}. The figure above is the one stored when the report was made; it can no longer be checked against those records.</p>`)}
      ${gone === cited && cited > 0 ? "" : table(["File", "Row", "Kind", "Record"], records.map((x) => [outside(x.file_name), x.row_no, x.type, fields(x.data)]))}` : ""}`);
}

/** The reading pages know no company the owner does not see (ADR-0055). */
const readable = (pool: Pool, clients: Clients): Clients => async () => {
  const { closed } = await companySight(pool);
  return (await clients()).filter((c) => !closed.has(c));
};

export const reportRoutes = (pool: Pool, all: Clients, clients: Clients = readable(pool, all)): DomainRoute[] => [
  { method: "GET", path: new RegExp(`^\\/diagnosis\\/reports\\/${UUID}$`), handler: (c) => reportPage(pool, clients, c) },
  { method: "GET", path: new RegExp(`^\\/diagnosis\\/runs\\/${PROJECT}\\/${UUID}$`), handler: (c) => runPage(pool, clients, c) },
  { method: "GET", path: new RegExp(`^\\/diagnosis\\/evidence\\/${PROJECT}\\/${UUID}$`), handler: (c) => evidencePage(pool, clients, c) },
];
