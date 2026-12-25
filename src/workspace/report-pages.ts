import { csrfField, html, type Safe } from "../console/html.ts";
import { usd } from "./money-words.ts";
import { scheduleWhen } from "./outcome-pages.ts";
import type { Me } from "./store.ts";
import { when } from "./ui.ts";

/**
 * Ambrose's regular report (ADR-0076): the form under his box on an admin's Home, and /reports.
 * Nothing runs by itself: only what an admin switches on here.
 */
export type Report = {
  id: string; question: string; every: "day" | "week" | "month"; day: number; by: string; next: string;
  last: { state: string; result: string | null; at: string } | null;
};
export type Reports = { schedules: Report[]; jobs: number; averageMicro: number | null };

/** A report comes in the morning, so it is about the time that is over. */
export const REPORT_WORDS = {
  day: "Yesterday's master report: how the business did, by department, compared with the same day last week, and the month so far.",
  week: "Last week's master report: how the business did, by department, compared with the week before.",
  month: "Last month's master report: how the business did, by department, compared with the month before.",
} as const;

/** The words as they were offered follow how often; anything the admin wrote stays. No script is needed for it. */
export function chosenWords(question: string, every: keyof typeof REPORT_WORDS): string {
  const plain = question.replace(/\s+/g, " ").trim();
  return Object.values<string>(REPORT_WORDS).includes(plain) ? REPORT_WORDS[every] : question;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const cost = (r: Reports): Safe => html`<p class="quiet-line">Each report uses your company's AI money. ${r.averageMicro === null
  ? "We cannot say yet what one costs: it needs a few finished answers from Ambrose first."
  : html`One has cost about ${usd(r.averageMicro)} on average.`}</p>`;

const form = (me: Me, r: Reports): Safe => html`<form method="post" action="/reports">${csrfField(me.csrf)}
  <label>What Ambrose should tell you <textarea name="question" rows="3" required maxlength="2000">${REPORT_WORDS.day}</textarea></label>
  <p class="quiet-line">Change the words if you like. If you leave them, they say yesterday, last week or last month to match.</p>
  <label>How often <select name="when"><option value="day:1">Every day, in the morning</option>${WEEKDAYS.map((w, i) => html`<option value="week:${i + 1}">Every week, on ${w}</option>`)}${Array.from({ length: 28 }, (_, i) => html`<option value="month:${i + 1}">Every month, on day ${i + 1}</option>`)}</select></label>
  ${cost(r)}<button>Send me this regularly</button></form>`;

/** Under Ambrose's box on an admin's Home. */
export function reportBox(me: Me, r: Reports): Safe {
  const n = r.schedules.length;
  return html`<details class="fold"><summary>Send me this regularly</summary><div class="in">${form(me, r)}</div></details>
    <p class="quiet-line"><a href="/reports">Your regular reports</a>${n ? ` (${n} set)` : ": none is set"}</p>`;
}

const LAST: Record<string, string> = { asked: "waiting for Ambrose", working: "Ambrose is working on it", being_carried: "on its way", sent_back: "sent back: incomplete", cancelled: "not made", failed: "could not be done", nothing_new: "nothing new to make" };
const row = (me: Me, s: Report): Safe => html`<li><div class="grow"><span class="name"><bdi>${s.question}</bdi></span>
  <span class="meta"><span>${scheduleWhen({ ...s, department: "reports", departmentName: "" })}</span><span>Set by <bdi>${s.by}</bdi></span><span>Comes next ${when(`${s.next}T12:00:00+05:30`, false)}</span></span>
  <span class="meta">${!s.last ? "None has been made yet." : s.last.result ? html`<a href="/outcome/results/${s.last.result}">Read the last one</a>` : html`<span>The last one: ${LAST[s.last.state] ?? s.last.state}. <a href="/outcome">See Outcome</a></span>`}</span></div>
  <form class="inline" method="post" action="/reports/${s.id}/stop">${csrfField(me.csrf)}<button class="quiet">Stop</button></form></li>`;

export function reportsPage(me: Me, r: Reports, notice?: Safe): Safe {
  if (!me.departments.some((d) => d.slug === "reports")) return html`${notice ?? ""}<p>Ambrose keeps his answers with Reports. Reports is switched off, so there are no reports from Ambrose for now. What was set is kept.</p>
    <p><a href="/">Back to the start</a></p>`;
  return html`${notice ?? ""}<p>Ambrose goes through all of your company's files and writes one report. It arrives in Outcome, for admins only. Nothing runs unless an admin sets it here.</p>
    <h2>Set now</h2>${r.schedules.length ? html`<ul class="list rows">${r.schedules.map((s) => row(me, s))}</ul>` : html`<p class="empty">No regular report is set.</p>`}
    <p class="quiet-line">A report stops by itself if the admin who set it is no longer an admin or has no access.</p>
    <h2>Send me this regularly</h2>${form(me, r)}<p><a href="/">Back to the start</a></p>`;
}
