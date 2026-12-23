import { csrfField, html, type Safe } from "../console/html.ts";
import { MAX_FEEDBACK } from "../feedback/mask.ts";
import { TOPICS, type Topic } from "../feedback/topics.ts";
import type { CompanyFeedback, Me, MyFeedback } from "./store.ts";

/** The feedback pages of the company site (ADR-0049). */
/** Topics the database knows for agents that do not exist yet: not offered to anyone. */
const NOT_BUILT: ReadonlySet<string> = new Set(["competitor_analyst", "marketing"]);
const topicName = (t: string) => TOPICS[t as Topic] ?? t;
const SHARED = "What you send here is shared with the maker of the app.";

export function feedbackPage(me: Me, mine: MyFeedback[], company: CompanyFeedback[] | null, notice?: Safe): Safe {
  const post = (path: string, inner: Safe) => html`<form method="post" action="${path}">${csrfField(me.csrf)}${inner}</form>`;
  const item = (f: MyFeedback) => html`<div><h3>${f.date} · ${topicName(f.topic)} · ${f.rating} of 5</h3>
    <pre><bdi>${f.text || "(no text)"}</bdi></pre>
    ${f.answer ? html`<p>Your answer:</p><pre><bdi>${f.answer}</bdi></pre>` : ""}
    ${f.withdrawn
      ? html`<p class="warn">Withdrawn. The maker of the app no longer sees it.</p>`
      : html`${f.question && !f.answer
          ? html`<p class="ok">${f.question}</p>${post(`/feedback/${f.id}/answer`, html`<label>Your answer (${SHARED}) <textarea name="text" rows="4" maxlength="${MAX_FEEDBACK}" required></textarea></label><button>Show what will be shared</button>`)}`
          : ""}
        ${f.inReview ? html`<p>It is part of a review. Withdrawing still removes it from what the maker sees.</p>` : ""}
        ${post(`/feedback/${f.id}/withdraw`, html`<button>Withdraw</button>`)}`}</div>`;
  return html`${notice ?? ""}<p class="warn">${SHARED} They get the text, the rating, the topic, your company's name and the date. Not your name or department. Do not write names or private details: numbers and email addresses are hidden, names cannot be removed for certain.</p>
    <form method="post" action="/feedback/preview">${csrfField(me.csrf)}
      <fieldset><legend>Rating (1 bad, 5 very good)</legend>${[1, 2, 3, 4, 5].map((n) => html`<label><input type="radio" name="rating" value="${n}" required> ${n}</label>`)}</fieldset>
      <label>About <select name="topic">${Object.entries(TOPICS).filter(([k]) => !NOT_BUILT.has(k)).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
      <label>What happened? (2,000 characters at most) <textarea name="text" rows="6" maxlength="${MAX_FEEDBACK}"></textarea></label>
      <button>Show what will be shared</button></form>
    <h2>Your feedback</h2>${mine.length ? mine.map(item) : html`<p class="empty">You have not sent any.</p>`}
    ${company
      ? html`<h2>Your company's feedback</h2><p>Only company admins see this. It does not say who wrote what.</p>
        ${company.length ? company.map((f) => html`<p><strong>${f.date} · ${topicName(f.topic)} · ${f.rating} of 5</strong>${f.withdrawn ? html` (withdrawn)` : ""}</p>
          ${f.withdrawn ? "" : html`<pre><bdi>${f.text || "(no text)"}</bdi></pre>${f.answer ? html`<pre><bdi>${f.answer}</bdi></pre>` : ""}`}`) : html`<p class="empty">None yet.</p>`}`
      : ""}`;
}

/** Exactly what will leave the company, before anything is sent. `changed`: what was typed differs from it. */
export function previewPage(me: Me, action: string, fields: Record<string, string>, shared: string, facts: Safe, changed: boolean): Safe {
  return html`<p class="warn">${SHARED} Nothing has been sent yet.</p>${facts}
    <p>Exactly this text will be shared:</p><pre><bdi>${shared || "(no text)"}</bdi></pre>
    ${changed ? html`<p>Numbers, email addresses or hidden characters were masked or removed.</p>` : ""}
    <p>Read it once more: <strong>names cannot be removed for certain</strong>. Take out any name you do not want to share.</p>
    <form method="post" action="${action}">${csrfField(me.csrf)}${Object.entries({ ...fields, text: shared }).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}<button>Send it to the maker of the app</button></form>
    <p><a href="/feedback">Do not send</a></p>`;
}

export const facts = (me: Me, rating: string, topic: string): Safe =>
  html`<p>Company: ${me.companyName} · Rating: ${rating} of 5 · About: ${topicName(topic)} · Date: today</p>`;
