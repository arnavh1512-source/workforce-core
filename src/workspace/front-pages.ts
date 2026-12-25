/**
 * The public site (decisions 50, 52 and 54, ADR-0086): what anyone sees before signing in. No database and
 * nothing about any company. The home page is one story told twice over from the same words: a film of the
 * town as a white model, and, without WebGL, without scripts, on small screens or with less movement asked,
 * a still page with pictures of each scene. Every sentence is here, in HTML. What it says about departments
 * and tools comes from the tables the app itself uses; what it says about safety is what
 * docs/security/never-break.md has a test for.
 */
import { html, Safe } from "../console/html.ts";
import { TOOLS } from "../connectors/index.ts";
import { DEPARTMENTS } from "./guide-words.ts";

/** From settings: the product's name, where to write, and the owner's own door (hidden when not set). */
export type FrontSettings = { name: string; contact: string; ownerDoor: string | null };

export function frontSettings(o: { productName?: string | undefined; contactEmail?: string | undefined; ownerDoor?: string | undefined }): FrontSettings {
  const name = [...(o.productName ?? "").replace(/\p{Cc}/gu, "").trim()].slice(0, 40).join("") || "Workforce";
  const contact = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/.test(o.contactEmail ?? "") ? o.contactEmail! : "hello@example.com";
  const ownerDoor = /^https?:\/\/[^\s"'<>]{1,300}$/.test(o.ownerDoor ?? "") ? o.ownerDoor! : null;
  return { name, contact, ownerDoor };
}

/** Where "Ask for access" leads. The form is being built there; until it is, the address leads to contact. */
export const ASK = "/ask-for-access";
/** Addresses that moved: [old, new, status]. A 302 is one that will change back. */
export const MOVED: ReadonlyArray<[from: string, to: string, status: 301 | 302]> = [
  ["/how-it-works", "/#ask", 301],
  ["/departments", "/#departments", 301],
  ["/try", "/#ask", 301],
  ["/tools", "/questions-and-answers#tools", 301],
];

const NAV: ReadonlyArray<[path: string, label: string]> = [["/safety", "Safety"], ["/questions-and-answers", "Questions"], ["/login", "Sign in"]];
const FOOT: ReadonlyArray<[path: string, label: string]> = [["/safety", "Safety"], ["/questions-and-answers", "Questions"], ["/contact", "Contact"], ["/privacy", "Privacy"], ["/terms", "Terms"], ["/login", "Sign in"]];

const MARK = new Safe('<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 11.2 12 3l10 8.2V21H2z"/><path class="door" d="M9.4 21v-6.2h5.2V21z"/></svg>');
const askButton = html`<a class="button solid" href="${ASK}">Ask for access</a>`;
const list = (items: readonly string[]) => html`<ul>${items.map((x) => html`<li>${x}</li>`)}</ul>`;

export type FrontPage = { path: string; title: string; description: string; body: (s: FrontSettings, files: boolean) => Safe };

/** The top of a page that is not the home: large words and, where there is one, a piece of the model beside them. */
const detail = (files: boolean, name: string, cls = "detail") =>
  files ? html`<img class="${cls}" src="/front/img/d-${name}.webp" width="1600" height="900" loading="${cls === "band" ? "eager" : "lazy"}" decoding="async" alt="">` : "";

/** A picture of one scene of the film, for the still page. */
const still = (files: boolean, name: string, alt: string) =>
  files ? html`<figure class="still"><img src="/front/img/${name}.webp" width="1200" height="900" loading="lazy" decoding="async" alt="${alt}"></figure>` : "";

/**
 * The same scene for a small screen: the pictures in layers that move with the scroll (main.js). Hidden, and so
 * not fetched, unless this is a small screen with movement wanted. `over` is what stands in front, in HTML.
 */
const layers = (files: boolean, id: string, alt: string, pictures: ReadonlyArray<[name: string, layer: string]>, over: Safe | string = "") =>
  files ? html`<div class="scene scene-${id}" role="img" aria-label="${alt}"><div class="view">${pictures.map(([name, layer]) => html`<div class="l l-${layer}"><img src="/front/img/p-${name}.webp" width="720" height="900" loading="lazy" decoding="async" alt=""></div>`)}${over}</div></div>` : "";

const scene = (files: boolean, id: string, alt: string, pictures: ReadonlyArray<[name: string, layer: string]>, over: Safe | string = "") =>
  html`${still(files, id, alt)}${layers(files, id, alt, pictures, over)}`;

// ---- the home page -----------------------------------------------------------
/** The made-up job the film does. The total is worked out here, as the product works its sums out in code. */
export const EXAMPLE: ReadonlyArray<[customer: string, amount: number, late: number]> = [["Sample Cafe", 18_000, 42], ["Sample Stores", 7_500, 12], ["Sample Traders", 12_250, 27]];
export const EXAMPLE_TOTAL = EXAMPLE.reduce((sum, [, amount]) => sum + amount, 0);
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const QUESTION = "Which customers have not paid?";

/** Each department and its house in the town, and what comes back from the first question one could ask it. */
export const HOUSES: ReadonlyArray<[department: string, house: string, comesBack: string]> = [
  ["finance", "finance", "Where the money goes, the figures behind it, and the file each came from."],
  ["sales", "sales", "The month's sales: what moved, what did not, ready to read."],
  ["invoices", "invoice", "The unpaid bills, oldest first, with the total."],
  ["reports", "reports", "One page with the numbers that matter, worked out from your files."],
  ["customer_support", "support", "The complaints in order of urgency, with a reply drafted."],
  ["front_desk", "frontdesk", "A reply written for you to check and send yourself."],
  ["marketing", "marketing", "What each advert brought in, from the figures you hold."],
  ["hr", "hr", "A job post in plain words, for you to edit."],
  ["legal", "legal", "The key points, dates and risks. Not legal advice."],
  ["it", "it", "The access that looks wrong, for a person to change."],
  ["procurement", "procurement", "The quotes side by side, by their full cost."],
  ["inventory", "inventory", "What is running low, and when to buy."],
  ["operations", "operations", "Where orders wait, and for how long."],
];

/** The chapters, in the film's order: their address on the page and the name in the progress line. */
export const CHAPTERS: ReadonlyArray<[id: string, name: string]> = [["dawn", "Start"], ["ask", "Ask"], ["work", "Work"], ["check", "Check"], ["answer", "Decide"], ["departments", "Departments"], ["ambrose", "Ambrose"], ["night", "Begin"]];

const ledger = (kind: "work" | "check") => html`<table class="ledger" data-ledger="${kind}">
  <caption>Made-up example</caption>
  <thead><tr><th scope="col">Customer</th><th scope="col">Late by</th><th scope="col">Pending</th></tr></thead>
  <tbody>${EXAMPLE.map(([customer, amount, late]) => html`<tr><th scope="row">${customer}</th><td>${late} days</td><td class="sum"><span data-amount="${amount}">${rupees(amount)}</span></td></tr>`)}</tbody>
  <tfoot><tr><th scope="row">Total</th><td></td><td class="sum"><span data-total>${rupees(EXAMPLE_TOTAL)}</span></td></tr></tfoot></table>`;

const chapter = (id: string, extra: Safe | string, words: Safe) =>
  html`<section id="${id}" class="ch ch-${id}" aria-labelledby="h-${id}"><div class="pin"><div class="words">${words}</div>${extra}</div></section>`;

const home = (s: FrontSettings, files: boolean): Safe => html`
  ${files ? html`<div class="stage" aria-hidden="true"><canvas id="town"></canvas><img class="poster" src="/front/img/hero.webp" width="1600" height="1000" fetchpriority="high" alt=""></div>` : ""}
  ${chapter("dawn", scene(files, "dawn", "A white model of a small town at dawn: a house for each department around a park.", [["town", "base"]]), html`
    <h1 id="h-dawn">An AI agent for each department of your company.</h1>
    <div class="after"><p class="lead">Ask in your own words. It goes through your company's files, does the work and hands it back finished.</p>
    <p class="actions">${askButton}<a class="button" href="#ask">See it work</a></p></div>`)}
  ${chapter("ask", scene(files, "ask", "A line of blue light runs along the streets of the model to one building.", [["ask", "base"], ["ask-line", "line"]]), html`
    <h2 id="h-ask">You ask.</h2>
    <p class="question" data-question="${QUESTION}">${QUESTION}</p>
    <p>Type it the way you would say it to a colleague.</p>`)}
  ${chapter("work", scene(files, "work", "Only the Invoices building has its colour. Its roof is lifted and three invoices stand in the air above it.", [["work", "base"], ["work-white", "white"], ["work-roof", "roof"]],
    html`${EXAMPLE.map(([customer, amount], i) => html`<p class="leaf leaf-${i + 1}" aria-hidden="true"><span>${customer}</span><strong>${rupees(amount)}</strong></p>`)}`), html`
    <h2 id="h-work">One department does the work.</h2>
    <p>The Invoices agent opens the files you may see. Our software adds up the figures, so the AI does not have to guess a sum.</p>
    ${ledger("work")}`)}
  ${chapter("check", scene(files, "check", "A second line of light goes round the building, checking the work.", [["work", "base"], ["ring", "ring"]]), html`
    <h2 id="h-check">A second agent reads it first.</h2>
    ${ledger("check")}
    <p class="verdict">Read and passed on. Checks can miss things, so read it too.</p>`)}
  ${chapter("answer", scene(files, "answer", "The finished work lies as one sheet on the long table in the Outcome hall.", [["hall", "base"], ["hall-blue", "colour"]], html`<p class="leaf leaf-hall" aria-hidden="true"><span>Call Sample Cafe first.</span><strong>${rupees(EXAMPLE_TOTAL)}</strong></p>`), html`
    <h2 id="h-answer">You decide.</h2>
    <div class="slot"><article class="answer" aria-label="Made-up example of a finished answer">
      <p class="from">Invoices, in Outcome. Made-up example.</p>
      <h3>Call Sample Cafe first.</h3>
      <p>${rupees(EXAMPLE_TOTAL)} is pending from three customers. Sample Cafe owes the most, and for the longest.</p>
      <p class="source">From sample-invoices.xlsx and sample-payments.csv</p>
      <div class="choose" role="group" aria-label="What you would do with it">
        <button type="button" data-say="Accepted. It stays in Outcome, and you can take it with you as PDF, Word or Excel. Nothing was sent to anyone.">Accept</button>
        <button type="button" data-say="Say what to change and the agent works on it again. This is an example, so nothing runs here.">Change it</button>
        <button type="button" data-say="Marked as not right. You can say why and ask again. Nothing was sent to anyone.">Not right</button>
      </div>
      <p class="said" role="status">Nothing has been sent.</p>
    </article></div>`)}
  ${chapter("departments", scene(files, "departments", "The whole town seen from above, every department's house in its own colour.", [["depts-white", "base"], ["depts", "colour"]]), html`
    <h2 id="h-departments">Thirteen departments.</h2>
    <p>Pick one to see a question people ask it. You get the ones you choose with us. The two white houses are not departments: the Town Hall, and Outcome, where finished work arrives.</p>
    <ul class="depts">${HOUSES.map(([slug, house, comesBack]) => {
      const d = DEPARTMENTS[slug]!;
      return html`<li class="d-${house}" data-house="${house}"><button type="button" aria-pressed="false">${d.name}</button><div class="what"><p class="asks">${d.examples[0]}</p><p>${comesBack}</p><p class="never">It will never: ${d.never.join(" ").toLowerCase()}</p></div></li>`;
    })}</ul>`)}
  ${chapter("ambrose", scene(files, "ambrose", "Evening over the town. Arcs of light run from every department to the Town Hall.", [["evening", "base"], ["arcs", "arcs"]]), html`
    <h2 id="h-ambrose">Ambrose sees the whole company.</h2>
    <p>Your admin asks Ambrose, who looks across every department, or has one report about the whole company each morning.</p>
    <div class="brief"><p class="asks">What needs me this week?</p>
      <dl><div><dt>Invoices</dt><dd>Who to call about money that is late</dd></div><div><dt>Sales</dt><dd>What fell, and a likely reason</dd></div><div><dt>Support</dt><dd>The complaint that keeps coming back</dd></div></dl>
      <p class="source">Made-up example of what a morning report holds.</p></div>`)}
  ${chapter("night", scene(files, "night", "The town at night with its windows lit.", [["night", "base"]]), html`
    <h2 id="h-night">Three steps to begin.</h2>
    <ol class="steps">
      <li>Ask for access, with your company's name and the departments you want.</li>
      <li>We add your company. Your admin gets a private link by mail.</li>
      <li>Your admin adds your AI key and your files, and invites your people.</li>
    </ol>
    <p class="actions">${askButton}<a class="button" href="/questions-and-answers">Common questions</a></p>
    <p class="new">${s.name} is new. We begin with a few companies, on low-risk work.</p>`)}
  <nav class="reel" aria-label="Chapters"><ol>${CHAPTERS.map(([id, name]) => html`<li><a href="#${id}">${name}</a></li>`)}</ol><span class="line" aria-hidden="true"></span></nav>`;

// ---- the other pages -----------------------------------------------------------
const opening = (title: string, lead: string, extra: Safe | string = "", picture: Safe | string = "") => html`<div class="opening"><h1>${title}</h1><div class="under"><p class="lead">${lead}</p>${extra}</div></div>${picture}`;
const part = (title: string, items: readonly string[], picture: Safe | string = "", id = "") => html`<section class="part${picture ? " pictured" : ""}"${id ? html` id="${id}"` : ""}><h2>${title}</h2>${list(items)}${picture}</section>`;

const safety = (_s: FrontSettings, files: boolean): Safe => html`${opening("Your work, kept safe.", "Only what our own tests check is said here. No outside company has tested the product yet.", "", detail(files, "hall", "band"))}
  ${part("Your files and your people", [
    "Files are stored encrypted, each company with its own key.",
    "Another company's or department's thing answers \"not found\", as if it were not there.",
    "A person sees only the departments they were given. An admin sees them all, and opening a department they are not in is written down.",
    "A change to a file can be undone, and a removed file waits in a bin.",
  ], detail(files, "files"))}
  ${part("The agents", [
    "An agent cannot send a message or pay money. It has no tool that does.",
    "A change in a connected tool happens only after an admin says yes to that very change.",
    "Words inside a file are treated as information, never as an order to the agent.",
    "Phone, card, account and ID numbers in the usual written forms are hidden before a model reads them.",
    "One button stops every agent of your company at once.",
  ], detail(files, "line"))}
  ${part("Signing in", [
    "You can sign in with a fingerprint, face or PIN. It never leaves your device.",
    "Passwords are stored only as a scrambled form that cannot be turned back.",
    "Too many wrong tries are refused for a while.",
    "Dangerous actions can ask you to confirm it is you.",
  ], detail(files, "door"))}
  ${part("What is not covered", [
    "What a job reads is sent to the AI provider, under your company's own account.",
    "We cannot stop a company's own admin from misusing what the company lets them do.",
    "There is no button yet that erases all of a company's files. Removing a file puts it in the bin.",
    "An AI can be wrong. Read an answer before you act on it.",
  ])}<p class="actions"><a class="button" href="/privacy">Privacy (draft)</a><a class="button" href="/contact">Ask us something</a></p>`;

const QA: ReadonlyArray<[group: string, items: ReadonlyArray<[question: string, answer: string]>]> = [
  ["Before you start", [
    ["Is it ready?", "It is new. It works on made-up companies and has had a few runs with real AI. No company uses it yet; the first will try it with us on low-risk work."],
    ["What does it cost?", "Ask us. Your AI use is separate: your company uses its own AI key and pays the AI provider."],
    ["Can we sign up by ourselves?", "No. We add each company, and its admin adds its people."],
    ["Do we install anything?", "No. It is a website, and it works on a phone."],
    ["How does a company start?", "You ask for access. We create your company and choose its departments with you. Your admin gets a private link that works once and runs out after 7 days, adds your AI key and files, and invites your people."],
  ]],
  ["Using it", [
    ["What happens when I ask?", "The agent reads the files you may see, fetching fresh numbers first if a tool is connected. Sums are done by our software, and a second agent reads the answer before you do. It arrives in Outcome, where you can ask further, change it, or take it as PDF, Word or Excel."],
    ["Which files can it read?", "Excel, CSV, PDF with text, Word and plain text. It cannot read scans or photos."],
    ["Does it send messages or pay bills?", "No. It writes drafts for you to send yourself."],
    ["Do the agents work on their own?", "They wait for you. Nothing runs until somebody asks, or an admin sets regular work."],
    ["Can the answer be wrong?", "Yes. Figures are worked out by code and a second agent reads the answer, but you should check before you act."],
  ]],
  ["Your company's things", [
    ["Who can see our files?", "Your own people, each only in their departments. The person who runs the product sees counts, not your files."],
    ["How is it different from automation tools?", "Those follow steps somebody builds first. Here nobody builds steps: you say what you need."],
    ["We forgot a password.", "Your company's admin makes a reset link for you."],
  ]],
];
const homeOf = (homes: (typeof TOOLS)[number]["homes"]) => (homes === "any" ? "Any department with files" : homes.map((h) => DEPARTMENTS[h]?.name ?? h).join(", "));
const PICTURES = ["door", "files", "line"];
const questions = (_s: FrontSettings, files: boolean): Safe => html`${opening("Common questions.", "If yours is not here, write to us.", "", detail(files, "roofs", "band"))}
  ${QA.map(([group, items], i) => html`<section class="part pictured"><h2>${group}</h2><div>${items.map(([q, a]) => html`<details><summary>${q}</summary><p>${a}</p></details>`)}</div>${detail(files, PICTURES[i]!)}</section>`)}
  <section class="part" id="tools"><h2>Tools to connect</h2><div>
    <p>Optional: without them the agents work from the files you add. An admin connects a tool with the company's own key, and the agent reads from it. Where a change is possible, it happens only after an admin says yes to that change, and it can be undone. These connections have been tried with made-up data, not yet with a real account.</p>
    <dl class="tools">${TOOLS.map((t) => html`<div><dt>${t.name}</dt><dd>${t.gives} <span>${homeOf(t.homes)}. ${t.actions?.length ? "Reads, and can change some things after an admin's yes." : "Only reads."}</span></dd></div>`)}</dl></div></section>
  <p class="actions">${askButton}<a class="button" href="/contact">Ask us something</a></p>`;

const contact = (s: FrontSettings, files: boolean): Safe => html`${opening("Write to us.", "A person reads what you send.", html`<p class="actions"><a class="button solid" href="mailto:${s.contact}">Write to ${s.contact}</a><a class="button" href="${ASK}">Ask for access</a></p>`, detail(files, "roofs", "band"))}
  <section class="part"><h2>Want to use it?</h2><div><p>Ask for access with your company's name and the departments you want. Please do not send company files or passwords.</p></div></section>
  <section class="part"><h2>Already invited?</h2><div><p>Open the link from us or your admin, or <a href="/login">sign in</a>.</p></div></section>`;

const draft = html`<p class="draft"><strong>Draft, to be read by a lawyer.</strong> It describes what the product does today.</p>`;
const privacy = (s: FrontSettings): Safe => html`${opening("Privacy.", "What is kept, and who receives it.", draft)}
  ${part("What is kept", [
    "About a person: name, work email, departments, a scrambled form of the password, the public half of a passkey, sign-ins and what they changed.",
    "About a company: the files it adds, what was asked, the answers, and the settings. Files and keys are stored encrypted.",
    "Messages sent through Get help, when a person chooses to send them. Files attached there are emptied 30 days after the conversation closes.",
    "When you ask for access: what you write in that form, for up to 90 days. Phone, card, account and ID numbers in it are masked before it is saved.",
  ])}
  <section class="part"><h2>Cookies</h2><p>Only what signing in and using the site need: the session (for up to 30 days if you choose to stay signed in on your own device), the protection of forms, and two short-lived notes so that a greeting or a "done" is shown once. No tracking, no advertising, no counting of visitors. Pages load nothing from other companies.</p></section>
  ${part("Who receives it", [
    "The AI provider receives what a job reads, under your company's own account and terms.",
    "A tool your admin connects is read with your company's key.",
    `The person who runs ${s.name} sees counts of files and use, and what you send as help or feedback. Not your files.`,
  ])}
  <section class="part"><h2>How long</h2><p>Files and records stay until they are deleted by agreement; there is no automatic period yet. Removing a file puts it in a bin. Backups can keep deleted data for up to one year.</p></section>
  <section class="part"><h2>Your requests</h2><p>To see, correct or delete data about you, ask your company's admin, or write to <a href="mailto:${s.contact}">${s.contact}</a>.</p></section>`;
const terms = (s: FrontSettings): Safe => html`${opening("Terms.", "Short, for now.", draft)}
  ${part("Using the product", [
    `${s.name} is opened to a company by us. Its admin gives people access and takes it away.`,
    "What the agents write is advice. A person decides, and checks it before acting on it.",
    "Nothing the agents write is legal, tax, medical or financial advice.",
    "The agents do not send messages, place orders or move money.",
    "The company pays its AI provider for AI use under its own key. Our own price is agreed separately.",
    "The company is responsible for having the right to add the files it adds.",
    "The product is new and can fail or be unavailable. Keep your own copies of what matters.",
    "Either side may stop. How data is returned and deleted is agreed in writing before real files are added.",
  ])}<p>Questions: <a href="mailto:${s.contact}">${s.contact}</a>.</p>`;

export const FRONT: readonly FrontPage[] = [
  { path: "/", title: "AI agents for your departments", description: "An AI agent for each department of your company. You ask in your own words and it hands back finished work.", body: home },
  { path: "/safety", title: "Safety", description: "How data is protected, and what is not covered.", body: safety },
  { path: "/questions-and-answers", title: "Questions", description: "How it works, the tools you can connect, and common questions.", body: questions },
  { path: "/contact", title: "Contact", description: "How to write to us.", body: contact },
  { path: "/privacy", title: "Privacy (draft)", description: "Draft privacy notice.", body: privacy },
  { path: "/terms", title: "Terms (draft)", description: "Draft terms.", body: terms },
];

const links = (items: ReadonlyArray<[string, string]>, current: string) => items.map(([href, label]) => html`<a href="${href}"${href === current ? html` aria-current="page"` : ""}>${label}</a>`);

/**
 * The whole page. Only these may be found by search engines: every other page says noindex. `files` says the
 * site was given the public files (apps/front-files.ts); without them the pages are their words alone.
 */
export function frontDocument(page: FrontPage, s: FrontSettings, files: boolean): string {
  const isHome = page.path === "/";
  const head = !files ? "" : html`<link rel="preload" href="/front/fonts/display-500.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/front/fonts/text-400.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/front/front.css">${isHome ? html`<script src="/front/js/mode.js" data-page="home"></script><script type="module" src="/front/js/main.js"></script>` : ""}`;
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${page.title} · ${s.name}</title><meta name="description" content="${page.description}"><link rel="canonical" href="${page.path}">${head}</head>
<body class="public ${isHome ? "home" : "inner"}"><a class="skip" href="#main">Skip to the page</a>
<header class="head"><a class="brand" href="/">${MARK}<span>${s.name}</span></a><nav aria-label="Main">${links(NAV, page.path)}${askButton}</nav></header>
<main id="main" tabindex="-1">${page.body(s, files)}</main>
<footer class="foot"><nav aria-label="More">${links(FOOT, page.path)}</nav><p>${s.name}. Every name and figure in an example is made up.</p></footer></body></html>`.value;
}

/**
 * A link in a mail arrives from another site, and then the browser holds back the sign-in
 * cookie (SameSite=Strict). One step from our own page brings it: the address says the step
 * was taken, so there is no second one.
 */
export const hopDocument = (s: FrontSettings): string =>
  html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="0; url=/?hop=1"><title>${s.name}</title><link rel="stylesheet" href="/static/console.css"></head><body><main><p>Opening ${s.name}. <a href="/?hop=1">Continue</a></p></main></body></html>`.value;
