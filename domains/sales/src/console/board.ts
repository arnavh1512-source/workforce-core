import type { Pool } from "pg";
import { CLOSED_PAGE, companySight, NOT_SHOWN, humanAct, humanRead } from "../../../../src/console/db.ts";
import { csrfField, html, table, untrusted, type Safe } from "../../../../src/console/html.ts";
import type { DomainRoute, PageContext } from "../../../../src/console/pages.ts";
import { CHECK_LABEL, type SiteAudit } from "../audit.ts";
import { localDate, mondayOf, weeklyDigest, type DigestEvent } from "../digest.ts";
import type { LeadScore } from "../score.ts";

/**
 * Sales batch 7: the pipeline board, lead detail and the weekly digest.
 * Reads run read-only as wf_human. The only changes here are a person's:
 * recording a reply or outcome, and adding a lead to the do-not-contact list
 * (by its stored hash or domain; the raw number is never typed or shown).
 */
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
const PROJECT = "([a-z][a-z0-9-]{1,40})";
export const COLUMNS = ["new", "researched", "audited", "scored", "drafted", "approved", "sent_manually", "replied", "won", "lost", "do_not_contact"] as const;
const first = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";

async function projects(pool: Pool): Promise<string[]> {
  // A client whose leads were all deleted keeps its page, its periods and its log.
  return humanRead(pool, async (q) => (await q.query(`SELECT project_id FROM wf.sales_leads UNION SELECT project_id FROM wf.sales_deletions ORDER BY project_id`)).rows.map((r) => r.project_id));
}
const picker = (all: string[], current: string | null, path: (p: string) => string, test: ReadonlySet<string> = new Set()): Safe =>
  all.length ? html`<p>Client: ${all.map((p) => html`${p === current ? html`<strong>${p}</strong>` : html`<a href="${path(p)}">${p}</a>`}${test.has(p) ? " (your test company)" : ""} `)}</p>` : html`<p class="empty">No leads yet.</p>`;

async function board(pool: Pool, c: PageContext): Promise<void> {
  const all = await projects(pool);
  const want = c.url.searchParams.get("client");
  const project = want && all.includes(want) ? want : (all[0] ?? null);
  if (!project) return c.page("Sales", html`<p class="empty">No leads yet. Leads come from a directory search or your own CSV.</p>`);
  const leads = await humanRead(pool, async (q) => (await q.query(
    `SELECT l.id, l.business_name, l.category, l.city, l.status, l.phone_last4,
            (SELECT (e.detail->'score'->>'score')::int FROM wf.sales_pipeline_events e WHERE e.lead_id = l.id AND e.kind = 'scored' ORDER BY e.id DESC LIMIT 1) AS score
       FROM wf.sales_leads l WHERE l.project_id = $1 ORDER BY score DESC NULLS LAST, l.created_at`, [project])).rows);
  const sight = await companySight(pool);
  const links = html`<p><a href="/sales/digest/${project}">Weekly digest</a> · <a href="/sales/settings/${project}">Send settings</a> · <a href="/sales/retention/${project}">Retention</a></p>`;
  const pick = picker(all, project, (p) => `/sales?client=${p}`, sight.test);
  if (sight.closed.has(project)) {
    return c.page("Sales pipeline", html`${pick}${links}<p>${NOT_SHOWN} Only how many leads stand where:</p>${table(["Stage", "Leads"], COLUMNS.map((x) => [x.replace("_", " "), leads.filter((l) => l.status === x).length]))}`);
  }
  const cols = COLUMNS.map((s) => {
    const xs = leads.filter((l) => l.status === s);
    return html`<td><strong>${s.replace("_", " ")}</strong> (${xs.length})<ul>${xs.slice(0, 50).map((l) => html`<li><a href="/sales/leads/${l.id}">${untrusted(l.business_name)}</a>${l.score === null ? "" : html` · ${l.score}`}</li>`)}</ul></td>`;
  });
  c.page("Sales pipeline", html`${pick}
    ${links}
    <table><tbody><tr>${cols}</tr></tbody></table>`);
}

async function leadPage(pool: Pool, c: PageContext, id: string, notice?: Safe): Promise<void> {
  const data = await humanRead(pool, async (q) => {
    const l = (await q.query(`SELECT * FROM wf.sales_leads WHERE id = $1`, [id])).rows[0];
    if (!l) return null;
    const facts = (await q.query(`SELECT kind, value, source_url, fetched_at, trust FROM wf.sales_lead_facts WHERE lead_id = $1 AND kind NOT LIKE 'audit\\_%' ORDER BY id`, [id])).rows;
    const events = (await q.query(`SELECT kind, detail, actor, at FROM wf.sales_pipeline_events WHERE lead_id = $1 ORDER BY id`, [id])).rows;
    const drafts = (await q.query(`SELECT id, version, channel, status, checks FROM wf.sales_drafts WHERE lead_id = $1 ORDER BY version`, [id])).rows;
    return { l, facts, events, drafts };
  });
  if (!data) return c.page("No such lead", html`<p class="warn">No such lead.</p>`, 404);
  if ((await companySight(pool)).closed.has(data.l.project_id)) return c.page("Not shown", CLOSED_PAGE, 403);
  const { l, facts, events, drafts } = data;
  const audit = events.filter((e) => e.kind === "audited").at(-1)?.detail.audit as SiteAudit | undefined;
  const score = events.filter((e) => e.kind === "scored").at(-1)?.detail.score as LeadScore | undefined;
  const closed = ["won", "lost", "do_not_contact"].includes(l.status);
  c.page(String(l.business_name), html`${notice ?? ""}
    <p>Client <a href="/sales?client=${l.project_id}">${l.project_id}</a> · ${l.category} · ${l.city} · status <strong>${l.status}</strong>${l.domain ? html` · site ${l.domain}` : ""}${l.phone_last4 ? html` · phone ending ${l.phone_last4}` : ""} · source ${l.source}</p>
    <h2>Facts (from public pages; outside content)</h2>${table(["Kind", "Value", "Page", "Fetched"], facts.map((f) => [f.kind, untrusted(f.value), untrusted(f.source_url), new Date(f.fetched_at).toISOString()]))}
    <h2>Site audit</h2>${audit ? table(["Check", "Result", "Evidence"], audit.checks.map((x) => [CHECK_LABEL[x.id], x.result, x.evidence[0] ? html`${untrusted(x.evidence[0].quote)} <small>(${untrusted(x.evidence[0].url)})</small>` : x.note || "-"])) : html`<p class="empty">Not audited yet.</p>`}
    <h2>Score</h2>${score ? html`<p><strong>${score.score}</strong> (fit ${score.fit}, need ${score.need})${score.thin ? html` <span class="warn">thin: few checks known</span>` : ""}</p>${table(["Points", "Reason"], score.items.map((i) => [i.points, i.reason]))}${score.unknown.length ? html`<p>Unknown, not counted: ${score.unknown.join(", ")}</p>` : ""}` : html`<p class="empty">Not scored yet.</p>`}
    <h2>Drafts</h2>${table(["Version", "Channel", "Status", "Checks"], drafts.map((d) => [html`<a href="/sales/drafts/${d.id}">v${d.version}</a>`, d.channel, d.status, (d.checks as Array<{ ok: boolean }>).every((x) => x.ok) ? "all passed" : html`<span class="warn">${(d.checks as Array<{ ok: boolean }>).filter((x) => !x.ok).length} failed</span>`]))}
    <h2>History</h2>${table(["When", "What", "By"], events.map((e) => [new Date(e.at).toISOString(), e.kind, e.actor]))}
    ${closed ? "" : html`<h2>Record what happened</h2>
      <form method="post" action="/sales/leads/${l.id}/outcome">${csrfField(c.csrf)}<label>Note <input type="text" name="note" maxlength="300"></label>
        <button name="outcome" value="replied">They replied</button> <button name="outcome" value="won">Won</button> <button name="outcome" value="lost">Lost</button></form>
      <form method="post" action="/sales/leads/${l.id}/dnc">${csrfField(c.csrf)}<label>Reason (required) <input type="text" name="reason" maxlength="300" required></label>
        ${l.phone_hash ? html`<button name="kind" value="phone">Do not contact this number</button> ` : ""}${l.domain ? html`<button name="kind" value="domain">Do not contact this business (domain)</button>` : ""}</form>`}
    <p><a href="/sales/leads/${l.id}/erase">Delete this lead's data</a> (if they ask you to)</p>`);
}

async function digestPage(pool: Pool, c: PageContext, project: string): Promise<void> {
  const week = c.url.searchParams.get("week");
  const day = week && /^\d{4}-\d{2}-\d{2}$/.test(week) ? week : localDate(new Date().toISOString(), "Asia/Kolkata");
  const rows = await humanRead(pool, async (q) => (await q.query(
    `SELECT e.lead_id, l.business_name, e.kind, e.at, e.detail FROM wf.sales_pipeline_events e JOIN wf.sales_leads l ON l.id = e.lead_id WHERE e.project_id = $1 ORDER BY e.id`, [project])).rows);
  const events: DigestEvent[] = rows.map((r) => ({ leadId: r.lead_id, businessName: r.business_name, kind: r.kind, at: new Date(r.at).toISOString(), detail: r.detail }));
  const d = weeklyDigest(events, day);
  if ((await companySight(pool)).closed.has(project)) {
    return c.page(`Sales digest: ${project}, week of ${d.weekStart}`, html`<p>${NOT_SHOWN} Counts only:</p>${table(["What", "This week"], Object.entries(d.counts).map(([k, v]) => [k, v]))}<p><a href="/sales?client=${project}">Board</a></p>`);
  }
  const prev = mondayOf(day);
  const back = new Date(`${prev}T00:00:00Z`);
  back.setUTCDate(back.getUTCDate() - 7);
  c.page(`Sales digest: ${project}, week of ${d.weekStart}`, html`
    <p><a href="/sales/digest/${project}?week=${back.toISOString().slice(0, 10)}">Previous week</a> · <a href="/sales?client=${project}">Board</a></p>
    ${table(["What", "This week"], Object.entries(d.counts).map(([k, v]) => [k, v]))}
    <h2>Follow-ups due</h2>${table(["On", "Lead"], d.followUpsDue.map((f) => [f.on, html`<a href="/sales/leads/${f.leadId}">${untrusted(f.businessName)}</a>`]))}
    <h2>Checks and limits recorded in observe mode</h2>${table(["Lead", "What", "Problems"], d.observed.map((o) => [html`<a href="/sales/leads/${o.leadId}">${untrusted(o.businessName)}</a>`, o.kind, untrusted(o.problems.join("; "))]))}
    <p>Counts come from the pipeline's events; nothing is estimated. Nothing was sent by the system: "sentManually" counts what you recorded. Deleted leads no longer count.</p>`);
}

const WHY: Record<string, string> = { WF117: "This lead is on the do-not-contact list.", WF118: "Something required is missing.", WF120: "No such lead for this client." };

export function boardRoutes(pool: Pool): DomainRoute[] {
  const act = async (c: PageContext, id: string, sql: (q: import("pg").PoolClient, project: string, f: Map<string, string[]>) => Promise<unknown>, audit: string) => {
    const f = await c.form();
    if (!f) return;
    const owner = await humanRead(pool, async (q) => (await q.query(`SELECT project_id FROM wf.sales_leads WHERE id = $1`, [id])).rows[0]?.project_id as string | undefined);
    if (owner && (await companySight(pool)).closed.has(owner)) return c.page("Not shown", CLOSED_PAGE, 403);
    try {
      await humanAct(pool, async (q) => {
        const p = (await q.query(`SELECT project_id FROM wf.sales_leads WHERE id = $1`, [id])).rows[0]?.project_id ?? "";
        await sql(q, p, f);
      });
    } catch (err) {
      const why = WHY[(err as { code?: string }).code ?? ""];
      if (!why) throw err;
      return leadPage(pool, c, id, html`<p class="warn">${why}</p>`);
    }
    await c.audit(audit, id, {});
    c.redirect(`/sales/leads/${id}`);
  };
  return [
    { method: "GET", path: /^\/sales$/, handler: (c) => board(pool, c) },
    { method: "GET", path: new RegExp(`^\\/sales\\/leads\\/${UUID}$`), handler: (c) => leadPage(pool, c, c.params[0]!) },
    { method: "GET", path: new RegExp(`^\\/sales\\/digest\\/${PROJECT}$`), handler: (c) => digestPage(pool, c, c.params[0]!) },
    {
      method: "POST", path: new RegExp(`^\\/sales\\/leads\\/${UUID}\\/outcome$`), handler: (c) =>
        act(c, c.params[0]!, (q, p, f) => {
          const o = first(f, "outcome");
          return q.query(`SELECT wf.sales_lead_outcome($1, $2, $3, $4, $5)`, [p, c.params[0], c.operator, ["replied", "won", "lost"].includes(o) ? o : "", first(f, "note").slice(0, 300)]);
        }, "sales_lead_outcome"),
    },
    {
      method: "POST", path: new RegExp(`^\\/sales\\/leads\\/${UUID}\\/dnc$`), handler: (c) =>
        act(c, c.params[0]!, async (q, p, f) => {
          const kind = first(f, "kind");
          const reason = first(f, "reason").trim().slice(0, 300);
          if (!reason || (kind !== "phone" && kind !== "domain")) throw Object.assign(new Error("missing"), { code: "WF118" });
          const l = (await q.query(`SELECT phone_hash, domain FROM wf.sales_leads WHERE id = $1`, [c.params[0]])).rows[0];
          const value = kind === "phone" ? l?.phone_hash : l?.domain;
          if (!value) throw Object.assign(new Error("missing"), { code: "WF118" });
          return q.query(`SELECT wf.sales_dnc_add($1, $2, $3, $4, $5)`, [p, kind, value, reason, c.operator]);
        }, "sales_do_not_contact"),
    },
  ];
}
