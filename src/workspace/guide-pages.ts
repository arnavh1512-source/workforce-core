import { csrfField, html, type Safe } from "../console/html.ts";
import { CARD, WORDS } from "./guide-words.ts";
import { searchWords, TOPICS, topicsFor, type Topic } from "./guide-topics.ts";
import type { GuideFound, GuideHit, Me } from "./store.ts";

/** The Guide (ADR-0048): written topics, and a search over what this person may see. */
function topic(me: Me, t: Topic): Safe {
  const links = t.links.flatMap(([href, label]) =>
    href.includes("{department}") ? me.departments.slice(0, 13).map((d) => [href.replace("{department}", d.slug), `${label}: ${d.name}`] as const) : [[href, label] as const]);
  const all = links.map(([href, label]) => html`<a href="${href}">${label}</a> `);
  return html`<div class="topic"><h3>${t.title}</h3><p>${t.answer}</p>${
    links.length > 4 ? html`<details><summary>Choose where to open it</summary><p class="choices">${all}</p></details>` : html`<p>${all}</p>`}</div>`;
}

const hits = (title: string, list: GuideHit[], href: (h: GuideHit) => string): Safe =>
  list.length ? html`<h3>${title}</h3><ul>${list.map((h) => html`<li><a href="${href(h)}"><bdi>${h.title}</bdi></a> (${h.where})</li>`)}</ul>` : html``;

export function guidePage(me: Me, q: string, found: GuideFound | null): Safe {
  const asked = searchWords(q).length > 0 || q.trim() !== "";
  const topics = topicsFor(q, me.isAdmin);
  const nothing = found && !Object.values(found).some((l) => l.length);
  return html`<form method="get" action="/guide"><label>Ask me: "Where is ..." or "How do I ..." <input type="text" name="q" value="${q}" maxlength="200"></label><button>Ask</button></form>
    ${asked ? "" : html`<div class="links"><a class="btn" href="/meet">${WORDS.meet}</a><form class="inline" method="post" action="/tour/restart">${csrfField(me.csrf)}<button>${CARD.again}</button></form></div>`}
    ${!asked
      ? html`<h2>Common questions</h2>${TOPICS.filter((t) => me.isAdmin || !t.admin).map((t) => topic(me, t))}`
      : html`${topics.length ? html`<h2>How to</h2>${topics.map((t) => topic(me, t))}` : ""}
        <h2>In your things</h2>
        ${found ? html`${hits("Files", found.files, (h) => `/files/${h.id}`)}${hits("Courier parcels", found.parcels, (h) => `/parcels/${h.id}`)}
          ${hits("Suggestions", found.suggestions, () => "/suggestions")}${hits("Questions", found.questions, () => "/questions")}${hits("In your Inbox", found.inbox, (h) => `/inbox/${h.id}`)}` : ""}
        ${!found || nothing ? html`<p class="empty">I found nothing with those words in what you may see.</p>` : ""}
        <p>I only look in your own departments. If what you need belongs to another one, ask a company admin for access, or ask that department to send it with the Courier.</p>
        ${topics.length ? "" : html`<p><a href="/guide">All common questions</a></p>`}`}`;
}
