import { csrfField, html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import { masked } from "./export/document.ts";
import { hundredths, usd } from "./money-words.ts";
import type { Me, Worth, WorthItem, WorthMonth, WorthOf, WorthSaid } from "./store.ts";
import { tag, table } from "./ui.ts";

/**
 * "What was it worth" (ADR-0071). Only what people said, never an estimate. Time and money are
 * never added together, and time is never turned into money. No scripts.
 */
export const TIMES: ReadonlyArray<readonly [minutes: number, label: string]> = [
  [0, "No time saved"], [15, "15 minutes"], [30, "30 minutes"], [60, "1 hour"], [120, "2 hours"],
  [240, "Half a day (4 hours)"], [480, "A day (8 hours)"], [960, "2 days (16 hours)"], [2400, "A week (40 hours)"],
];
export const MAX_SENTENCE = 300;

const count = (n: number, one: string) => `${n.toLocaleString("en-IN")} ${one}${n === 1 ? "" : "s"}`;
export function duration(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? count(h, "hour") : "", m || !h ? count(m, "minute") : ""].filter(Boolean).join(" ");
}
/** Eight-hour days; nothing under one day. */
export const workingDays = (minutes: number): string | null => (minutes >= 480 ? `about ${count(Math.round(minutes / 480), "working day")}` : null);
export function rupees(paise: number): string {
  const places = paise % 100 ? 2 : 0;
  return `₹${(paise / 100).toLocaleString("en-IN", { minimumFractionDigits: places, maximumFractionDigits: places })}`;
}
/** A typed amount of rupees as whole paise; commas only where they group digits. Null when it is not an amount, or is nothing. */
export function typedPaise(typed: string): number | null {
  const text = typed.trim().replace(/^₹\s*/, "");
  if (text.includes(",") && !/^(\d{1,3}(,\d{3})+|\d{1,2}(,\d{2})*,\d{3})(\.\d{1,2})?$/.test(text)) return null;
  return hundredths(text.replaceAll(",", "")) || null;
}
const monthName = (m: string) => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
const t = (v: string) => html`<bdi>${masked(v)}</bdi>`;
const post = (me: Me, to: string, inner: Safe) => html`<form method="post" action="${to}">${csrfField(me.csrf)}${inner}</form>`;

// ---- on a result's page ----------------------------------------------------------
export type Typed = { minutes: string; kind: string; amount: string; how: string };
const EMPTY: Typed = { minutes: "", kind: "", amount: "", how: "" };

export function worthForm(me: Me, result: string, typed: Typed = EMPTY): Safe {
  const radio = (value: string, label: string) => html`<label><input type="radio" name="kind" value="${value}" ${typed.kind === value ? html`checked` : ""}> ${label}</label>`;
  return post(me, `/outcome/results/${result}/worth`, html`
    <label>How long would this have taken you or your team? <select name="minutes" required><option value="">Choose</option>${TIMES.map(([v, label]) => html`<option value="${v}" ${typed.minutes === String(v) ? html`selected` : ""}>${label}</option>`)}</select></label>
    <details${typed.amount || typed.how || typed.kind ? html` open` : ""}><summary>It also saved or brought in money</summary>
      <fieldset><legend>Which</legend>${radio("saved", "Saved")}${radio("earned", "Brought in")}</fieldset>
      <label>Amount in rupees <input type="text" name="amount" inputmode="decimal" maxlength="20" value="${typed.amount}"></label>
      <label>How do you know? <input type="text" name="how" maxlength="300" value="${typed.how}"></label></details>
    <button>Save</button>`);
}

const money = (s: WorthSaid): Safe | "" =>
  s.moneyPaise === null ? "" : html`${rupees(s.moneyPaise)} ${s.moneyKind === "saved" ? "saved" : "brought in"}${s.confirmed ? "" : " (waiting for a company admin)"}`;

/** Nothing for practice, stand-in or not-right results. */
export function worthSection(me: Me, result: string, w: WorthOf): Safe | "" {
  if (!w.ask) return "";
  const s = w.said;
  return html`<div class="worth" id="worth"><h2>What was this worth?</h2>
    ${s
      ? html`<p><bdi>${s.by}</bdi> said: ${s.minutes ? duration(s.minutes) : "no time saved"}${s.moneyPaise === null ? "" : html`, ${money(s)}`}.${me.isAdmin && s.moneyPaise !== null && !s.confirmed ? html` <a href="/worth">Look at it</a>` : ""}</p>
        ${s.mine ? html`<details><summary>Say it again</summary>${worthForm(me, result)}</details>${post(me, `/outcome/results/${result}/worth/remove`, html`<button>Take it back</button>`)}` : ""}`
      : worthForm(me, result)}
    <p class="quiet-line">Only what you say counts. We never estimate.</p></div>`;
}

// ---- the page ----------------------------------------------------------------------
type Sums = { answers: number; said: number; minutes: number; savedPaise: number; earnedPaise: number };
const total = (months: WorthMonth[]): Sums =>
  months.reduce((a, m) => ({ answers: a.answers + m.answers, said: a.said + m.said, minutes: a.minutes + m.minutes, savedPaise: a.savedPaise + m.savedPaise, earnedPaise: a.earnedPaise + m.earnedPaise }),
    { answers: 0, said: 0, minutes: 0, savedPaise: 0, earnedPaise: 0 });

/** `ai`: the admins' AI cost by month; without it there is no such column. */
function byMonth(months: WorthMonth[], ai: Array<{ month: string; micro: number }> | null): Safe {
  const names = [...new Set([...months.map((m) => m.month), ...(ai ?? []).map((a) => a.month)])].sort().reverse();
  return table(["Month", "Answers", "Said for", "Time saved", "Money saved", "Money brought in", ...(ai ? ["AI cost"] : [])], names.map((name) => {
    const m = months.find((x) => x.month === name) ?? { answers: 0, said: 0, minutes: 0, savedPaise: 0, earnedPaise: 0 };
    return [monthName(name), m.answers, m.said, duration(m.minutes), rupees(m.savedPaise), rupees(m.earnedPaise), ...(ai ? [usd(ai.find((a) => a.month === name)?.micro ?? 0)] : [])];
  }));
}

function item(me: Me, i: WorthItem): Safe {
  const waits = i.moneyPaise !== null && !i.confirmed;
  const answer = (value: string, label: string) => html`<form class="inline" method="post" action="/worth/${i.id}/confirm">${csrfField(me.csrf)}<input type="hidden" name="answer" value="${value}"><button>${label}</button></form>`;
  return html`<li class="d-${i.department}"><div class="grow"><a class="name" href="/outcome/results/${i.result}">${t(i.title)}</a>
    <span class="meta"><span>Said by <bdi>${i.by}</bdi></span><span>Time: ${i.minutes ? duration(i.minutes) : "none"}</span>${i.moneyPaise === null ? "" : html`<span>${money(i)}</span>`}</span>
    ${i.how === null ? "" : html`<span class="meta">How they know: ${t(i.how)}</span>`}
    ${waits && me.isAdmin ? html`<p class="links">${answer("yes", "Yes, that is right")}${answer("no", "No, take the money out")}</p>` : ""}</div>
    ${tag(i.department, i.departmentName)}</li>`;
}

const SHARED_WHAT = "how many answers, how much time and money, by month. Never what was asked, the answers, the files or who said it.";

/** Everything the owner can see of a company that shares, said in full. */
function sharedList(mayName: boolean, quote: string | null): Safe {
  return html`<ul><li>Your totals: ${SHARED_WHAT}</li>
    <li>The date of your first answer, and the date you shared.</li>
    <li>${mayName ? "They may name your company when they show this to other companies." : "They may not name your company when they show this to other companies."}</li>
    <li>${quote === null ? "No sentence of yours." : "This sentence of yours, which they may show:"}</li></ul>
    ${quote === null ? "" : html`<pre><bdi>${quote}</bdi></pre>`}`;
}

function sharing(me: Me, w: Worth): Safe {
  const s = w.sharing!;
  return html`<h2 id="sharing">What ${ownerName()} may see</h2>
    ${s.totals
      ? html`<p>${ownerName()} can see this now:</p>${sharedList(s.mayName, s.quote)}
        ${post(me, "/worth/share/stop", html`<p>If you stop, it is gone from their page at once. What they already showed to somebody cannot be called back.</p><button>Stop sharing</button>`)}`
      : html`<p>Nothing is shared with ${ownerName()} now.</p>`}
    <details${s.totals ? "" : html` open`}><summary>${s.totals ? "Change what is shared" : "Share it"}</summary>${post(me, "/worth/share/preview", html`
      <label><input type="checkbox" name="totals" value="yes" ${s.totals ? html`checked` : ""}> Share our totals: ${SHARED_WHAT}</label>
      <label><input type="checkbox" name="name" value="yes" ${s.mayName ? html`checked` : ""}> They may name our company when they show this to other companies</label>
      <label>A sentence in your own words they may show (optional, up to ${MAX_SENTENCE} characters) <textarea name="text" rows="3" maxlength="${MAX_SENTENCE}">${s.quote ?? ""}</textarea></label>
      <button>Show what will be shared</button>`)}</details>`;
}

export function worthPage(me: Me, w: Worth, notice?: Safe): Safe {
  const all = total(w.months);
  const days = workingDays(all.minutes);
  const waiting = w.items.some((i) => i.moneyPaise !== null && !i.confirmed);
  const costs = me.isAdmin ? w.costs : null;
  const aiMicro = (costs?.ai ?? []).reduce((a, x) => a + x.micro, 0);
  const cost = costs
    ? html`<section class="panel"><h2>What it cost</h2><p><span class="key-face">${usd(aiMicro)}</span><br>AI cost since the start</p>
      ${costs.monthlyPaise ? html`<p><strong>${rupees(costs.monthlyPaise)}</strong> a month for this app</p>` : ""}<p class="quiet-line"><a href="/ai-money">AI money</a></p></section>`
    : "";
  return html`${notice ?? ""}
    ${all.said
      ? html`<div class="sums"><section class="panel"><h2>Time saved</h2><p><span class="key-face">${duration(all.minutes)}</span>${days ? html`<br>${days}` : ""}</p></section>
        <section class="panel"><h2>Money</h2><p><span class="key-face">${rupees(all.savedPaise)}</span><br>saved</p><p><span class="key-face">${rupees(all.earnedPaise)}</span><br>brought in</p></section>${cost}</div>
        <p><strong>Said for ${all.said} of ${count(all.answers, "answer")}.</strong> These are only the answers somebody said something about, since the start.${waiting ? " Money that waits for a company admin is not counted." : ""}</p>
        <h2>Month by month</h2>${byMonth(w.months, costs?.ai ?? null)}
        <h2>Where the numbers come from</h2><ul class="list rows">${w.items.map((i) => item(me, i))}</ul>`
      : html`<p class="empty">Nobody has said anything yet. Open a finished answer in <a href="/outcome">Outcome</a> and say what it was worth.</p>${cost}`}
    ${me.isAdmin && w.sharing ? sharing(me, w) : ""}`;
}

/** Exactly what will be shared, before anything is saved. `changed`: what was typed differs from it. */
export function sharePreview(me: Me, w: Worth, mayName: boolean, quote: string, changed: boolean): Safe {
  const fields: Array<[string, string]> = [["totals", "yes"], ...(mayName ? ([["name", "yes"]] as Array<[string, string]>) : []), ["text", quote]];
  return html`<p class="warn">Nothing has been saved yet.</p><p>If you say yes, ${ownerName()} can see this:</p>${sharedList(mayName, quote || null)}
    ${changed ? html`<p>Numbers, email addresses or hidden characters were masked or removed from your sentence.</p>` : ""}
    ${quote ? html`<p>Read it once more: <strong>names cannot be removed for certain</strong>. Take out any name you do not want to share.</p>` : ""}
    <h2>The numbers today</h2><p>They change as people say more, for as long as you share.</p>${byMonth(w.months, null)}
    ${post(me, "/worth/share", html`${fields.map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button>Share this with ${ownerName()}</button>`)}
    <p><a href="/worth">Do not share</a></p>`;
}
