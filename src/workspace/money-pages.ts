import { csrfField, html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import { ANTHROPIC_PRICES } from "../providers/pricing.ts";
import { masked, type Document } from "./export/document.ts";
import { ESTIMATED_ON, inr, JOB_WORDS, levelOf, modelWords, usd } from "./money-words.ts";
import type { Me, Money, MoneyCost, MoneyJob } from "./store.ts";
import { tag, table, when } from "./ui.ts";

/**
 * The AI money page (ADR-0059). Every figure is from the company's own records or from
 * what an admin typed; where there is neither, no figure is shown. No scripts.
 */
export const CONSOLE_BILLING = "https://console.anthropic.com/settings/billing";
const PRICES_READ = ANTHROPIC_PRICES.map((p) => p.retrievedAt).sort().at(-1)!;

const monthName = (m: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const dayName = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T00:00:00Z`));
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

const both = (micro: number, m: Money): Safe => html`${usd(micro)}${m.rate ? html` <small class="muted">${inr(micro, m.rate.paise)}</small>` : ""}`;
const post = (me: Me, to: string, inner: Safe) => html`<form method="post" action="${to}">${csrfField(me.csrf)}${inner}</form>`;
const undo = (me: Me, what: string, label: string) => post(me, "/ai-money/undo", html`<input type="hidden" name="what" value="${what}"><button class="quiet">${label}</button>`);
const amountField = (label: string, name = "amount") => html`<label>${label} <input type="text" name="${name}" inputmode="decimal" required maxlength="10" pattern="[0-9]+([.][0-9]{1,2})?"></label>`;
const meter = (value: number, max: number, label: string): Safe => html`<meter class="bar" min="0" max="${Math.max(1, max)}" value="${Math.min(value, Math.max(1, max))}">${label}</meter>`;

function spent(m: Money): Safe {
  const t = m.total!;
  return html`<section class="panel"><h2>Spent</h2>
    <p><span class="key-face">${both(t.monthMicro, m)}</span><br>in ${monthName(m.month)}</p>
    <p><strong>${both(t.allMicro, m)}</strong> ${t.since ? html`since your first key was added, ${when(t.since, false)}` : html`since the start`}</p>
    ${t.testJobs ? html`<p><span class="state">test, no cost</span> ${t.testJobs} job${t.testJobs === 1 ? "" : "s"} this month ran without real AI. They are not in these sums.</p>` : ""}
    <p class="quiet-line">Measured by this app, at Anthropic's prices as read on ${dayName(PRICES_READ)}. A price change never changes an old job. Anthropic's bill is the exact one.</p></section>`;
}

function limit(me: Me, m: Money): Safe {
  const l = m.limit!;
  const percent = l.capMicro > 0 ? Math.floor((100 * l.usedMicro) / l.capMicro) : 100;
  return html`<section class="panel"><h2>Monthly limit</h2>
    <p><span class="key-face">${both(Math.max(0, l.capMicro - l.usedMicro), m)}</span><br>left of ${usd(l.capMicro)} this month</p>
    ${meter(l.usedMicro, l.capMicro, `${percent}% used`)}
    <p>${percent}% used (${usd(l.usedMicro)}).${l.waiting ? html` <strong class="warn">AI jobs wait</strong> until the limit is raised or a new month starts.` : ""}</p>
    ${l.enforced ? "" : html`<p class="warn">The limit only warns on this installation. It stops nothing yet, and real AI cannot be switched on until it does.</p>`}
    <p class="quiet-line">Months run from the 1st, UTC (05:30 in India). This limit is kept by this app, not by Anthropic.</p>
    <details><summary>Change the limit</summary>${post(me, "/ai-money/set", html`<input type="hidden" name="what" value="limit">${amountField("Limit in dollars a month")}
      <p class="quiet-line">At most ${usd(l.ceilingMicro)}. To go higher, ask ${ownerName()}.</p><button>Save the limit</button>`)}
      ${l.ownMicro !== null ? undo(me, "limit", "Undo my last change of the limit") : ""}</details></section>`;
}

function credit(me: Me, m: Money): Safe {
  const c = m.credit;
  const link = html`<a href="${CONSOLE_BILLING}" rel="noreferrer">the Anthropic Console</a>`;
  const forms = html`${post(me, "/ai-money/set", html`<input type="hidden" name="what" value="credit_loaded">${amountField("I loaded, in dollars")}
      <label>On <input type="date" name="day" required max="${today()}" value="${today()}"></label><button>Save what I loaded</button>`)}
    ${post(me, "/ai-money/set", html`<input type="hidden" name="what" value="credit_left">${amountField("Or: the Console shows this much left now, in dollars")}<button>Save what is left</button>`)}
    <p class="quiet-line">A new entry takes the place of the one before. After a top-up, enter what the Console shows as left.</p>`;
  return html`<section class="panel"><h2>Credit at Anthropic</h2>
    ${c
      ? html`<p><span class="key-face">about ${both(Math.max(0, c.leftMicro), m)}</span><br>left</p>
        <p>${c.how === "credit_loaded" ? html`You entered that you loaded ${usd(c.amountMicro)} on ${dayName(c.day!)}.` : html`You entered that ${usd(c.amountMicro)} was left, ${when(c.at)}.`} This app has measured ${usd(c.usedMicro)} since.</p>
        ${c.leftMicro < 0 ? html`<p class="warn">More has been used than you entered. Look up the figure and correct it.</p>` : ""}
        <p class="quiet-line">Use of your key outside this app is not counted. For the exact figure look in ${link}, then correct it here.</p>
        <details><summary>Correct it</summary>${forms}${undo(me, "credit", "Undo the last entry")}</details>`
      : html`<p>Anthropic does not tell an ordinary key how much credit is left, so no figure is shown.</p>
        <p>Look in ${link} and enter it here. This app then takes away what it measures.</p>
        <details><summary>Enter my credit</summary>${forms}</details>`}</section>`;
}

const rate = (me: Me, m: Money): Safe => html`<details class="fold"><summary>${m.rate ? `Rupees at ₹${(m.rate.paise / 100).toFixed(2)} to the dollar, the rate of ${dayName(m.rate.day)}` : "Show rupees beside the dollars"}</summary><div class="in">
  ${post(me, "/ai-money/set", html`<input type="hidden" name="what" value="rate">${amountField("Rupees for one dollar")}<label>Rate of <input type="date" name="day" required max="${today()}" value="${today()}"></label><button>Save the rate</button>`)}
  ${m.rate ? undo(me, "rate", "Undo my last rate") : html`<p class="quiet-line">The app looks up no rate: it uses the one you type, and says its date.</p>`}</div></details>`;

const STATE: Record<MoneyJob["state"], string> = { waiting: "waiting", working: "working", done: "", failed: "did not finish" };
const asked = (j: MoneyJob): Safe => html`${j.hidden ? html`<span class="muted">Only company admins may see what this was</span>` : j.question ? html`<bdi>${masked(j.question)}</bdi>` : html`<span class="muted">-</span>`}${j.regular ? html` <small>(regular)</small>` : ""}${STATE[j.state] ? html` <span class="state ${j.state === "failed" ? "bad" : "wait"}">${STATE[j.state]}</span>` : ""}`;
const agentOf = (j: MoneyJob) => `${j.results[0]?.agent ?? JOB_WORDS[j.department]?.agent ?? "Agent"}, ${levelOf(j.results[0]?.level, j.models)} level`;
/** A department's own agent signs "Finance agent" and answers requests; the usual jobs sign with other names. */
const kindOf = (j: MoneyJob) => {
  const usual = JOB_WORDS[j.department], by = j.results[0]?.agent ?? "";
  return !usual || (by !== usual.agent && by.endsWith(" agent")) ? "Request" : usual.kind;
};
const cost = (j: MoneyJob, m: Money): Safe => (j.test ? html`<span class="state">test, no cost</span>` : html`<span class="num">${both(j.micro, m)}</span>${j.unknown ? html` <small>(at most)</small>` : ""}`);
const link = (j: MoneyJob): Safe | string => (j.results.length ? html`<a href="/outcome/results/${j.results[0]!.id}">Open</a>${j.results.length > 1 ? html` <small>(1 of ${j.results.length})</small>` : ""}` : "");

export function moneyPage(me: Me, m: Money, real: boolean, keySet: boolean, notice?: Safe): Safe {
  const top = m.departments.reduce((a, d) => Math.max(a, d.micro), 0);
  const unmatched = m.total?.unmatchedMicro ?? 0;
  const options = m.months.includes(m.month) ? m.months : [...m.months, m.month].sort().reverse();
  return html`${notice ?? ""}
    ${real ? "" : html`<p class="warn">Real AI is switched off on this installation: jobs cost nothing now.</p>`}
    ${me.isAdmin ? html`${keySet ? "" : html`<p class="warn">No AI key yet. <a href="/ai-key">Add your key</a>.</p>`}
      <div class="sums">${spent(m)}${limit(me, m)}${credit(me, m)}</div>${rate(me, m)}`
      : html`<p>You see the jobs of your departments. Totals, the limit and the credit are for company admins.</p>`}
    <h2>What it was spent on</h2>
    <form class="row" method="get" action="/ai-money"><label class="sr" for="month">Month</label>
      <select class="month" id="month" name="month">${options.map((x) => html`<option value="${x}" ${x === m.month ? html`selected` : ""}>${monthName(x)}</option>`)}</select><button>Show</button>
      <a class="btn" href="/ai-money/excel?month=${m.month}">Download for Excel</a></form>
    ${unmatched > 0 ? html`<p class="warn"><strong>Not matched to a job: ${usd(unmatched)}</strong>${m.rate ? html` (${inr(unmatched, m.rate.paise)})` : ""}. These calls are recorded under your company but no job here made them. They are in the sums above.</p>` : ""}
    ${m.departments.length ? html`<h3>By department and kind of job</h3><ul class="list rows spend">${m.departments.map((d) => html`<li class="d-${d.department}"><div class="who">${tag(d.department, d.name)}<span class="meta">${JOB_WORDS[d.department]?.kind ?? "Job"}, ${d.jobs} job${d.jobs === 1 ? "" : "s"}</span></div>
        ${meter(d.micro, top, `${d.name}: ${usd(d.micro)}`)}<span class="amount num">${both(d.micro, m)}</span></li>`)}</ul>
      <h3>Job by job, newest first</h3>${table(["Date", "Department", "What was asked", "Agent and model", "Cost", "Result"], m.jobs.map((j) => [
        when(j.at, false), tag(j.department, j.departmentName), asked(j), html`${agentOf(j)}<span class="meta">${j.models.map(modelWords).join("; ")}</span>`, cost(j, m), link(j),
      ]))}
      ${m.jobs.some((j) => j.unknown) ? html`<p class="quiet-line">"At most": a call was cut off or lost, so what it used is not known. It is counted at the most it could have cost.</p>` : ""}`
      : html`<p class="empty">No AI job in ${monthName(m.month)}.</p>`}`;
}

/** The same rows as the page, for Excel. Costs are numbers, in dollars. */
export function moneyDocument(m: Money, company: string): Document {
  const dollars = (micro: number) => (micro / 1_000_000).toFixed(6);
  const rupees = m.rate ? [`Cost in rupees (₹${(m.rate.paise / 100).toFixed(2)} to the dollar, ${m.rate.day})`] : [];
  const row = (cells: string[], micro: number) => [...cells, dollars(micro), ...(m.rate ? [(Math.round((micro * m.rate.paise) / 1_000_000) / 100).toFixed(2)] : [])];
  const unmatched = m.total?.unmatchedMicro ?? 0;
  return {
    title: masked(`AI money, ${company}, ${monthName(m.month)}`),
    advice: `Measured by this app, at Anthropic's prices as read on ${PRICES_READ}. Anthropic's bill is the exact one.`,
    sections: [],
    table: {
      columns: ["Date", "Department", "Kind of job", "What was asked", "Agent", "Model", "Note", "Cost in dollars", ...rupees],
      rows: [
        ...m.jobs.map((j) => row([
          new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(j.at)), j.departmentName, kindOf(j),
          masked(j.hidden ? "Only company admins may see this" : (j.question ?? "")), agentOf(j), j.models.map(modelWords).join("; "),
          [j.test ? "test, no cost" : "", j.unknown ? "at most: usage not known" : "", STATE[j.state]].filter(Boolean).join("; "),
        ], j.micro)),
        ...(unmatched > 0 ? [row(["", "", "", "Not matched to a job", "", "", ""], unmatched)] : []),
      ],
    },
  };
}

/** Under "Ask for work": what a job like this has cost, or our own guess, said as one. */
export function beforeLine(department: string, e: { jobs: number; averageMicro: number | null }, real: boolean): Safe {
  const usual = JOB_WORDS[department] ? ` The usual job costs ${JOB_WORDS[department].estimate}.` : "";
  const free = real ? "" : " Real AI is switched off now, so it costs nothing.";
  return e.averageMicro !== null
    ? html`<p class="quiet-line">A job like this costs about <strong>${usd(e.averageMicro)}</strong>, the average of your last ${e.jobs} here.${free} <a href="/ai-money">AI money</a></p>`
    : html`<p class="quiet-line">A request costs about $0.25, and more the first time and after files change, when the files are gone through first. This is our estimate of ${ESTIMATED_ON}, from our own test questions.${usual} No average of yours yet: you have ${e.jobs} finished job${e.jobs === 1 ? "" : "s"} here, and your own average is shown from 5.${free} <a href="/ai-money">AI money</a></p>`;
}

/** On a result's page: what the job that made it cost. */
export function afterLine(c: MoneyCost | null): Safe {
  if (!c) return html``;
  const many = c.shared > 1 ? ` for the whole job, which made ${c.shared} results` : "";
  return c.test ? html`<p class="quiet-line">AI cost: test, no cost. <a href="/ai-money">AI money</a></p>`
    : html`<p class="quiet-line">AI cost: <strong>${c.unknown ? "at most " : ""}${usd(c.micro)}</strong>${many}. <a href="/ai-money">AI money</a></p>`;
}
