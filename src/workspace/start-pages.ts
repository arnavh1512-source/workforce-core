import { csrfField, html, type Safe } from "../console/html.ts";
import { uploadForm } from "./agent-pages.ts";
import { BUSINESS_KINDS } from "./business-kinds.ts";
import { examplesFor, type Asked } from "./file-questions.ts";
import { DEPARTMENTS } from "./guide-words.ts";
import type { Business } from "./kind-pages.ts";
import { why } from "./outcome-pages.ts";
import type { AskLine, Me, OutcomePage, Tour } from "./store.ts";
import { icon, tag } from "./ui.ts";

/** The easy start (ADR-0094): one step at a time until the first question is asked, and questions with one press to ask them. No scripts. */
export type Step = "kind" | "file" | "key" | "ask";
export type Start = { step: Step; steps: Step[]; business: Business; questions: Asked[] };

/** Where a company's first day stands; null when it is over, put away, or this is not an admin. */
export function firstDay(me: Me, tour: Tour, b: Business | null, realAi: boolean, questions: Asked[]): Start | null {
  const c = tour.checklist;
  if (!me.isAdmin || !me.departments.length || !c || !b || tour.dismissed || c.task) return null;
  const steps: Step[] = ["kind", "file", ...(realAi ? (["key"] as const) : []), "ask"];
  const done: Record<Step, boolean> = { kind: !!b.kind && Object.hasOwn(BUSINESS_KINDS, b.kind), file: c.files, key: c.key, ask: false };
  return { step: steps.find((s) => !done[s])!, steps, business: b, questions };
}

/** Back to Home afterwards, where the first day goes on. */
const THEN = html`<input type="hidden" name="then" value="start">`;

/** One question, asked with one press in the person's own name. What it costs stands beside the list. */
const askButton = (me: Me, q: Asked, start: boolean) => html`<li>${tag(q.department, DEPARTMENTS[q.department]?.name ?? q.department)}<span class="grow">${q.question}</span>
  <form class="inline" method="post" action="/d/${q.department}/ask">${csrfField(me.csrf)}<input type="hidden" name="question" value="${q.question}">${start ? THEN : ""}<button>Ask this<span class="sr">: ${q.question}</span></button></form></li>`;
export const askList = (me: Me, questions: readonly Asked[], start = false): Safe => html`<ul class="list rows asks">${questions.map((q) => askButton(me, q, start))}</ul>`;

const NAMES: Record<Step, string> = { kind: "Your business", file: "Your first file", key: "Your AI key", ask: "Your first answer" };

export function startCard(me: Me, s: Start, cost: Safe): Safe {
  const kind = s.business.kind && Object.hasOwn(BUSINESS_KINDS, s.business.kind) ? BUSINESS_KINDS[s.business.kind]! : null;
  const at = s.steps.indexOf(s.step);
  const track = html`<ol class="steps" aria-label="Your first day">${s.steps.map((x, i) => html`<li class="${i < at ? "is-done" : i === at ? "is-now" : ""}"${i === at ? html` aria-current="step"` : ""}>${i < at ? icon("check", "i") : html`<b>${i + 1}</b>`}<span>${NAMES[x]}</span></li>`)}</ol>`;
  const inside: Record<Step, () => Safe> = {
    kind: () => html`<h2>What kind of business are you?</h2><p>Then we show only what fits you. You can change it later.</p>
      <form class="kinds" method="post" action="/business">${csrfField(me.csrf)}${THEN}${Object.entries(BUSINESS_KINDS).map(([id, k]) => html`<button name="kind" value="${id}">${k.label}</button>`)}</form>`,
    file: () => {
      // Only for departments this company has.
      const files = (kind ?? BUSINESS_KINDS.other!).files.filter((f) => me.departments.some((d) => d.slug === f.department));
      const first = files[0] ?? { name: "A file you use every week", where: "Excel, CSV, PDF or Word", department: me.departments[0]!.slug }, rest = files.slice(1);
      return html`<h2>Add one file: ${first.name}</h2><p>${first.where}. One is enough to start. We check it and show you what you can ask.</p>
        ${uploadForm(me, `/d/${first.department}/files?start=1`, "Add this file")}
        <p class="quiet-line">Do not have it here? Any of these will do${rest.length ? html`: ${rest.map((f) => f.name).join(", ")}` : ""}. Files are kept encrypted, and only your own people can open them.</p>`;
    },
    key: () => html`<h2>Add your AI key</h2><p>The agents work with your company's own key, so you see and limit what is spent. It is kept encrypted and never shown again.</p><p class="links"><a class="btn go" href="/ai-key">Add the key</a></p>`,
    ask: () => {
      const files = s.questions.length > 0;
      const d = [...s.business.filled, ...me.departments.map((x) => x.slug)].find((x) => examplesFor(s.business.kind, x).length && me.departments.some((y) => y.slug === x)) ?? me.departments[0]!.slug;
      const list = files ? s.questions : examplesFor(s.business.kind, d).map((question) => ({ department: d, question }));
      return html`<h2>Get your first answer</h2><p>${files ? "Your files can answer these. Press one:" : "Press one of these:"}</p>${askList(me, list, true)}${cost}
        <p>Or ask in your own words:</p><form method="post" action="/ask">${csrfField(me.csrf)}${THEN}<label class="sr" for="own-words">Your question</label><textarea id="own-words" name="question" rows="2" required maxlength="2000"></textarea><button>Ask</button></form>`;
    },
  };
  return html`<section class="panel first-day" aria-labelledby="first-day"><p class="tour-who" id="first-day">Step ${at + 1} of ${s.steps.length}</p>${track}${inside[s.step]()}</section>`;
}

/** After the first question, until the first decision: where the answer is. */
export function firstAnswer(me: Me, tour: Tour, page: OutcomePage): Safe | "" {
  const c = tour.checklist, a = page.asks.find((x) => x.result) ?? page.asks[0];
  if (!me.isAdmin || !c || tour.dismissed || !c.task || c.decision || !a) return "";
  const under = a.state === "asked" || a.state === "working" || a.state === "being_carried";
  const reason = a.why && Object.hasOwn(why(), a.why) ? why()[a.why] : null;
  const [head, say, href, go] = a.result ? ["Your first answer is here", "Read it, then press Accept, or say what is not right.", `/outcome/results/${a.result}`, "Read it"]
    : under ? ["Your first answer is being made", reason ?? "It arrives here by itself, usually in a few minutes. You can close this page.", "/outcome#asked", "See where it is"]
    : ["Your first question was not answered", reason ?? "Ask it again, or ask something else.", `/d/${a.department}/ask`, "Ask again"];
  return html`<section class="panel first-day"><h2>${head}</h2><p>${say}</p><p class="links"><a class="btn go" href="${href}">${go}</a></p></section>`;
}

/** Where a request is, for somebody who only wants to know: is my answer there? */
const WHERE: Readonly<Record<AskLine["state"], string>> = {
  asked: "Being worked on", working: "Being worked on", being_carried: "Nearly there", arrived: "Ready", sent_back: "Not finished. Ask again", cancelled: "Cancelled", failed: "It did not work. Ask again", nothing_new: "Nothing new",
};
/**
 * The one thing on the desk that everybody needs (ADR-0094): a box to ask in, questions to press, and one's own
 * answers. An admin's box is Ambrose's, above this; `box` is for everybody else.
 */
export function askHome(me: Me, questions: readonly Asked[], asks: readonly AskLine[], real: boolean, box: boolean): Safe | "" {
  if (!me.departments.length) return "";
  const mine = asks.filter((a) => a.state !== "cancelled" && !a.practice && !a.regular && a.by === me.name).slice(0, 3);
  const one = me.departments.length === 1 ? html`<input type="hidden" name="department" value="${me.departments[0]!.slug}">`
    : html`<label>Who should do it? <select name="department">${me.departments.map((d) => html`<option value="${d.slug}">${d.name}</option>`)}</select></label>`;
  return html`<section class="ask-home">${box ? html`<form method="post" action="/ask">${csrfField(me.csrf)}${THEN}
      <label for="ask-box">What would you like to know, or get done?</label><textarea id="ask-box" name="question" rows="3" required maxlength="2000" placeholder="Write it as you would say it"></textarea>${one}<button class="go">Ask</button></form>` : ""}
    ${questions.length ? html`<h2>Or press one of these</h2>${askList(me, questions, true)}<p class="quiet-line">${real ? "Each question costs your company about $0.25." : "Asking costs nothing now: real AI is switched off."}</p>` : ""}
    ${mine.length ? html`<h2>Your answers</h2><ul class="list rows">${mine.map((a) => html`<li><div class="grow"><span class="name"><bdi>${a.question.length > 120 ? `${a.question.slice(0, 119)}…` : a.question}</bdi></span><span class="meta">${a.why && !a.result && Object.hasOwn(why(), a.why) ? why()[a.why] : WHERE[a.state]}</span></div>${a.result ? html`<a class="btn go" href="/outcome/results/${a.result}">Read it</a>` : ""}</li>`)}</ul>` : ""}</section>`;
}
