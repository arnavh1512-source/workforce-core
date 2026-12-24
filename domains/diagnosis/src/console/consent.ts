import type { Pool } from "pg";
import { BadRequest } from "../../../../src/console/body.ts";
import { humanAct, humanRead } from "../../../../src/console/db.ts";
import { csrfField, html, table, type Safe } from "../../../../src/console/html.ts";
import type { DomainRoute, PageContext } from "../../../../src/console/pages.ts";
import { items, masked, notFound, outside, PROJECT, when, type Clients } from "./show.ts";

/**
 * What a client agreed to (ADR-0041): the history, a form to record consent
 * and one to withdraw it. Nothing is filled in for the operator: what is
 * covered and both retention periods must be chosen. A record of a person's
 * act, not a check that the consent is legally good.
 */
type Status = { mode: "observe" | "enforce"; problems: string[] };
type Fields = ReadonlyMap<string, string[]>;

/** A refusal the database explains in our own words; any other error goes on to the console's error page. */
export function refusal(err: unknown, codes: readonly string[]): { refused: string } {
  const e = err as { code?: string; message?: string };
  if (e.code === undefined || !codes.includes(e.code)) throw err;
  return { refused: String(e.message) };
}

/** Required text from a form: masked, and refused when too long, never cut. */
export function text(f: Fields, name: string, label: string, max: number): string {
  const v = masked(f.get(name)?.[0] ?? "");
  if (!v) throw new BadRequest(`${label} is required`);
  if (v.length > max) throw new BadRequest(`${label} is at most ${max} characters`);
  return v;
}
function whole(f: Fields, name: string, label: string, min: number, max: number): number {
  const v = (f.get(name)?.[0] ?? "").trim();
  if (!/^\d{1,5}$/.test(v) || Number(v) < min || Number(v) > max) throw new BadRequest(`${label}: give a whole number from ${min} to ${max}`);
  return Number(v);
}
function yesNo(f: Fields, name: string, label: string): boolean {
  const v = f.get(name)?.[0];
  if (v !== "yes" && v !== "no") throw new BadRequest(`${label}: choose yes or no`);
  return v === "yes";
}

const statusOf = (pool: Pool, client: string): Promise<Status> => humanRead(pool, async (q) => (await q.query(`SELECT wf.diag_consent_status($1) AS s`, [client])).rows[0].s);

function warning(client: string, s: Status): Safe {
  return s.problems.length
    ? html`<p class="warn"><strong>No consent covers storing this company's records:</strong> ${s.problems.join("; ")}. ${s.mode === "enforce" ? "Files cannot be stored until it is recorded." : "Files can still be stored, and each time is noted in the audit log. Do not store a real company's file."} <a href="/diagnosis/consent/${client}">Consent</a></p>`
    : html``;
}
/** For the pages where files are stored or listed. Empty when consent covers storing. */
export const consentWarning = async (pool: Pool, client: string): Promise<Safe> => warning(client, await statusOf(pool, client));

const yesNoSelect = (name: string, label: string) => html`<label>${label} <select name="${name}" required><option value="">choose</option><option value="yes">yes</option><option value="no">no</option></select></label>`;

async function consentPage(pool: Pool, c: PageContext, client: string, notice?: Safe, status = 200): Promise<void> {
  const s = await statusOf(pool, client);
  const { rows, models } = await humanRead(pool, async (q) => ({
    rows: (await q.query(`SELECT * FROM wf.diag_consents WHERE project_id = $1 ORDER BY id DESC LIMIT 200`, [client])).rows,
    models: (await q.query(`SELECT model, days FROM wf.diag_model_retention ORDER BY days, model`)).rows,
  }));
  const yes = (v: unknown) => (v === null ? "-" : v ? "yes" : "no");
  c.page(`Consent: ${client}`, html`${notice ?? ""}${warning(client, s)}
    <p>Company <a href="/diagnosis?client=${client}">${client}</a> · <a href="/diagnosis/deletion/${client}">Deletion</a></p>
    <p>${rows[0]?.action === "granted" ? "The first row below is in force." : "No consent is in force."} This page records what the business told you. It does not check that the consent is legally valid.</p>
    ${table(["When", "What", "By whom in the business", "How it is evidenced", "Storing", "AI reading", "Provider may keep (days)", "Keep records (months)", "Keep reports (months)", "Recorded by"], rows.map((r) => [
      when(r.recorded_at), r.action, outside(r.agreed_by), outside(r.evidence), yes(r.covers_storing), yes(r.covers_ai), r.provider_retention_days ?? "-", r.keep_records_months ?? "-", r.keep_reports_months ?? "-", r.recorded_by]))}
    <h2>Record consent</h2><p>A new row replaces the one in force. Earlier rows stay as history.</p>
    <form method="post" action="/diagnosis/consent/${client}">${csrfField(c.csrf)}<input type="hidden" name="action" value="record">
      <label>Who in the business agreed (name and role) <input type="text" name="agreedBy" maxlength="200" required></label>
      <label>How it is evidenced, such as "signed letter 12 Dec" <input type="text" name="evidence" maxlength="300" required></label>
      ${yesNoSelect("storing", "They agreed to masked records being stored")}
      ${yesNoSelect("ai", "They agreed to an AI model reading masked records")}
      <label>Longest time an AI provider may keep what it is sent, in days (0 = not at all) <input type="number" name="providerDays" min="0" max="3650" required></label>
      ${items(models.map((m) => html`${m.model}: needs ${m.days} days`))}
      <label>Keep records for how many months after import <input type="number" name="recordsMonths" min="1" max="240" required></label>
      <label>Keep findings and reports for how many months <input type="number" name="reportsMonths" min="1" max="240" required></label>
      <button>Record consent</button></form>
    ${rows[0]?.action === "granted" ? html`<h2>Withdraw consent</h2>
    <p><strong>Withdrawing deletes nothing.</strong> What is stored stays until you delete it on the <a href="/diagnosis/deletion/${client}">deletion page</a>. A run that has already started is not stopped.</p>
    <form method="post" action="/diagnosis/consent/${client}">${csrfField(c.csrf)}<input type="hidden" name="action" value="withdraw">
      <label>Who in the business withdrew it (name and role) <input type="text" name="agreedBy" maxlength="200" required></label>
      <label>How it is evidenced <input type="text" name="evidence" maxlength="300" required></label>
      <button>Withdraw consent</button></form>` : ""}`, status);
}

export function consentRoutes(pool: Pool, clients: Clients): DomainRoute[] {
  const path = new RegExp(`^\\/diagnosis\\/consent\\/${PROJECT}$`);
  return [
    {
      method: "GET", path, handler: async (c) => {
        const client = c.params[0]!;
        return (await clients()).includes(client) ? consentPage(pool, c, client) : notFound(c, "client");
      },
    },
    {
      method: "POST", path, handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        const client = c.params[0]!;
        if (!(await clients()).includes(client)) return notFound(c, "client");
        const action = f.get("action")?.[0];
        if (action !== "record" && action !== "withdraw") throw new BadRequest("unknown choice in the form");
        const who = text(f, "agreedBy", "who in the business", 200), evidence = text(f, "evidence", "how it is evidenced", 300);
        const call: [string, unknown[]] = action === "withdraw"
          ? [`SELECT wf.diag_consent_withdraw($1, $2, $3, $4) AS id`, [client, c.operator, who, evidence]]
          : [`SELECT wf.diag_consent_record($1, $2, $3, $4, $5, $6, $7, $8, $9) AS id`, [client, c.operator, who, evidence,
            yesNo(f, "storing", "storing records"), yesNo(f, "ai", "AI reading"), whole(f, "providerDays", "days an AI provider may keep what it is sent", 0, 3650),
            whole(f, "recordsMonths", "months to keep records", 1, 240), whole(f, "reportsMonths", "months to keep reports", 1, 240)]];
        const done = await humanAct(pool, async (q) => ({ id: Number((await q.query(...call)).rows[0].id) })).catch((err: unknown) => refusal(err, ["WF137"]));
        if ("refused" in done) return consentPage(pool, c, client, html`<p class="warn">Not done: ${done.refused}.</p>`, 409);
        await c.audit(action === "record" ? "diagnosis_consent_record" : "diagnosis_consent_withdraw", client, { consent: done.id });
        c.redirect(`/diagnosis/consent/${client}`);
      },
    },
  ];
}
