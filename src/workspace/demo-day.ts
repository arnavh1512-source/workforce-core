import type { Pool } from "pg";
import { demoAnswers, GOAL_TASKS, QUESTION } from "./demo-books.ts";
import { businessStore } from "./kind-pages.ts";
import { repeatStore } from "./repeat-store.ts";
import { reportStore } from "./report-routes.ts";
import type { Adapter } from "./runner.ts";
import type { WorkspaceStore } from "./store.ts";
import { indiaDay } from "../core/india.ts";

/**
 * A working day in the demo company (ADR-0090): requests with prepared answers, a goal given to
 * three departments, Ambrose's regular report and one job asked week after week, which the site
 * notices by itself. Everything is made up and no model is asked.
 */

/** The prepared answer for one of the demo's own questions; anything else goes to the usual agent. */
export function preparedRole(usual: Adapter): Adapter {
  const ready = demoAnswers();
  return async (c) => {
    // A goal's part arrives as its task and, below it, the goal's words.
    const found = ready.find((a) => (a.question === c.job.question || !!c.job.question?.startsWith(`${a.question}\n`)) && (a.department === null ? !!c.job.advisor : a.department === c.job.department && !c.job.advisor));
    return found ? { status: "answer", work: { ...found.work, scope: c.job.scope ?? c.job.department } } : usual(c);
  };
}

/** The job that comes back every week: asked three times, so that it is noticed. */
const WEEKLY = { department: "operations", question: QUESTION.dispatch, weeksAgo: [2, 1, 0] };

export async function askDemoDay(store: WorkspaceStore, pool: Pool, session: string): Promise<{ weekly: string[] }> {
  await businessStore(pool).set(session, "manufacturing");
  const weekly: string[] = [];
  for (let i = 0; i < WEEKLY.weeksAgo.length; i++) weekly.push(await store.askRole(session, WEEKLY.department, WEEKLY.question));
  for (const a of demoAnswers()) {
    if (a.question === WEEKLY.question || GOAL_TASKS.some((g) => g.task === a.question)) continue;
    if (a.department === null) await store.askAdvisor(session, a.question);
    else await store.askRole(session, a.department, a.question);
  }
  const due = indiaDay(Date.now() + 30 * 86_400_000);
  const goal = await store.goalCreate(session, "Bring old receivables down and clear late orders (made up)", due, false);
  await store.goalGive(session, goal, GOAL_TASKS.map(({ department, task }) => ({ department, task })));
  const done = (await store.goalTasks(session, "finance"))[0]!.id;
  await store.goalDone(session, done, "Done in this week's debtor ageing (made up).");
  await reportStore(pool).set(session, "What changed this week in collections, dispatch and stock?", "week", 1);
  return { weekly };
}

/**
 * After the answers arrived: most are accepted, the weekly ones are dated back a week apart
 * (`backdate` needs a database owner) and the site notices the repeat and shows its plan.
 */
export async function decideDemoDay(store: WorkspaceStore, pool: Pool, session: string, weekly: string[], backdate: (ask: string, days: number) => Promise<void>): Promise<void> {
  const results = (await store.outcome(session, {})).results;
  // Two are left for the person who tries the demo to decide.
  const waiting = new Set(["Debtor ageing by salesman", "Dead stock"]);
  for (const r of results) if (!waiting.has(r.title)) await store.resultAccept(session, r.id).catch(() => {});
  for (const [i, ask] of weekly.entries()) await backdate(ask, WEEKLY.weeksAgo[i]! * 7);
  const repeats = repeatStore(pool);
  await repeats.notice(session);
  const card = (await repeats.list(session)).cards[0];
  if (card) await repeats.answer(session, card.id, "yes", "yes", "yes");
}
