import type { Pool } from "pg";
import { companySight, humanAct, humanRead, NOT_SHOWN } from "./db.ts";
import { csrfField, html, table, type Safe } from "./html.ts";
import type { DomainPages, PageContext } from "./pages.ts";

/**
 * The operator's "stop everything" switch (ADR-0051): for everything, or one
 * company. Also the banner every console page carries while a stop is on.
 */
export type Stop = { project: string | null; level: "owner" | "company"; reason: string; by: string; at: string };

export const readStops = (pool: Pool) => humanRead(pool, async (c) => (await c.query(`SELECT wf.stops_list() AS v`)).rows[0].v as Stop[]);

const since = (at: string) => new Date(at).toISOString().replace("T", " ").slice(0, 16) + " UTC";
const who = (s: Stop) => (s.level === "owner" ? "the owner" : "that company's admin");
const what = (s: Stop) => s.project ?? "Everything";

/** Nothing while running. A switch that cannot be read is said so: the programs treat it as stopped. */
export async function stopBanner(pool: Pool): Promise<Safe | null> {
  let stops: Stop[];
  try {
    stops = await readStops(pool);
  } catch {
    return html`<div class="warn"><strong>The stop switch cannot be read.</strong> Agents treat that as stopped. Check the database.</div>`;
  }
  if (!stops.length) return null;
  return html`<div class="warn"><strong>Agents are stopped</strong>: ${stops.map((s, i) => html`${i ? "; " : ""}${s.project ?? "everything"} (by ${who(s)}, since ${since(s.at)})`)}. <a href="/stop">The stop switch</a></div>`;
}

const MESSAGES: Record<string, [number, string]> = {
  WF191: [409, "There is no such stop any more. Reload the page."],
  WF192: [409, "That is already stopped."],
  WF194: [400, "Say why, in 1 to 500 characters. Nothing was changed."],
};

export function stopPages(pool: Pool, opts: { clients: () => string[] }): DomainPages {
  /** Only companies that exist can be picked, so a typing mistake never "stops" nothing. */
  const known = async () => {
    const rows = await humanRead(pool, async (c) =>
      (await c.query(`SELECT wf.ws_owner_companies() AS v`)).rows[0].v.map((x: { id: string }) => x.id)
        .concat((await c.query(`SELECT DISTINCT project_id FROM wf.objectives`)).rows.map((r) => r.project_id)) as string[]);
    return [...new Set([...rows, ...opts.clients()])].sort();
  };
  const page = async (c: PageContext, notice?: Safe, status = 200) => {
    const stops = await readStops(pool);
    const companies = await known();
    const { closed } = await companySight(pool);
    const rows = stops.map((s) => {
      // A company admin's name and reason are the company's own (ADR-0055).
      const own = s.level === "company" && !!s.project && closed.has(s.project);
      return [
      what(s), who(s), own ? NOT_SHOWN : s.by, since(s.at), own ? NOT_SHOWN : s.reason,
      html`<form method="post" action="/stop/start">${csrfField(c.csrf)}<input type="hidden" name="project" value="${s.project ?? ""}"><input type="hidden" name="level" value="${s.level}">
        <label>Note <input type="text" name="note" maxlength="500"></label><label>Type START to confirm <input type="text" name="confirm" required></label><button>Start again</button></form>`,
    ];
    });
    c.page("Stop agents", html`${notice ?? ""}
      <p>A stop takes effect at once: no new job is taken, no AI model is called, no tool runs and nothing is sent. A call already under way finishes, and then that job waits where it is. People can still sign in and work by hand.</p>
      <h2>Stopped now</h2>${table(["What", "Stopped by", "Name", "Since", "Reason", "Start again"], rows)}
      <h2>Stop everything</h2><form method="post" action="/stop/set">${csrfField(c.csrf)}<input type="hidden" name="project" value="">
        <label>Why (every company's admins read this) <input type="text" name="reason" required maxlength="500"></label><button>Stop everything</button></form>
      <h2>Stop one company</h2>${companies.length
        ? html`<form method="post" action="/stop/set">${csrfField(c.csrf)}<label>Company <select name="project" required><option value="">Choose a company</option>${companies.map((x) => html`<option value="${x}">${x}</option>`)}</select></label>
          <label>Why (the company's admins read this) <input type="text" name="reason" required maxlength="500"></label><button>Stop this company</button></form>`
        : html`<p class="empty">No company yet.</p>`}`, status);
  };
  const act = async (c: PageContext, work: () => Promise<void>) => {
    try {
      await work();
      c.redirect("/stop");
    } catch (err) {
      const m = MESSAGES[(err as { code?: string }).code ?? ""];
      if (!m) throw err;
      await page(c, html`<p class="warn">${m[1]}</p>`, m[0]);
    }
  };
  const field = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";
  return {
    domain: "stop",
    nav: [["/stop", "Stop agents"]],
    routes: [
      { method: "GET", path: /^\/stop$/, handler: (c) => page(c) },
      {
        method: "POST",
        path: /^\/stop\/set$/,
        handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          // An empty company means everything; the two forms say which they are.
          const project = field(f, "project") || null;
          if (project && !(await known()).includes(project)) return page(c, html`<p class="warn">There is no such company. Nothing was stopped.</p>`, 404);
          await act(c, async () => {
            await humanAct(pool, async (db) => void (await db.query(`SELECT wf.stop_set($1, $2, $3)`, [project, field(f, "reason"), c.operator])));
            await c.audit("agents_stop", project ?? "everything", {});
          });
        },
      },
      {
        method: "POST",
        path: /^\/stop\/start$/,
        handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          if (field(f, "confirm").trim() !== "START") return page(c, html`<p class="warn">Type START to confirm. Nothing was started.</p>`, 400);
          const project = field(f, "project") || null;
          await act(c, async () => {
            await humanAct(pool, async (db) => void (await db.query(`SELECT wf.stop_lift($1, $2, $3, $4)`, [project, field(f, "level"), field(f, "note"), c.operator])));
            await c.audit("agents_start", project ?? "everything", {});
          });
        },
      },
    ],
  };
}
