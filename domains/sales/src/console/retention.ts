import type { Pool } from "pg";
import { CLOSED_PAGE, companySight, humanAct, humanRead } from "../../../../src/console/db.ts";
import { csrfField, html, table, untrusted, type Safe } from "../../../../src/console/html.ts";
import type { DomainRoute, PageContext } from "../../../../src/console/pages.ts";
import { maskContacts } from "../contact.ts";

/**
 * Deleting Sales leads (ADR-0040): the client's periods, what is old enough
 * to go, the run, one lead on request, and the log. The page always shows
 * what would be deleted first; the run names that exact preview, and the
 * database refuses it if anything changed since. Only a person gets here.
 */
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const PROJECT = "([a-z][a-z0-9-]{1,40})";
const WHY: Record<string, string> = {
  WF118: "Say why (it is kept in the log).",
  WF120: "No such lead for this company.",
  WF140: "No period is chosen for this company, so nothing is deleted.",
  WF141: "Something changed since you looked, so nothing was deleted. Look again below.",
  WF142: "The pipeline is working on this lead right now. Nothing was deleted; try again in a few minutes.",
  WF143: "The reason is kept, so it must not name the lead. Nothing was deleted.",
};
const refusal = (err: unknown): Safe | null => {
  const code = (err as { code?: string }).code ?? "";
  return WHY[code] ? html`<p class="warn">${WHY[code]} (${code})</p>` : null;
};
const first = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";
const reasonOf = (f: Map<string, string[]>) => maskContacts(first(f, "reason").trim()).slice(0, 300);

type Counts = Record<string, number>;
const LABEL: Record<string, string> = {
  leads: "Leads", facts: "Facts", drafts: "Drafts", events: "History entries", uploaded_lists: "Uploaded lead lists (whole files)",
  send_records_kept: "Send records kept (when and how, not to whom)", do_not_contact_added: "Do-not-contact entries added",
};
const countsTable = (c: Counts): Safe => table(["What", "How many"], Object.entries(LABEL).filter(([k]) => c[k] !== undefined).map(([k, v]) => [v, c[k]]));
const summary = (c: Counts) => Object.entries(LABEL).filter(([k]) => c[k]).map(([k, v]) => `${v}: ${c[k]}`).join("; ") || "nothing";
const REASON = html`<label>Why (required; kept in the log, so do not name anyone) <input type="text" name="reason" maxlength="300" required></label>`;
const NOT_REACHED = html`<p>Not reached: database backups, exports, and records of agent tasks (checkpoints, outputs, messages). See docs/compliance-assumptions.md. Do-not-contact entries are always kept.</p>`;

type Preview = { configured: boolean; as_of: string; fingerprint: string; no_reply_leads: number; replied_leads: number; in_use_skipped: number; counts: Counts };
type Settings = { no_reply_days: number | null; replied_days: number | null; changed_by: string; change_note: string };

async function retentionPage(pool: Pool, c: PageContext, project: string, notice?: Safe): Promise<void> {
  const { s, v, log } = await humanRead(pool, async (q) => ({
    s: (await q.query(`SELECT no_reply_days, replied_days, changed_by, change_note FROM wf.sales_retention_settings WHERE project_id = $1`, [project])).rows[0] as Settings | undefined,
    v: (await q.query(`SELECT wf.sales_retention_preview($1) AS r`, [project])).rows[0].r as Preview,
    log: (await q.query(`SELECT kind, operator, reason, counts, at FROM wf.sales_deletions WHERE project_id = $1 ORDER BY id DESC LIMIT 50`, [project])).rows,
  }));
  const days = (d: number | null | undefined) => (d ? `${d} days` : "not chosen: never deleted");
  const nothing = v.configured && v.counts.leads === 0 && v.counts.uploaded_lists === 0;
  c.page(`Retention: ${project}`, html`${notice ?? ""}
    <p><a href="/sales?client=${project}">Board</a></p>
    <h2>Periods</h2>
    <p>Leads with no reply (including leads never contacted): <strong>${days(s?.no_reply_days)}</strong>. Leads that replied, were won or were lost: <strong>${days(s?.replied_days)}</strong>.${s ? html` Set by ${s.changed_by}: ${untrusted(s.change_note)}` : ""}</p>
    <p>Age counts from the last thing recorded about the lead. Uploaded lead lists hold full phone numbers; whole lists go by the shorter period. Nothing is deleted on its own: a person runs it here. How long to keep leads is your decision (assumed and flagged, not legal advice).</p>
    <form method="post" action="/sales/retention/${project}">${csrfField(c.csrf)}
      <label>No reply: days to keep (empty: never delete) <input type="number" name="noReply" min="1" max="3650" value="${s?.no_reply_days ?? ""}"></label>
      <label>Replied, won or lost: days to keep (empty: never delete) <input type="number" name="replied" min="1" max="3650" value="${s?.replied_days ?? ""}"></label>
      ${REASON}<button>Save periods</button></form>
    <h2>What would be deleted now</h2>
    ${!v.configured ? html`<p class="empty">No period is chosen, so nothing will ever be deleted.</p>`
      : html`<p>${v.no_reply_leads} lead(s) with no reply and ${v.replied_leads} with a reply or outcome are past their period.${v.in_use_skipped ? ` ${v.in_use_skipped} more are being worked on and are skipped.` : ""}</p>${countsTable(v.counts)}
        ${nothing ? html`<p class="empty">Nothing is old enough to delete.</p>` : html`<form method="post" action="/sales/retention/${project}/run">${csrfField(c.csrf)}<input type="hidden" name="asOf" value="${v.as_of}"><input type="hidden" name="fingerprint" value="${v.fingerprint}">
          ${REASON}<p class="warn">This cannot be undone.</p><button>Delete exactly this</button></form>`}`}
    ${NOT_REACHED}
    <h2>Deletions so far</h2>${table(["When", "Kind", "By", "Why", "What"], log.map((d) => [new Date(d.at).toISOString(), d.kind === "request" ? "one lead, on request" : "past its period", d.operator, untrusted(d.reason), summary(d.counts)]))}`);
}

async function erasePage(pool: Pool, c: PageContext, id: string, notice?: Safe): Promise<void> {
  const data = await humanRead(pool, async (q) => {
    const l = (await q.query(`SELECT project_id, business_name FROM wf.sales_leads WHERE id = $1`, [id])).rows[0];
    if (!l) return null;
    return { l, v: (await q.query(`SELECT wf.sales_lead_erase_preview($1, $2) AS r`, [l.project_id, id])).rows[0].r as { counts: Counts; fingerprint: string; in_use: boolean; other_leads: string[] } };
  });
  if (!data) return c.page("No such lead", html`<p class="warn">No such lead.</p>`, 404);
  if ((await companySight(pool)).closed.has(data.l.project_id)) return c.page("Not shown", CLOSED_PAGE, 403);
  const { l, v } = data;
  c.page("Delete one lead's data", html`${notice ?? ""}
    <p>Use this when a business asks you to delete what is kept about it: <a href="/sales/leads/${id}">${untrusted(l.business_name)}</a> (company ${l.project_id}).</p>
    ${countsTable(v.counts)}
    <p>It also goes on the do-not-contact list, as hashes, so a later import cannot make it contactable again.</p>
    ${v.counts.uploaded_lists ? html`<p class="warn">Uploaded lists cannot be searched for one business, so all ${v.counts.uploaded_lists} of this company's uploaded lists are deleted. Leads already imported from them stay.</p>` : ""}
    ${v.other_leads.length ? html`<p class="warn">Other leads share its number or email. They are kept but marked do-not-contact. Delete each one too if the request covers it: ${v.other_leads.map((o, i) => html`<a href="/sales/leads/${o}/erase">lead ${i + 1}</a> `)}</p>` : ""}
    ${v.in_use ? html`<p class="warn">The pipeline is working on this lead right now. Try again in a few minutes.</p>` : html`<form method="post" action="/sales/leads/${id}/erase">${csrfField(c.csrf)}<input type="hidden" name="fingerprint" value="${v.fingerprint}">
      ${REASON}<p class="warn">This cannot be undone.</p><button>Delete this lead's data</button></form>`}
    ${NOT_REACHED}`);
}

/** Days from a form: empty means "never", anything but a whole number from 1 to 3650 is refused. */
export function daysField(raw: string): number | null | "bad" {
  const t = raw.trim();
  if (!t) return null;
  return /^\d{1,4}$/.test(t) && Number(t) >= 1 && Number(t) <= 3650 ? Number(t) : "bad";
}

export function retentionRoutes(pool: Pool): DomainRoute[] {
  return [
    { method: "GET", path: new RegExp(`^\\/sales\\/retention\\/${PROJECT}$`), handler: (c) => retentionPage(pool, c, c.params[0]!) },
    {
      method: "POST", path: new RegExp(`^\\/sales\\/retention\\/${PROJECT}$`), handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        const project = c.params[0]!;
        const noReply = daysField(first(f, "noReply")), replied = daysField(first(f, "replied"));
        if (noReply === "bad" || replied === "bad") return retentionPage(pool, c, project, html`<p class="warn">Give whole days from 1 to 3650, or leave the field empty.</p>`);
        try {
          await humanAct(pool, (q) => q.query(`SELECT wf.sales_retention_set($1, $2, $3, $4, $5)`, [project, noReply, replied, c.operator, reasonOf(f)]));
        } catch (err) {
          const why = refusal(err);
          if (!why) throw err;
          return retentionPage(pool, c, project, why);
        }
        await c.audit("sales_retention_settings", project, { noReplyDays: noReply, repliedDays: replied });
        c.redirect(`/sales/retention/${project}`);
      },
    },
    {
      method: "POST", path: new RegExp(`^\\/sales\\/retention\\/${PROJECT}\\/run$`), handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        const project = c.params[0]!;
        const asOf = first(f, "asOf");
        if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+[+-]\d{2}:\d{2}$/.test(asOf)) return retentionPage(pool, c, project, html`<p class="warn">${WHY.WF141} (WF141)</p>`);
        let counts: Counts;
        try {
          counts = await humanAct(pool, async (q) => (await q.query(`SELECT wf.sales_retention_run($1, $2, $3, $4, $5) AS r`, [project, asOf, first(f, "fingerprint"), c.operator, reasonOf(f)])).rows[0].r);
        } catch (err) {
          const why = refusal(err);
          if (!why) throw err;
          return retentionPage(pool, c, project, why);
        }
        await c.audit("sales_retention_run", project, counts);
        c.redirect(`/sales/retention/${project}`);
      },
    },
    { method: "GET", path: new RegExp(`^\\/sales\\/leads\\/${UUID}\\/erase$`), handler: (c) => erasePage(pool, c, c.params[0]!) },
    {
      method: "POST", path: new RegExp(`^\\/sales\\/leads\\/${UUID}\\/erase$`), handler: async (c) => {
        const f = await c.form();
        if (!f) return;
        const id = c.params[0]!;
        const owner = await humanRead(pool, async (q) => (await q.query(`SELECT project_id FROM wf.sales_leads WHERE id = $1`, [id])).rows[0]?.project_id as string | undefined);
        if (owner && (await companySight(pool)).closed.has(owner)) return c.page("Not shown", CLOSED_PAGE, 403);
        let done: { project: string; counts: Counts };
        try {
          done = await humanAct(pool, async (q) => {
            const project = (await q.query(`SELECT project_id FROM wf.sales_leads WHERE id = $1`, [id])).rows[0]?.project_id ?? "";
            return { project, counts: (await q.query(`SELECT wf.sales_lead_erase($1, $2, $3, $4, $5) AS r`, [project, id, first(f, "fingerprint"), c.operator, reasonOf(f)])).rows[0].r };
          });
        } catch (err) {
          const why = refusal(err);
          if (!why) throw err;
          return erasePage(pool, c, id, why);
        }
        // The client, not the lead: the audit log is never deleted from.
        await c.audit("sales_lead_erased", done.project, done.counts);
        c.redirect(`/sales/retention/${done.project}`);
      },
    },
  ];
}
