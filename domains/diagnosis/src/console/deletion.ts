import type { Pool } from "pg";
import { BadRequest } from "../../../../src/console/body.ts";
import { humanAct, humanRead } from "../../../../src/console/db.ts";
import { csrfField, html, table, type Safe } from "../../../../src/console/html.ts";
import type { DomainRoute, PageContext } from "../../../../src/console/pages.ts";
import { refusal, text } from "./consent.ts";
import { notFound, obj, outside, PROJECT, when, type Clients } from "./show.ts";

/**
 * Deleting a client's Diagnosis data (ADR-0041). The page is the preview; it
 * deletes nothing. The retention form carries the preview's time and mark, so
 * the database deletes exactly what was shown or refuses. Erasing a whole
 * client needs its id typed again. No agent, worker or schedule can do either.
 */
const TABLES = [["sources", "Imported files (the entries)"], ["records", "Records from those files"], ["results", "Calculated results"], ["findings", "Findings"], ["challenges", "Challenges"], ["verdicts", "Verdicts"], ["reports", "Reports"], ["consents", "Consent history"]] as const;
type Counts = Record<string, number>;
type Preview = { asOf: string; recordsMonths: number | null; reportsMonths: number | null; due: Counts; all: Counts; mark: string };
const total = (c: Counts) => TABLES.reduce((n, [k]) => n + Number(c[k] ?? 0), 0);
const summary = (c: Counts): string => TABLES.filter(([k]) => Number(c[k] ?? 0) > 0).map(([k]) => `${c[k]} ${k}`).join(", ") || "nothing";

async function deletionPage(pool: Pool, c: PageContext, client: string, notice?: Safe, status = 200): Promise<void> {
  const { p, log } = await humanRead(pool, async (q) => ({
    p: (await q.query(`SELECT wf.diag_deletion_preview($1) AS p`, [client])).rows[0].p as Preview,
    log: (await q.query(`SELECT kind, counts, reason, deleted_by, deleted_at FROM wf.diag_deletions WHERE project_id = $1 ORDER BY id DESC LIMIT 200`, [client])).rows,
  }));
  const reason = html`<label>Why (no names or details of the company's data: this stays in the log) <input type="text" name="reason" maxlength="500" required></label>`;
  c.page(`Deletion: ${client}`, html`${notice ?? ""}
    <p>Company <a href="/diagnosis?client=${client}">${client}</a> · <a href="/diagnosis/consent/${client}">Consent</a></p>
    <p>Nothing is deleted by itself, and nothing on this page is deleted until you press a button. Deleting cannot be undone.</p>
    <p class="warn">Not reached: database backups and server logs, the audit log (it holds the fingerprint of each imported file, not its contents), and whatever an AI provider kept.</p>
    <h2>What is due now</h2>
    ${p.recordsMonths === null
      ? html`<p>No retention periods have been recorded for this company, so nothing falls due. <a href="/diagnosis/consent/${client}">Record them with the consent</a>.</p>`
      : html`<p>Records are kept ${p.recordsMonths} months after import; findings and reports ${p.reportsMonths} months after the run's last step. Worked out at ${when(new Date(p.asOf))}.</p>`}
    ${table(["What", "Due now", "Stored in all"], TABLES.map(([k, label]) => [label, p.due[k] ?? 0, p.all[k] ?? 0]))}
    ${total(p.due) > 0 ? html`<p>If records go before the reports made from them, the reports stay, with their figures. Their evidence pages will say the source records were deleted, and when.</p>
    <form method="post" action="/diagnosis/deletion/${client}">${csrfField(c.csrf)}<input type="hidden" name="action" value="retention"><input type="hidden" name="asOf" value="${p.asOf}"><input type="hidden" name="mark" value="${p.mark}">
      ${reason}<button>Delete what is due: ${summary(p.due)}</button></form>` : html`<p class="empty">Nothing is due.</p>`}
    <h2>Erase this company</h2>
    ${total(p.all) > 0 ? html`<p>Deletes everything Diagnosis holds for ${client}: ${summary(p.all)}. The consent history goes too. Only an entry in the log below stays. Other parts of the system (Sales, Shopify BI, the inbound responder) are not touched.</p>
    <form method="post" action="/diagnosis/deletion/${client}">${csrfField(c.csrf)}<input type="hidden" name="action" value="erase">
      ${reason}<label>Type the company's id again <input type="text" name="typed" autocomplete="off" required></label><button>Erase everything for this company</button></form>` : html`<p class="empty">Nothing is stored for this company.</p>`}
    <h2>Deletions so far</h2>${table(["When", "What", "Deleted", "Why", "By"], log.map((d) => [when(d.deleted_at), d.kind === "erase" ? "whole company" : "retention period", summary(obj(d.counts) as Counts), outside(d.reason), d.deleted_by]))}`, status);
}

/** forget: drops this client's uploads that wait for a decision in this console's memory. */
export function deletionRoutes(pool: Pool, clients: Clients, forget: (client: string) => void): DomainRoute[] {
  const path = new RegExp(`^\\/diagnosis\\/deletion\\/${PROJECT}$`);
  return [
    {
      method: "GET", path, handler: async (c) => {
        const client = c.params[0]!;
        return (await clients()).includes(client) ? deletionPage(pool, c, client) : notFound(c, "client");
      },
    },
    {
      method: "POST", path, handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        const client = c.params[0]!;
        if (!(await clients()).includes(client)) return notFound(c, "client");
        const action = f.get("action")?.[0], why = text(f, "reason", "the reason", 500);
        let call: [string, unknown[]];
        if (action === "retention") {
          const asOf = f.get("asOf")?.[0] ?? "", mark = f.get("mark")?.[0] ?? "";
          if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?[+-]\d\d:\d\d$/.test(asOf) || Number.isNaN(Date.parse(asOf)) || !/^[0-9a-f]{32}$/.test(mark)) throw new BadRequest("look at the preview first");
          call = [`SELECT wf.diag_retention_run($1, $2, $3, $4::timestamptz, $5) AS counts`, [client, c.operator, why, asOf, mark]];
        } else if (action === "erase") {
          call = [`SELECT wf.diag_erase_client($1, $2, $3, $4) AS counts`, [client, c.operator, why, (f.get("typed")?.[0] ?? "").trim()]];
        } else throw new BadRequest("unknown choice in the form");
        const done = await humanAct(pool, async (q) => ({ counts: (await q.query(...call)).rows[0].counts as Counts })).catch((err: unknown) => refusal(err, ["WF137", "WF138"]));
        if ("refused" in done) return deletionPage(pool, c, client, html`<p class="warn">Nothing was deleted: ${done.refused}.</p>`, 409);
        if (action === "erase") forget(client);
        await c.audit(`diagnosis_delete_${action}`, client, { counts: done.counts });
        c.redirect(`/diagnosis/deletion/${client}`);
      },
    },
  ];
}
