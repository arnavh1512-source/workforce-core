import { csrfField, html, type Safe } from "../console/html.ts";
import { masked } from "./export/document.ts";
import { agentName, perMonth, planOf, type Answer, type Card } from "./repeat-words.ts";
import type { Job, Repeats } from "./repeat-store.ts";
import { QUESTIONS, type Box, type Decision } from "./repeats.ts";
import type { Me } from "./store.ts";
import { key, table, when } from "./ui.ts";

/** Repeated work on the company site (decision 55, ADR-0087): the card, the plan, the jobs. No scripts. */
const VERDICT: Record<Decision["verdict"], string> = {
  take_over: "The agent can take this over", tell_us: "Three questions first", drop: "Perhaps stop doing this",
  by_hand_first: "By hand a few more times first", keep_by_hand: "Keep this one by hand",
};
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
const t = (v: string) => html`<bdi>${masked(v)}</bdi>`;
const post = (me: Me, path: string, label: string, cls = "") => html`<form class="inline" method="post" action="${path}">${csrfField(me.csrf)}<button${cls ? html` class="${cls}"` : ""}>${label}</button></form>`;
const whenWords = (j: Pick<Job, "every" | "day" | "manual">) => (j.manual ? "When you press Do it now" : j.every === "day" ? "Every day, in the morning" : j.every === "week" ? `Every ${WEEKDAYS[j.day - 1]}` : `Day ${j.day} of every month`);
const dismiss = (me: Me, id: string) => html`${post(me, `/repeats/${id}/not-now`, "Not now")}${post(me, `/repeats/${id}/never`, "Never for this", "quiet")}`;

/** The card: what the agent says, what repeats in the person's own words, the verdict and why. */
export function card(me: Me, c: Card): Safe {
  const p = planOf(c);
  return html`<section class="panel repeat d-${c.department}" aria-label="Something you keep asking for">
    <p class="says">${key(c.department)}<span><strong>${c.departmentName} agent:</strong> ${p.speech}</span></p>
    <blockquote>${t(c.question)}</blockquote>
    <p><strong>${VERDICT[p.decision.verdict]}.</strong> ${p.decision.why}</p>
    <p class="links"><a class="btn go" href="/repeats/${c.id}">See the whole plan</a>${dismiss(me, c.id)}</p></section>`;
}

function jobLine(me: Me, j: Job): Safe {
  return html`<li class="d-${j.department}">${key(j.department)}<div class="grow"><span class="name">${t(j.question)}</span>
    <span class="meta"><span>${j.departmentName} agent</span><span>${whenWords(j)}</span>${j.busy ? html`<span>Working on it now</span>` : j.lastAsked ? html`<span>Last done ${when(j.lastAsked, false)}</span>` : ""}</span>
    ${j.waiting ? html`<span class="meta"><strong>Waiting for a newer ${j.files.length ? t(j.files.join(", ")) : "file"}.</strong> <a href="/d/${j.department}">Add it in ${j.departmentName}</a></span>` : ""}</div>
    ${j.canStop ? html`<span class="side">${j.busy ? "" : post(me, `/repeats/${j.id}/now`, "Do it now")}${post(me, `/repeats/${j.id}/stop`, "Stop")}</span>` : ""}</li>`;
}

export const jobs = (me: Me, list: Job[]): Safe => html`<ul class="list rows">${list.map((j) => jobLine(me, j))}</ul>`;

/** On a department's page: the person's card about it, and the jobs its agent has taken over. */
export function departmentBlock(me: Me, c: Card | null, list: Job[]): Safe | "" {
  if (!c && !list.length) return "";
  return html`${c ? card(me, c) : ""}${list.length ? html`<section><h2>Jobs the agent has taken over</h2>${jobs(me, list)}</section>` : ""}`;
}

const STOPPED: Record<Repeats["stopped"][number]["why"], string> = {
  person: "You stopped it.", admin: "An admin stopped it.", not_right: "Two answers in a row were not right.",
  not_opened: "Nobody opened three answers in a row.", rights: "You could not have it any more.",
};

export function listPage(me: Me, d: Repeats): Safe {
  const switched = d.off.company
    ? html`<p class="note">A company admin switched these suggestions off for everyone.</p>`
    : d.off.mine
      ? html`<p class="note">You switched these suggestions off.</p>${post(me, "/repeats/on", "Suggest again")}`
      : "";
  return html`<p>When you ask a department for the same work again and again, its agent says so and shows you a plan. Only you see what you repeat.</p>
    ${switched}
    ${d.cards.length ? d.cards.map((c) => card(me, c)) : d.off.mine || d.off.company ? "" : html`<p class="empty">Nothing to suggest just now.</p>`}
    <h2>Jobs the agents have taken over</h2>${d.jobs.length ? jobs(me, d.jobs) : html`<p class="empty">None yet.</p>`}
    ${d.stopped.length ? html`<h2>Given back to you</h2>${table(["Job", "Department", "Why"], d.stopped.map((s) => [t(s.question), s.departmentName, STOPPED[s.why]]))}` : ""}
    ${d.counts ? html`<h2>Your company</h2><p class="quiet-line">Numbers only: not who repeats what.</p>${table(["Department", "Found", "Taken over", "Stopped"], d.counts.map((x) => [x.name, x.found, x.taken, x.stopped]))}
      ${post(me, d.off.company ? "/repeats/company/on" : "/repeats/company/off", d.off.company ? "Switch suggestions on for the company" : "Switch suggestions off for the company")}` : ""}
    ${d.off.mine || d.off.company ? "" : html`<p>${post(me, "/repeats/off", "Stop suggesting things to me", "quiet")}</p>`}`;
}

function questionsForm(me: Me, c: Card): Safe {
  const current: Record<Box, Answer> = c.answers;
  const name: Record<Box, string> = { needed: "needed", quickCheck: "quick", cheapMistake: "cheap" };
  const choice = (box: Box, value: "yes" | "no" | "unsure", label: string) =>
    html`<label><input type="radio" name="${name[box]}" value="${value}" ${current[box] === value ? html`checked` : ""}> ${label}</label>`;
  return html`<form class="answers" method="post" action="/repeats/${c.id}/answer">${csrfField(me.csrf)}
    ${QUESTIONS.map((q) => html`<fieldset><legend>${q.ask}</legend>${choice(q.box, "yes", "Yes")}${choice(q.box, "no", "No")}${choice(q.box, "unsure", "Not sure")}</fieldset>`)}
    <button class="go">Save my answers</button></form>`;
}

/** The whole plan: every part of the blueprint, what is missing marked. */
export function planPage(me: Me, c: Card, job: Job | null, notice?: Safe): Safe {
  const p = planOf(c);
  const b = p.plan;
  const list = (items: string[]) => html`<ul>${items.map((i) => html`<li>${i}</li>`)}</ul>`;
  const missing = (what: string) => html`<span class="state wait">Missing</span> ${what}`;
  const rows: Array<[string, Safe | string]> = [
    ["The job", t(b.job)],
    ["Starts", p.facts.rhythm ? b.starts : html`${b.starts} ${missing("No fixed day yet.")}`],
    ["Takes in", b.takesIn.length ? list(b.takesIn) : missing("Which file it is made from.")],
    ["Steps", html`<ol>${b.steps.map((s) => html`<li>${s}</li>`)}</ol>`],
    ["Gives back", b.givesBack],
    ["Who says yes", b.saysYes],
    ["How it is checked", p.facts.quickCheck ? b.checked : missing(b.checked)],
    ["If it is wrong", b.ifWrong],
    ["When it stops", b.stops],
    ["Still missing", b.missing.length ? list(b.missing) : "Nothing."],
  ];
  const open = c.state === "shown" || c.state === "answered";
  const questions = p.decision.verdict === "tell_us";
  const answered = Object.values(c.answers).some((a) => a !== null);
  const shared = `It becomes a regular job of ${c.departmentName}: people in ${c.departmentName} see it and its answers. What an admin asked stays for admins.`;
  const act = !open
    ? c.state === "taken"
      ? html`<p class="ok">${agentName(c.departmentName)[0]!.toUpperCase()}${agentName(c.departmentName).slice(1)} has taken this over.</p>${job ? jobs(me, [job]) : ""}`
      : html`<p class="note">${c.state === "never" ? "You said never for this." : "Put away for now."}</p>`
    : html`<section class="panel verdict"><h2>${VERDICT[p.decision.verdict]}</h2><p>${p.decision.why}</p>
        ${p.decision.verdict === "take_over"
          ? html`<p>It uses your company's AI key, ${perMonth(p.facts.rhythm)}. Nothing is sent, paid or changed outside. ${shared}</p>${post(me, `/repeats/${c.id}/take`, "Let the agent take it over", "go")}`
          : ""}
        ${questions ? questionsForm(me, c) : answered ? html`<details><summary>Change my answers</summary>${questionsForm(me, c)}</details>` : ""}
        <p class="links">${dismiss(me, c.id)}</p></section>`;
  return html`${notice ?? ""}<p>You asked for this ${p.facts.times} times${c.facts.dates[0] ? html`, last ${when(c.facts.dates[0], false)}` : ""}.</p>
    <blockquote>${t(c.question)}</blockquote>${act}
    <h2>The whole plan</h2><dl class="blueprint">${rows.map(([name, value]) => html`<dt>${name}</dt><dd>${value}</dd>`)}</dl>
    <p><a href="/repeats">All repeated work</a></p>`;
}
