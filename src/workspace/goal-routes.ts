import type { ServerResponse } from "node:http";
import { first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { UUID } from "./file-routes.ts";
import { goalPage, goalsPage, type Draft } from "./goal-pages.ts";
import type { Me, WorkspaceStore } from "./store.ts";

/** The Goals pages (ADR-0073). Sign-in, origin and the form token are checked before these run; the database decides who may. */
export type GoalCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type GoalSite = {
  store: WorkspaceStore;
  realAi: boolean;
  on(method: "GET" | "POST", path: RegExp, handler: (c: GoalCtx) => Promise<void>): void;
  show(c: GoalCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

const REFUSED: Record<string, [status: number, text: string]> = {
  WF151: [404, "No such page."],
  WF153: [400, "Something is missing: write the words, choose a department for each task, and give a day that has not passed (or none). Nothing was done."],
  WF158: [409, "That is not possible any more: it was done, taken back or changed meanwhile. Reload the page."],
  WF190: [409, "Agents are stopped, so nothing was given out. What you wrote is still here: start agents, then press the button again."],
  WF254: [409, "A department has twenty requests open already. Nothing was given out. Cancel some under Outcome, then try again."],
  WF258: [400, "Choose one of your departments. Nothing was done."],
  WF304: [429, "That is too many requests for one day. Nothing was done. Try again tomorrow."],
  WF310: [409, "Too many: at most two tasks for a department, thirteen tasks for a goal and fifty open goals. Nothing was done."],
};

const aDay = (s: string) => /^\d{4}-\d\d-\d\d$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

export function goalRoutes(site: GoalSite): void {
  const { store } = site;
  const show = async (c: GoalCtx, id: string, status = 200, notice?: Safe, typed?: Draft) => {
    const g = await store.goal(c.session, id);
    await site.show(c, "Goal", goalPage(c.me, g, site.realAi, notice, typed), status);
  };
  const list = async (c: GoalCtx, status = 200, notice?: Safe) =>
    site.show(c, "Goals", goalsPage(c.me, await store.goals(c.session), notice, first(c.form, "words") ?? "", first(c.form, "due") ?? ""), status);
  /** A refusal is said on the page the person was on, with what they typed. */
  const on = (method: "GET" | "POST", path: string, handler: (c: GoalCtx) => Promise<void>, back?: (c: GoalCtx, status: number, notice: Safe) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const known = REFUSED[(err as { code?: string }).code ?? ""];
        if (!known) throw err;
        const notice = html`<p class="warn">${known[1]}</p>`;
        if (back && (err as { code?: string }).code !== "WF151") await back(c, known[0], notice);
        else await site.show(c, "Not done", html`${notice}<p><a href="/">Back to the start</a></p>`, known[0]);
      }
    });

  const GOAL = `/goals/(${UUID})`;
  const id = (c: GoalCtx) => c.params[0]!;
  const backToGoal = (c: GoalCtx, status: number, notice: Safe) => show(c, id(c), status, notice);
  on("GET", "/goals", (c) => list(c));
  on("POST", "/goals", async (c) => {
    const due = first(c.form, "due") ?? "";
    // A day the calendar has not got is refused here; the database is only handed real ones.
    if (due && !aDay(due)) throw Object.assign(new Error("not a day"), { code: "WF153" });
    const goal = await store.goalCreate(c.session, first(c.form, "words") ?? "", due || null, first(c.form, "how") === "agent");
    site.redirect(c.res, `/goals/${goal}`);
  }, list);
  on("GET", GOAL, (c) => show(c, id(c)));
  on("POST", `${GOAL}/split`, async (c) => {
    await store.goalSplit(c.session, id(c));
    site.redirect(c.res, `/goals/${id(c)}`);
  }, backToGoal);

  const typedRows = (c: GoalCtx) => {
    const tasks = c.form.get("task") ?? [], departments = c.form.get("department") ?? [];
    return tasks.slice(0, 13).map((task, i) => ({ department: departments[i] ?? "", task }));
  };
  on("POST", `${GOAL}/give`, async (c) => {
    if (first(c.form, "do") === "more") {
      // Only an admin is shown the form again; the database says who is one.
      const g = await store.goal(c.session, id(c));
      const rows = [...typedRows(c), ...Array.from({ length: 3 }, () => ({ department: "", task: "" }))].slice(0, 13);
      return site.show(c, "Goal", goalPage(c.me, g, site.realAi, undefined, { rows }));
    }
    await store.goalGive(c.session, id(c), typedRows(c).filter((r) => r.task.trim()));
    site.redirect(c.res, `/goals/${id(c)}`);
  }, (c, status, notice) => show(c, id(c), status, notice, { rows: typedRows(c) }));
  on("POST", `${GOAL}/add`, async (c) => {
    await store.goalAdd(c.session, id(c), first(c.form, "department") ?? "", first(c.form, "task") ?? "");
    site.redirect(c.res, `/goals/${id(c)}`);
  }, backToGoal);
  for (const [path, act] of [["close", store.goalClose], ["reopen", store.goalReopen]] as const) {
    on("POST", `${GOAL}/${path}`, async (c) => {
      await act(c.session, id(c));
      site.redirect(c.res, `/goals/${id(c)}`);
    }, backToGoal);
  }

  const PART = `/goal-parts/(${UUID})`;
  for (const [path, act] of [["take-back", store.goalTakeBack], ["send-again", store.goalSendAgain]] as const) {
    on("POST", `${PART}/${path}`, async (c) => site.redirect(c.res, `/goals/${await act(c.session, id(c))}`));
  }
  for (const [path, act] of [["done", store.goalDone], ["stuck", store.goalStuck]] as const) {
    on("POST", `${PART}/${path}`, async (c) => site.redirect(c.res, `/d/${await act(c.session, id(c), first(c.form, "note") ?? "")}#tasks`));
  }
  // "back" is set by the goal's page: the person returns to where they pressed Undo.
  on("POST", `${PART}/undo`, async (c) => {
    const department = await store.goalUndo(c.session, id(c));
    const back = first(c.form, "back") ?? "";
    site.redirect(c.res, new RegExp(`^/goals/${UUID}$`).test(back) ? back : `/d/${department}#tasks`);
  });
}
