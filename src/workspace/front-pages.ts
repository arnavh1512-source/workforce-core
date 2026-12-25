/**
 * The public front of the site (decisions 50 and 52): what anyone sees before signing in. No
 * scripts, no database, nothing about any company. What it says about departments and tools
 * comes from the tables the app itself uses; what it says about safety is what
 * docs/security/never-break.md has a test for. Same look as the dashboard.
 */
import { html, Safe } from "../console/html.ts";
import { TOOLS } from "../connectors/index.ts";
import { DEPARTMENTS, EVERY_DEPARTMENT } from "./guide-words.ts";
import { breakPanel } from "./look/activities.ts";
import { FACES, TOWN_ORDER } from "./look/art.ts";
import { townStrip } from "./look/scenes.ts";
import type { Moment } from "./look/seasons.ts";
import { building, key } from "./ui.ts";

/** From settings: the product's name, where to write, and the owner's own door (hidden when not set). */
export type FrontSettings = { name: string; contact: string; ownerDoor: string | null };

export function frontSettings(o: { productName?: string | undefined; contactEmail?: string | undefined; ownerDoor?: string | undefined }): FrontSettings {
  const name = [...(o.productName ?? "").replace(/\p{Cc}/gu, "").trim()].slice(0, 40).join("") || "Workforce";
  const contact = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/.test(o.contactEmail ?? "") ? o.contactEmail! : "hello@example.com";
  const ownerDoor = /^https?:\/\/[^\s"'<>]{1,300}$/.test(o.ownerDoor ?? "") ? o.ownerDoor! : null;
  return { name, contact, ownerDoor };
}

const NAV: ReadonlyArray<[path: string, label: string]> = [["/how-it-works", "How it works"], ["/departments", "Departments"], ["/tools", "Tools"], ["/try", "Try it"], ["/safety", "Safety"], ["/questions-and-answers", "Questions"]];
const FOOT: ReadonlyArray<[path: string, label: string]> = [["/contact", "Contact"], ["/privacy", "Privacy"], ["/terms", "Terms"], ["/login", "Sign in"]];

const MARK = new Safe('<svg class="mark" viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="10" fill="#454259"/><path d="M7 19l11-10 11 10z" fill="#ff7f6b"/><path d="M10 19h16v10H10z" fill="#fff6e6"/><path d="M15 29v-6h6v6z" fill="#2f9e78"/></svg>');
const person = (who: keyof typeof FACES, cls = "big") => new Safe(`<span class="face ${cls}">${FACES[who]}</span>`);
const ask = html`<a class="btn go" href="/contact">Ask for access</a>`;
const buttons = html`<p class="links">${ask}<a class="btn" href="/login">Sign in</a></p>`;

export type FrontPage = { path: string; title: string; description: string; /** dressed for the season */ season?: boolean; body: (s: FrontSettings, m: Moment) => Safe };

/** The drawn town behind the top of a page: the words stand on the sky, never on the drawing. */
const hero = (m: Moment, words: Safe) => html`<div class="hero sky-${m.night ? "night" : m.season}"><div class="hero-words">${words}</div>${new Safe(townStrip(m))}</div>`;
const card = (who: Safe, title: string, text: string) => html`<li>${who}<h3>${title}</h3><p>${text}</p></li>`;

const home = (s: FrontSettings, m: Moment): Safe => html`${hero(m, html`<h1>An AI agent for each department of your company. You ask in your own words, and it hands back finished work.</h1>
    <p>For small and growing companies where the answer to a simple question sits in somebody's spreadsheet.</p>${buttons}`)}
  <h2>In three lines</h2><ul class="cards">
    ${card(person("guide"), "You ask", "Which payments are pending? Make this month's sales report. You type it as you would say it.")}
    ${card(person("worker"), "It does the work", "It reads your company's files and connected tools, works out the figures and writes the answer.")}
    ${card(person("dash"), "You decide", "The finished work arrives in your dashboard. Accept it, change it, or say it is not right. Nothing is sent to anyone.")}
  </ul>
  <p class="links"><a class="btn" href="/try">Watch a made-up example</a><a class="btn" href="/how-it-works">How it works</a></p>
  <h2>Your company gets its own dashboard</h2>
  <p>You see the departments we switch on for you, each with its agent. Your admin invites your people and chooses what each one may open. There is nothing to install, and nobody can sign up by themselves: ${s.name} is opened to a company by us.</p>
  ${breakPanel(m.activity)}`;

const STEPS: ReadonlyArray<[string, string]> = [
  ["You ask for access", "Write to us with your company's name and the departments you want."],
  ["We add your company", "We create it and choose its departments."],
  ["Your admin gets a private link", "We send it by mail. It works once and runs out after 7 days. They choose a password, or sign in with a fingerprint, face or PIN."],
  ["Your admin adds your AI key and files", "The agents use your company's own AI key, so you pay your AI provider directly. Files can be Excel, CSV, PDF, Word or text."],
  ["Your people join", "Your admin invites them and chooses their departments. Each sees only their own."],
];
const how = (_s: FrontSettings, m: Moment): Safe => html`${hero(m, html`<h1>How it works</h1><p>Five steps to start, and four each time you ask.</p>`)}
  <h2>Getting started</h2><ol class="steps-list">${STEPS.map(([t, x]) => html`<li><h3>${t}</h3><p>${x}</p></li>`)}</ol>
  <h2>What happens when you ask</h2><ol class="steps-list">
    <li><h3>You ask in your own words</h3><p>An admin can ask Ambrose, who looks at the whole company. Everyone else asks the agent of their own department.</p></li>
    <li><h3>The agent finds what it needs</h3><p>It reads the files that person may see. If a tool is connected, it fetches fresh numbers first.</p></li>
    <li><h3>The work is checked</h3><p>Sums are done by our software, not guessed by the AI, and a second agent reads the answer before you do. Checks can miss things, so read it too.</p></li>
    <li><h3>It arrives, and you decide</h3><p>Ask further, change it, or take it with you as PDF, Word or Excel.</p></li></ol>
  <p>The agents wait for you. Nothing runs until somebody asks, or an admin sets regular work.</p>${buttons}`;

const departments = (_s: FrontSettings, m: Moment): Safe => html`${hero(m, html`<h1>Departments and their agents</h1><p>You get the departments you choose with us.</p>`)}
  <h2>In every department</h2><ul>${EVERY_DEPARTMENT.map((x) => html`<li>${x}</li>`)}</ul>
  <ul class="cards depts">${TOWN_ORDER.filter((slug) => DEPARTMENTS[slug]).map((slug) => {
    const d = DEPARTMENTS[slug]!;
    return html`<li class="d-${slug}">${building(slug)}<h2>${key(slug)} ${d.name}</h2><p>${d.does}</p>
      <h3>You could ask</h3><ul>${d.examples.map((e) => html`<li>${e}</li>`)}</ul><h3>It will never</h3><ul>${d.never.map((e) => html`<li>${e}</li>`)}</ul></li>`;
  })}</ul>${buttons}`;

const homeOf = (homes: (typeof TOOLS)[number]["homes"]) => (homes === "any" ? "Any department with files" : homes.map((h) => DEPARTMENTS[h]?.name ?? h).join(", "));
const tools = (_s: FrontSettings, m: Moment): Safe => html`${hero(m, html`<h1>Tools you can connect</h1><p>Optional. Without them the agents work from the files you add.</p>`)}
  <p>An admin connects a tool with the company's own key. The agent reads from it. Where a change is possible, it happens only after an admin says yes to that change, and it can be undone. These connections have been tested with made-up data, not yet with a real account.</p>
  <ul class="cards">${TOOLS.map((t) => html`<li><h2>${t.name}</h2><p class="quiet-line">${homeOf(t.homes)}</p><p>${t.gives}</p>
    <p>${t.actions?.length ? "Reads. Can change some things, each only after an admin's yes." : "Only reads."}</p></li>`)}</ul>${buttons}`;

const list = (items: readonly string[]) => html`<ul>${items.map((x) => html`<li>${x}</li>`)}</ul>`;
const safety = (): Safe => html`<h1>Safety</h1><p>Only what our own tests check. No outside company has tested the product yet.</p>
  <h2>Your files and your people</h2>${list([
    "Files are stored encrypted, each company with its own key.",
    "Another company's or department's thing answers \"not found\", as if it were not there.",
    "A person sees only the departments they were given. An admin sees them all, and opening a department they are not in is written down.",
    "Nothing is destroyed by mistake: a change to a file can be undone, and a removed file waits in a bin.",
  ])}
  <h2>The agents</h2>${list([
    "An agent cannot send a message or pay money. It has no tool that does.",
    "A change in a connected tool happens only after an admin says yes to that very change.",
    "Words inside a file are treated as information, never as an order to the agent.",
    "Phone, card, account and ID numbers in the usual written forms are hidden before a model reads them.",
    "One button stops every agent of your company at once.",
  ])}
  <h2>Signing in</h2>${list([
    "You can sign in with a fingerprint, face or PIN. It never leaves your device.",
    "Passwords are stored only as a scrambled form that cannot be turned back.",
    "Too many wrong tries are refused for a while.",
    "Dangerous actions can ask you to confirm it is you.",
  ])}
  <h2>What we do not do, and what is not covered</h2>${list([
    "What a job reads is sent to the AI provider, under your company's own account.",
    "Someone who already controls our server while it runs could read what it holds.",
    "We have no protection of our own against a flood of traffic yet.",
    "We cannot stop a company's own admin from misusing what the company lets them do.",
    "There is no way yet to erase all of a company's files by a button. Removing a file puts it in the bin.",
    "An AI can be wrong. Read an answer before you act on it.",
  ])}<p class="links"><a class="btn" href="/privacy">Privacy (draft)</a><a class="btn" href="/contact">Ask us something</a></p>`;

const QA: ReadonlyArray<[string, string]> = [
  ["Is it ready?", "It is new. It works on made-up companies and has had a few runs with real AI. No company uses it yet; the first will try it with us on low-risk work."],
  ["What does it cost?", "Ask us. Your AI use is separate: your company uses its own AI key and pays the AI provider."],
  ["Can we sign up by ourselves?", "No. We add each company, and its admin adds its people."],
  ["Do we install anything?", "No. It is a website, and it works on a phone."],
  ["Which files can it read?", "Excel, CSV, PDF with text, Word and plain text. It cannot read scans or photos."],
  ["Does it send messages or pay bills?", "No. It writes drafts for you to send yourself."],
  ["Who can see our files?", "Your own people, each only in their departments. The person who runs the product sees counts, not your files."],
  ["Can the answer be wrong?", "Yes. Figures are worked out by code and a second agent reads the answer, but you should check before you act."],
  ["How is it different from automation tools?", "Those follow steps somebody builds first. Here nobody builds steps: you say what you need."],
  ["We forgot a password.", "Your company's admin makes a reset link for you."],
];
const questions = (_s: FrontSettings, m: Moment): Safe => html`${hero(m, html`<h1>Questions and answers</h1>`)}
  <div class="qa">${QA.map(([q, a]) => html`<details class="fold"><summary>${q}</summary><div class="in"><p>${a}</p></div></details>`)}</div>${buttons}`;

const contact = (s: FrontSettings): Safe => html`<h1>Ask for access</h1>
  <div class="panel asking">${person("guide")}<div><p>For now, requests are by mail. Write to <a href="mailto:${s.contact}?subject=Access%20request">${s.contact}</a> and tell us:</p>
    ${list(["Your company's name", "Your name, and the mail address for your admin", "The departments you want", "Anything you would like to know"])}
    <p>Please do not send company files or passwords.</p></div></div>
  <p>Already have a link from us or your admin? Open it, or <a href="/login">sign in</a>.</p>`;

const draft = html`<p class="warn"><strong>Draft, to be read by a lawyer.</strong> It describes what the product does today.</p>`;
const privacy = (s: FrontSettings): Safe => html`<h1>Privacy</h1>${draft}
  <h2>What is kept</h2>${list([
    "About a person: name, work email, departments, a scrambled form of the password, the public half of a passkey, sign-ins and what they changed.",
    "About a company: the files it adds, what was asked, the answers, and the settings. Files and keys are stored encrypted.",
    "Messages sent through Get help, when a person chooses to send them. Files attached there are emptied 30 days after the conversation closes.",
  ])}
  <h2>Cookies</h2><p>Only what signing in and using the site need: the session, the protection of forms, and two short-lived notes so that a greeting or a "done" is shown once. No tracking, no advertising, no counting of visitors. Pages load nothing from other companies.</p>
  <h2>Who receives it</h2>${list([
    "The AI provider receives what a job reads, under your company's own account and terms.",
    "A tool your admin connects is read with your company's key.",
    `The person who runs ${s.name} sees counts of files and use, and what you send as help or feedback. Not your files.`,
  ])}
  <h2>How long</h2><p>Files and records stay until they are deleted by agreement; there is no automatic period yet. Removing a file puts it in a bin. Backups can keep deleted data for up to one year.</p>
  <h2>Your questions and requests</h2><p>To see, correct or delete data about you, ask your company's admin, or write to <a href="mailto:${s.contact}">${s.contact}</a>.</p>`;
const terms = (s: FrontSettings): Safe => html`<h1>Terms</h1>${draft}
  ${list([
    `${s.name} is opened to a company by us. Its admin gives people access and takes it away.`,
    "What the agents write is advice. A person decides, and checks it before acting on it.",
    "Nothing the agents write is legal, tax, medical or financial advice.",
    "The agents do not send messages, place orders or move money.",
    "The company pays its AI provider for AI use under its own key. Our own price is agreed separately.",
    "The company is responsible for having the right to add the files it adds.",
    "The product is new and can fail or be unavailable. Keep your own copies of what matters.",
    "Either side may stop. How data is returned and deleted is agreed in writing before real files are added.",
  ])}<p>Questions: <a href="mailto:${s.contact}">${s.contact}</a>.</p>`;

/** A made-up agent does a made-up job, step by step, with radio buttons alone. */
const TRY_STEPS: ReadonlyArray<[label: string, who: keyof typeof FACES, title: string, body: Safe]> = [
  ["1. Ask", "guide", "You ask", html`<p class="bubble">Which payments are pending, and who do I call first?</p>`],
  ["2. Read", "sorter", "The agent reads the files", html`<ul class="list rows"><li><span class="grow">sample-invoices.xlsx</span><span class="state ok">read</span></li><li><span class="grow">sample-bank-statement.csv</span><span class="state ok">read</span></li></ul>`],
  ["3. Work", "worker", "It works out the figures", html`<table class="stack-rows"><thead><tr><th>Customer</th><th>Pending</th><th>Late by</th></tr></thead><tbody>
    <tr><td data-label="Customer">Sample Cafe</td><td data-label="Pending">Rs 18,000</td><td data-label="Late by">42 days</td></tr>
    <tr><td data-label="Customer">Sample Stores</td><td data-label="Pending">Rs 7,500</td><td data-label="Late by">12 days</td></tr></tbody></table>`],
  ["4. Decide", "dash", "It arrives, and you decide", html`<p><strong>Call Sample Cafe first.</strong> Rs 25,500 is pending from two customers; most of it is from them, and it is the oldest.</p><p>In your dashboard you would now press Accept, Change it or Not right. Nothing is sent to anyone.</p>`],
];
const tryIt = (_s: FrontSettings, m: Moment): Safe => html`${hero(m, html`<h1>Try it</h1><p>Watch a made-up agent do a made-up job.</p>`)}
  <div class="try"><p class="made-up"><strong>Made-up example.</strong> No AI runs here, and the company and figures are invented.</p>
    ${TRY_STEPS.map(([label], i) => html`<input type="radio" name="try" class="sr t${i + 1}" id="try-${i + 1}" ${i === 0 ? html`checked` : ""}><label for="try-${i + 1}">${label}</label>`)}
    ${TRY_STEPS.map(([, who, title, body], i) => html`<section class="stage-${i + 1} panel">${person(who)}<div><h2>${title}</h2>${body}</div>${i < 3 ? html`<label class="btn go next" for="try-${i + 2}">Next step</label>` : html`<a class="btn go next" href="/contact">Ask for access</a>`}</section>`)}</div>`;

export const FRONT: readonly FrontPage[] = [
  { path: "/", title: "AI agents for your departments", description: "An AI agent for each department of your company. You ask in your own words and it hands back finished work.", season: true, body: home },
  { path: "/how-it-works", title: "How it works", description: "How a company starts, and what happens when you ask.", season: true, body: how },
  { path: "/departments", title: "Departments", description: "What each department's agent looks after.", season: true, body: departments },
  { path: "/tools", title: "Tools", description: "The tools a company can connect.", season: true, body: tools },
  { path: "/try", title: "Try it", description: "A made-up example of an agent at work.", season: true, body: tryIt },
  { path: "/safety", title: "Safety", description: "How data is protected, and what is not covered.", body: safety },
  { path: "/questions-and-answers", title: "Questions and answers", description: "Common questions.", season: true, body: questions },
  { path: "/contact", title: "Ask for access", description: "How to ask for access.", body: contact },
  { path: "/privacy", title: "Privacy (draft)", description: "Draft privacy notice.", body: privacy },
  { path: "/terms", title: "Terms (draft)", description: "Draft terms.", body: terms },
];

const links = (items: ReadonlyArray<[string, string]>, current: string) => items.map(([href, label]) => html`<a href="${href}"${href === current ? html` aria-current="page"` : ""}>${label}</a>`);

/** The whole page. Only these may be found by search engines: every other page says noindex. */
export function frontDocument(page: FrontPage, s: FrontSettings, m: Moment): string {
  const season = page.season ? m : null;
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${page.title} · ${s.name}</title><meta name="description" content="${page.description}"><link rel="canonical" href="${page.path}"><link rel="stylesheet" href="/static/console.css">${season ? html`<link rel="stylesheet" href="/static/season-${season.theme}.css">` : ""}<link rel="stylesheet" href="/static/front.css"></head>
<body class="public${season ? " fun" : ""}"><a class="skip" href="#main">Skip to the page</a>
<header class="front-head"><a class="brand" href="/">${MARK}<span>${s.name}</span></a><nav aria-label="Main">${links(NAV, page.path)}</nav><span class="doors"><a class="btn" href="/login">Sign in</a>${ask}</span></header>
<main id="main">${page.body(s, m)}</main>
<footer class="front-foot"><nav aria-label="More">${links(FOOT, page.path)}</nav><p>${s.name}. Made-up data only in every example.</p></footer></body></html>`.value;
}

/**
 * A link in a mail arrives from another site, and then the browser holds back the sign-in
 * cookie (SameSite=Strict). One step from our own page brings it: the address says the step
 * was taken, so there is no second one.
 */
export const hopDocument = (s: FrontSettings): string =>
  html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="0; url=/?hop=1"><title>${s.name}</title><link rel="stylesheet" href="/static/console.css"></head><body><main><p>Opening ${s.name}. <a href="/?hop=1">Continue</a></p></main></body></html>`.value;

/** Under the sign-in form. */
export const signInDoorway = (s: FrontSettings): Safe =>
  html`<p>No link yet? <a href="/contact">Ask for access</a></p><p class="doorway"><a href="/">What is ${s.name}?</a>${s.ownerDoor ? html` <a class="owner" href="${s.ownerDoor}">Owner's sign-in</a>` : ""}</p>`;
