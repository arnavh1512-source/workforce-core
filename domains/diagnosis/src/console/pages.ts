import type { Pool } from "pg";
import { companySight, humanRead, NOT_SHOWN } from "../../../../src/console/db.ts";
import { html, table } from "../../../../src/console/html.ts";
import type { DomainPages, PageContext } from "../../../../src/console/pages.ts";
import { consentRoutes, consentWarning } from "./consent.ts";
import { deletionRoutes } from "./deletion.ts";
import { reportRoutes } from "./report.ts";
import { clientList, list, notFound, obj, outside, when, type Clients } from "./show.ts";
import { PendingUploads, toolLabel, uploadRoutes } from "./upload.ts";

/**
 * Diagnosis pages in the operator console (ADR-0033, ADR-0036). Every page
 * needs the console login. A person can import a file they have checked,
 * record or withdraw the client's consent, and delete a client's data
 * (ADR-0041): each as wf_human through a guarded function, audited. Nothing here sends, pays or approves anything.
 */
export type DiagnosisPagesOptions = { clients?: () => string[]; now?: () => Date };

async function overview(pool: Pool, clients: Clients, c: PageContext): Promise<void> {
  const all = await clients();
  const want = c.url.searchParams.get("client");
  if (want !== null && !all.includes(want)) return notFound(c, "client");
  const client = want ?? all[0];
  if (!client) return c.page("Money check-ups", html`<p class="empty">No companies yet.</p>`);
  const sight = await companySight(pool);
  const picker = html`<p>Company: ${all.map((p) => html`${p === client ? html`<strong>${p}</strong>` : html`<a href="/diagnosis?client=${p}">${p}</a>`}${sight.test.has(p) ? " (your test company)" : ""} `)}</p>`;
  const actions = html`<p><a href="/diagnosis/upload/${client}">Upload a file</a> · <a href="/diagnosis/consent/${client}">Consent</a> · <a href="/diagnosis/deletion/${client}">Deletion</a></p>`;
  if (sight.closed.has(client)) {
    const n = await humanRead(pool, async (q) => (await q.query(`SELECT (SELECT count(*)::int FROM wf.diag_reports WHERE project_id = $1) AS reports, (SELECT count(*)::int FROM wf.diag_sources WHERE project_id = $1) AS files`, [client])).rows[0]);
    return c.page(`Diagnosis: ${client}`, html`${await consentWarning(pool, client)}${picker}${actions}<p>${n.files} file(s) imported, ${n.reports} report(s) made. ${NOT_SHOWN}</p>`);
  }
  const { sources, reports } = await humanRead(pool, async (q) => ({
    sources: (await q.query(`SELECT tool, file_name, rows_read, errors, truncated, sha256, imported_by, imported_at FROM wf.diag_sources WHERE project_id = $1 ORDER BY id DESC LIMIT 200`, [client])).rows,
    reports: (await q.query(`SELECT id, run_id, kind, version, checks, created_at FROM wf.diag_reports WHERE project_id = $1 ORDER BY version DESC LIMIT 200`, [client])).rows,
  }));
  const errors = (xs: unknown) => {
    const es = list(xs).map(obj);
    return es.length ? html`<details><summary>${es.length}</summary><ul>${es.map((e) => html`<li>row ${outside(e.row)}${e.column ? html`, ${outside(e.column)}` : ""}: ${outside(e.problem)}</li>`)}</ul></details>` : "0";
  };
  c.page(`Diagnosis: ${client}`, html`${await consentWarning(pool, client)}${picker}
    ${actions}
    <h2>Reports</h2>${table(["Version", "Kind", "Made", "Checks", "Findings"], reports.map((r) => {
      const failed = list(r.checks).filter((x) => obj(x).ok !== true).length;
      return [html`<a href="/diagnosis/reports/${r.id}?client=${client}">v${r.version}</a>`, r.kind === "weekly" ? "weekly" : "one-off", when(r.created_at), failed ? html`<span class="warn">${failed} failed</span>` : list(r.checks).length ? "passed" : "not recorded", html`<a href="/diagnosis/runs/${client}/${r.run_id}">findings</a>`];
    }))}
    <h2>Imported files</h2><p>The same file (same fingerprint) is only ever counted once.</p>${table(["Kind", "File", "Rows read", "Errors", "Fingerprint", "Imported", "By"], sources.map((s) => [toolLabel(s.tool), outside(s.file_name), `${s.rows_read}${s.truncated ? " (cut at the row limit)" : ""}`, errors(s.errors), html`<code>${String(s.sha256).slice(0, 12)}</code>`, when(s.imported_at), s.imported_by]))}`);
}

export function diagnosisPages(pool: Pool, opts: DiagnosisPagesOptions = {}): DomainPages {
  const clients = clientList(pool, opts.clients);
  const now = opts.now ?? (() => new Date());
  const pending = new PendingUploads(now);
  return {
    domain: "diagnosis",
    nav: [["/diagnosis", "Money check-ups"]],
    routes: [
      { method: "GET", path: /^\/diagnosis$/, handler: (c) => overview(pool, clients, c) },
      ...uploadRoutes(pool, clients, pending),
      ...consentRoutes(pool, clients),
      ...deletionRoutes(pool, clients, (client) => pending.forget(client)),
      ...reportRoutes(pool, clients),
    ],
  };
}
