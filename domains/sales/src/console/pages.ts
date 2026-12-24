import type { Pool } from "pg";
import { CLOSED_PAGE, companySight, humanAct, humanRead } from "../../../../src/console/db.ts";
import { csrfField, html, table, untrusted, type Safe } from "../../../../src/console/html.ts";
import type { DomainPages, PageContext } from "../../../../src/console/pages.ts";
import { boardRoutes } from "./board.ts";
import { retentionRoutes } from "./retention.ts";

/**
 * Sales pages in the operator console (Sales batches 6 and 7; ADR-0033).
 * Every page needs the console login; every change is a form with the CSRF
 * token, runs as wf_human through the Sales functions, and is audited.
 * Nothing here sends: "I sent it manually" records what the owner did
 * outside the system, and only when the client's send gate is on.
 */
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const PROJECT = "([a-z][a-z0-9-]{1,40})";
const WHY: Record<string, string> = {
  WF116: "That step is not allowed from the draft's current state.",
  WF117: "This lead is on the do-not-contact list.",
  WF118: "Something required is missing (who, why, or the draft changed since you opened it).",
  WF119: "The draft failed a check that blocks.",
  WF120: "No such draft or lead for this company.",
  WF121: "Sending is switched off for this company. Turn it on in the send settings first.",
  WF122: "A send limit (daily cap or quiet hours) is enforced and was reached.",
};
const refusal = (err: unknown): string | null => {
  const code = (err as { code?: string }).code ?? "";
  return WHY[code] ? `${WHY[code]} (${code})` : null;
};
const first = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";

type DraftRow = { id: string; project_id: string; lead_id: string; version: number; channel: string; body: string; content_hash: string; checks: Array<{ check: string; ok: boolean; problems: string[] }>; claims: Array<{ text: string; basis: Record<string, unknown> }>; status: string; decided_by: string | null; sent_by: string | null; sent_at: string | null; business_name: string; lead_status: string };
type Settings = { enabled: boolean; daily_cap: number; quiet_start: string; quiet_end: string; time_zone: string; changed_by: string; changed_at: string; change_note: string } | null;

/** A check's mode in words; a check with no rule of its own blocks. */
export const ruleWords = (mode: string | undefined) => (mode === "observe" ? "only warns" : "blocks");

export function checksTable(checks: DraftRow["checks"], gates: Map<string, string>): Safe {
  return table(["Check", "Result", "Rule", "Problems"], checks.map((c) => [c.check, c.ok ? html`<span class="ok">passed</span>` : html`<span class="warn">failed</span>`, ruleWords(gates.get(c.check.replace(".", "_"))), c.problems.length ? untrusted(c.problems.join("; ")) : "-"]));
}

/** ADR-0055: a company's own draft is neither shown nor decided here. */
async function closedDraft(pool: Pool, id: string): Promise<boolean> {
  const project = await humanRead(pool, async (q) => (await q.query(`SELECT project_id FROM wf.sales_drafts WHERE id = $1`, [id])).rows[0]?.project_id as string | undefined);
  return !!project && (await companySight(pool)).closed.has(project);
}

async function draftPage(pool: Pool, c: PageContext, id: string, notice?: Safe): Promise<void> {
  const data = await humanRead(pool, async (q) => {
    const d = (await q.query(`SELECT d.*, l.business_name, l.status AS lead_status FROM wf.sales_drafts d JOIN wf.sales_leads l ON l.id = d.lead_id WHERE d.id = $1`, [id])).rows[0] as DraftRow | undefined;
    if (!d) return null;
    const s = (await q.query(`SELECT enabled, daily_cap, quiet_start::text, quiet_end::text, time_zone, changed_by, changed_at, change_note FROM wf.sales_send_settings WHERE project_id = $1`, [d.project_id])).rows[0] as Settings ?? null;
    const gates = new Map<string, string>((await q.query(`SELECT id, mode FROM wf.gates WHERE id LIKE 'sales\\_%'`)).rows.map((r) => [r.id, r.mode]));
    return { d, s, gates };
  });
  if (!data) return c.page("No such draft", html`<p class="warn">No such draft.</p>`, 404);
  if ((await companySight(pool)).closed.has(data.d.project_id)) return c.page("Not shown", CLOSED_PAGE, 403);
  const { d, s, gates } = data;
  const failed = d.checks.filter((x) => !x.ok);
  const actions: Safe[] = [];
  if (d.status === "draft") {
    actions.push(html`<form method="post" action="/sales/drafts/${d.id}/decide">${csrfField(c.csrf)}<input type="hidden" name="hash" value="${d.content_hash}">
      <label>Note <input type="text" name="note" maxlength="300"></label>
      <button name="decision" value="approve">Approve this exact text</button> <button name="decision" value="reject">Reject</button></form>`);
    if (failed.length) actions.push(html`<p class="warn">${failed.length} check(s) failed. Those checks only warn unless shown otherwise: you can still approve, and the failure is recorded.</p>`);
  }
  if (d.status === "approved") {
    actions.push(s?.enabled
      ? html`<form method="post" action="/sales/drafts/${d.id}/sent">${csrfField(c.csrf)}<p>Send this yourself (copy the text above), then record it here. The system never sends anything.</p><button>I sent it manually</button></form>`
      : html`<p class="warn">Sending is switched off for this company, so a send cannot be recorded. <a href="/sales/settings/${d.project_id}">Send settings</a></p>`);
  }
  c.page(`Draft v${d.version} for ${d.business_name}`, html`${notice ?? ""}
    <p>Company ${d.project_id} · lead <a href="/sales/leads/${d.lead_id}">${d.business_name}</a> (${d.lead_status}) · channel ${d.channel} · status <strong>${d.status}</strong>${d.decided_by ? html` · decided by ${d.decided_by}` : ""}${d.sent_by ? html` · marked sent by ${d.sent_by} at ${String(d.sent_at)}` : ""}</p>
    <h2>Text (written by an agent from outside content: read it before you approve)</h2><pre>${untrusted(d.body)}</pre>
    <h2>Claims</h2>${table(["Claim", "Basis"], d.claims.map((x) => [untrusted(x.text), JSON.stringify(x.basis)]))}
    <h2>Checks</h2>${checksTable(d.checks, gates)}
    ${actions}`);
}

async function settingsPage(pool: Pool, c: PageContext, project: string, notice?: Safe): Promise<void> {
  const s = await humanRead(pool, async (q) => (await q.query(`SELECT enabled, daily_cap, quiet_start::text, quiet_end::text, time_zone, changed_by, changed_at, change_note FROM wf.sales_send_settings WHERE project_id = $1`, [project])).rows[0] as Settings ?? null);
  const cur = s ?? { enabled: false, daily_cap: 10, quiet_start: "21:00:00", quiet_end: "09:00:00", time_zone: "Asia/Kolkata" };
  c.page(`Send settings: ${project}`, html`${notice ?? ""}
    <p>Sending is <strong>${cur.enabled ? "ON" : "OFF"}</strong>${s ? html` (changed by ${s.changed_by}: ${untrusted(s.change_note)})` : " (default: off)"}. When it is off, nothing can be recorded as sent.</p>
    <p>Daily cap and quiet hours are checked. While that rule only warns, a breach is recorded, not refused. Outreach rules (TRAI, DPDP, WhatsApp Business policy) are assumed and flagged, not legal advice: see docs/compliance-assumptions.md.</p>
    <form method="post" action="/sales/settings/${project}">${csrfField(c.csrf)}
      <label><input type="checkbox" name="enabled" value="1" ${cur.enabled ? html`checked` : ""}> Allow recording manual sends for this company</label>
      <label>Daily cap <input type="number" name="cap" min="1" max="100" value="${cur.daily_cap}"></label>
      <label>Quiet hours from <input type="text" name="quietStart" value="${cur.quiet_start.slice(0, 5)}" pattern="[0-2][0-9]:[0-5][0-9]"> to <input type="text" name="quietEnd" value="${cur.quiet_end.slice(0, 5)}" pattern="[0-2][0-9]:[0-5][0-9]"></label>
      <label>Time zone <input type="text" name="tz" value="${cur.time_zone}"></label>
      <label>Why (required) <input type="text" name="note" maxlength="300" required></label>
      <button>Save</button></form>`);
}

export function salesPages(pool: Pool, extra: DomainPages["routes"] = []): DomainPages {
  return {
    domain: "sales",
    nav: [["/sales", "Sales leads"]],
    routes: [
      { method: "GET", path: new RegExp(`^\\/sales\\/drafts\\/${UUID}$`), handler: (c) => draftPage(pool, c, c.params[0]!) },
      {
        method: "POST", path: new RegExp(`^\\/sales\\/drafts\\/${UUID}\\/decide$`), handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          const id = c.params[0]!;
          if (await closedDraft(pool, id)) return c.page("Not shown", CLOSED_PAGE, 403);
          const decision = first(f, "decision");
          if (decision !== "approve" && decision !== "reject") return draftPage(pool, c, id, html`<p class="warn">Choose approve or reject.</p>`);
          try {
            await humanAct(pool, async (q) => {
              const p = (await q.query(`SELECT project_id FROM wf.sales_drafts WHERE id = $1`, [id])).rows[0]?.project_id;
              await q.query(`SELECT wf.sales_draft_decide($1, $2, $3, $4, $5, $6)`, [p ?? "", id, c.operator, first(f, "hash"), decision, first(f, "note").slice(0, 300)]);
            });
          } catch (err) {
            const why = refusal(err);
            if (!why) throw err;
            return draftPage(pool, c, id, html`<p class="warn">${why}</p>`);
          }
          await c.audit(`sales_draft_${decision}`, id, {});
          c.redirect(`/sales/drafts/${id}`);
        },
      },
      {
        method: "POST", path: new RegExp(`^\\/sales\\/drafts\\/${UUID}\\/sent$`), handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          const id = c.params[0]!;
          if (await closedDraft(pool, id)) return c.page("Not shown", CLOSED_PAGE, 403);
          try {
            await humanAct(pool, async (q) => {
              const p = (await q.query(`SELECT project_id FROM wf.sales_drafts WHERE id = $1`, [id])).rows[0]?.project_id;
              await q.query(`SELECT wf.sales_mark_sent_manually($1, $2, $3)`, [p ?? "", id, c.operator]);
            });
          } catch (err) {
            const why = refusal(err);
            if (!why) throw err;
            return draftPage(pool, c, id, html`<p class="warn">${why}</p>`);
          }
          await c.audit("sales_marked_sent_manually", id, {});
          c.redirect(`/sales/drafts/${id}`);
        },
      },
      { method: "GET", path: new RegExp(`^\\/sales\\/settings\\/${PROJECT}$`), handler: (c) => settingsPage(pool, c, c.params[0]!) },
      {
        method: "POST", path: new RegExp(`^\\/sales\\/settings\\/${PROJECT}$`), handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          const project = c.params[0]!;
          const cap = Number(first(f, "cap"));
          const time = /^([01]\d|2[0-3]):[0-5]\d$/;
          if (!Number.isInteger(cap) || cap < 1 || cap > 100 || !time.test(first(f, "quietStart")) || !time.test(first(f, "quietEnd")) || !first(f, "note").trim()) {
            return settingsPage(pool, c, project, html`<p class="warn">Give a cap from 1 to 100, quiet hours as HH:MM, and a reason.</p>`);
          }
          try {
            await humanAct(pool, (q) => q.query(`SELECT wf.sales_send_settings_set($1, $2, $3, $4, $5, $6, $7, $8)`, [project, first(f, "enabled") === "1", cap, first(f, "quietStart"), first(f, "quietEnd"), first(f, "tz"), c.operator, first(f, "note").slice(0, 300)]));
          } catch (err) {
            const why = refusal(err);
            if (!why) throw err;
            return settingsPage(pool, c, project, html`<p class="warn">${why}</p>`);
          }
          await c.audit("sales_send_settings", project, { enabled: first(f, "enabled") === "1", cap });
          c.redirect(`/sales/settings/${project}`);
        },
      },
      ...boardRoutes(pool),
      ...retentionRoutes(pool),
      ...extra,
    ],
  };
}
