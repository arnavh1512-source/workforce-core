/**
 * The public site (decisions 50, 52 and 54, ADR-0086): what anyone sees before signing in. No database and
 * nothing about any company. The home page is one story told twice over from the same words: a film of the
 * town in its own colours, and, without WebGL, without scripts, on small screens or with less movement asked,
 * a still page with pictures of each scene. Every sentence is here, in HTML. What it says about departments
 * and tools comes from the tables the app itself uses; what it says about safety is what
 * docs/security/never-break.md has a test for.
 */
import { html, Safe } from "../console/html.ts";
import { PUBLIC_DEPARTMENTS, rupees } from "./front-departments.ts";
import { departmentIndex, departmentPage, starting, TRIED, whatItDoes } from "./front-more.ts";
import { findMyMoney } from "./front-money.ts";
import { ASK, askButton, detail, list, opening } from "./front-parts.ts";
import { DEPARTMENTS } from "./guide-words.ts";

/** From settings: the product's name, where to write, and the owner's own door (hidden when not set). */
export type FrontSettings = { name: string; contact: string; ownerDoor: string | null };

export function frontSettings(o: { productName?: string | undefined; contactEmail?: string | undefined; ownerDoor?: string | undefined }): FrontSettings {
  const name = [...(o.productName ?? "").replace(/\p{Cc}/gu, "").trim()].slice(0, 40).join("") || "Workforce";
  const contact = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/.test(o.contactEmail ?? "") ? o.contactEmail! : "hello@example.com";
  const ownerDoor = /^https?:\/\/[^\s"'<>]{1,300}$/.test(o.ownerDoor ?? "") ? o.ownerDoor! : null;
  return { name, contact, ownerDoor };
}

export { ASK };
/** Addresses that moved: [old, new, status]. A 302 is one that will change back. */
export const MOVED: ReadonlyArray<[from: string, to: string, status: 301 | 302]> = [
  ["/how-it-works", "/what-it-does", 301],
  ["/try", "/#ask", 301],
  ["/tools", "/what-it-does#tools", 301],
];

const NAV: ReadonlyArray<[path: string, label: string]> = [["/what-it-does", "What it does"], ["/departments", "Departments"], ["/starting", "Starting"], ["/safety", "Safety"], ["/questions-and-answers", "Questions"], ["/login", "Sign in"]];
const FOOT: ReadonlyArray<[path: string, label: string]> = [["/what-it-does", "What it does"], ["/departments", "Departments"], ["/find-my-money", "Find my money"], ["/starting", "Starting"], ["/safety", "Safety"], ["/questions-and-answers", "Questions"], ["/contact", "Contact"], ["/privacy", "Privacy"], ["/terms", "Terms"], ["/login", "Sign in"]];

const MARK = new Safe('<svg class="mark" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 11.2 12 3l10 8.2V21H2z"/><path class="door" d="M9.4 21v-6.2h5.2V21z"/></svg>');
export type FrontPage = { path: string; title: string; description: string; /** The colour of its band (front.css); without one, blue. */ colour?: string; body: (s: FrontSettings, files: boolean) => Safe };

/** A picture of one scene of the film, for the still page. */
const still = (files: boolean, name: string, alt: string) =>
  files ? html`<figure class="still"><img src="/front/img/${name}.webp" width="1200" height="900" loading="lazy" decoding="async" alt="${alt}"></figure>` : "";

/**
 * The same scene for a small screen: the pictures in layers that move with the scroll (main.js). Hidden, and so
 * not fetched, unless this is a small screen with movement wanted. `over` is what stands in front, in HTML.
 */
/** The first screen's picture is wide; the others are tall. */
const tall = (name: string) => (name === "town" ? 560 : 900);
const layers = (files: boolean, id: string, alt: string, pictures: ReadonlyArray<[name: string, layer: string]>, over: Safe | string = "") =>
  files ? html`<div class="scene scene-${id}" role="img" aria-label="${alt}"><div class="view">${pictures.map(([name, layer]) => html`<div class="l l-${layer}"><img src="/front/img/p-${name}.webp" width="720" height="${tall(name)}" loading="lazy" decoding="async" alt=""></div>`)}${over}</div></div>` : "";

const scene = (files: boolean, id: string, alt: string, pictures: ReadonlyArray<[name: string, layer: string]>, over: Safe | string = "") =>
  html`${still(files, id, alt)}${layers(files, id, alt, pictures, over)}`;

/** The product in one look, on the first screen: what one can ask six of the departments. The rest are one press away. */
export const GLANCE: ReadonlyArray<[slug: string, helps: string]> = [
  ["sales", "\u201cWhy did sales fall, and what should we do?\u201d"],
  ["customer_support", "\u201cWhat do our customers complain about most?\u201d"],
  ["operations", "\u201cWhich orders are stuck, and why?\u201d"],
  ["inventory", "\u201cWhat should we order this week?\u201d"],
  ["invoices", "\u201cWho has not paid us? Write them a polite note.\u201d"],
  ["hr", "\u201cWrite a job post for a new salesman.\u201d"],
];
const glance = (): Safe => html`<div class="glance"><p class="top">Things people can ask it</p><ul>${GLANCE.map(([slug, helps]) => {
  const d = PUBLIC_DEPARTMENTS.find((x) => x.slug === slug)!;
  return html`<li class="d-${d.house}" data-house="${d.house}"><a href="${d.path}"><h2>${DEPARTMENTS[slug]!.name}</h2><p>${helps}</p></a></li>`;
})}</ul>
    <p class="source">It prepares, and you decide. It never sends or pays. <a href="/departments">All thirteen departments</a> <a href="/find-my-money">An example, start to end</a></p></div>`;

// ---- the home page -----------------------------------------------------------
/** The made-up job the film does. The total is worked out here, as the product works its sums out in code. */
export const EXAMPLE: ReadonlyArray<[customer: string, amount: number, late: number]> = [["Sample Distributors", 18_40_000, 42], ["Sample Retail", 7_25_000, 12], ["Sample Exports", 12_60_000, 27]];
export const EXAMPLE_TOTAL = EXAMPLE.reduce((sum, [, amount]) => sum + amount, 0);
const QUESTION = "Which receivables are overdue, and from whom?";

/** Each department and its house in the town, and what comes back from the first question one could ask it. */
export const HOUSES: ReadonlyArray<[department: string, house: string, comesBack: string]> = PUBLIC_DEPARTMENTS.map((x) => [x.slug, x.house, x.comesBack]);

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
  ${chapter("dawn", scene(files, "dawn", "A small town in the morning: a house for each department around a park.", [["town", "base"]]), html`
    <h1 id="h-dawn">An assistant that has read all your company's files.</h1>
    <div class="after"><p class="lead">Ask it in plain words, as you would ask a person. It looks in your Excel and Tally lists and your papers, finds the answer, and writes it up for you. There is one for each department.</p>
    <p class="actions">${askButton}<a class="button" href="#ask">See it work</a></p></div>
    ${glance()}`)}
  ${chapter("ask", scene(files, "ask", "A line of red light runs along the streets of the town to one building.", [["ask", "base"], ["ask-line", "line"]]), html`
    <h2 id="h-ask">You ask.</h2>
    <p class="question" data-question="${QUESTION}">${QUESTION}</p>
    <p>Type it the way you would say it to a colleague.</p>
    <p class="more"><a href="/what-it-does">Everything it does</a></p>`)}
  ${chapter("work", scene(files, "work", "The Invoices building is lit. Its roof is lifted and three invoices stand in the air above it.", [["work", "base"], ["work-white", "white"], ["work-roof", "roof"]],
    html`${EXAMPLE.map(([customer, amount], i) => html`<p class="leaf leaf-${i + 1}" aria-hidden="true"><span>${customer}</span><strong>${rupees(amount)}</strong></p>`)}`), html`
    <h2 id="h-work">One department does the work.</h2>
    <p>The Invoices agent opens the files you may see. Our software adds up the figures, so the AI does not have to guess a sum.</p>
    ${ledger("work")}
    <p class="more"><a href="/departments/invoices">More about Invoices</a></p>`)}
  ${chapter("check", scene(files, "check", "A line of white light goes round the building, checking the work.", [["work", "base"], ["ring", "ring"]]), html`
    <h2 id="h-check">A second agent reads it first.</h2>
    ${ledger("check")}
    <p class="verdict">Read and passed on. Checks can miss things, so read it too.</p>
    <p class="more"><a href="/safety">How your work is kept safe</a></p>`)}
  ${chapter("answer", scene(files, "answer", "The finished work lies as one sheet on the long table in the Outcome hall.", [["hall", "base"], ["hall-blue", "colour"]], html`<p class="leaf leaf-hall" aria-hidden="true"><span>Call Sample Distributors first.</span><strong>${rupees(EXAMPLE_TOTAL)}</strong></p>`), html`
    <h2 id="h-answer">You decide.</h2>
    <div class="slot"><article class="answer" aria-label="Made-up example of a finished answer">
      <p class="from">Invoices, in Outcome. Made-up example.</p>
      <h3>Call Sample Distributors first.</h3>
      <p>${rupees(EXAMPLE_TOTAL)} is overdue from three customers. Sample Distributors owes the most, and for the longest.</p>
      <p class="source">From sample-receivables.xlsx and sample-bank-statement.csv</p>
      <div class="choose" role="group" aria-label="What you would do with it">
        <button type="button" data-say="Accepted. It stays in Outcome, and you can take it with you as PDF, Word or Excel. Nothing was sent to anyone.">Accept</button>
        <button type="button" data-say="Say what to change and the agent works on it again. This is an example, so nothing runs here.">Change it</button>
        <button type="button" data-say="Marked as not right. You can say why and ask again. Nothing was sent to anyone.">Not right</button>
      </div>
      <p class="said" role="status">Nothing has been sent.</p>
    </article></div>
    <p class="more"><a href="/what-it-does#answer">What a result holds</a></p>`)}
  ${chapter("departments", scene(files, "departments", "The whole town seen from above, every department's house in its own colour.", [["depts-white", "base"], ["depts", "colour"]]), html`
    <h2 id="h-departments">Thirteen departments.</h2>
    <p>Pick one to see a question people ask it. Start with one or two. The house with the clock is the Town Hall; the hall with the columns is Outcome. <a href="/departments">All departments</a></p>
    <ul class="depts">${PUBLIC_DEPARTMENTS.map((x) => {
      const d = DEPARTMENTS[x.slug]!;
      return html`<li class="d-${x.house}" data-house="${x.house}"><button type="button" aria-pressed="false">${d.name}</button><div class="what"><p class="asks">${x.asks[0]!}</p><p>${x.comesBack}</p><p class="never">It will never: ${d.never.join(" ").toLowerCase()} <a href="${x.path}">All about ${d.name}</a></p></div></li>`;
    })}</ul>`)}
  ${chapter("ambrose", scene(files, "ambrose", "Evening over the town. Arcs of light run from every department to the Town Hall.", [["evening", "base"], ["arcs", "arcs"]]), html`
    <h2 id="h-ambrose">Ambrose sees the whole company.</h2>
    <p>Your admin asks Ambrose, who looks across every department, or has one report about the whole company each morning.</p>
    <div class="brief"><p class="asks">What needs me this week?</p>
      <dl><div><dt>Invoices</dt><dd>Who to call about money that is late</dd></div><div><dt>Sales</dt><dd>What fell, and a likely reason</dd></div><div><dt>Support</dt><dd>The complaint that keeps coming back</dd></div></dl>
      <p class="source">Made-up example of what a morning report holds.</p></div>
    <p class="more"><a href="/what-it-does#ambrose">More about Ambrose</a></p>`)}
  ${chapter("night", scene(files, "night", "The town at night with its windows lit.", [["night", "base"]]), html`
    <h2 id="h-night">Three steps to begin.</h2>
    <ol class="steps">
      <li>Tell us your company and the one or two departments to start with.</li>
      <li>We add your company. Your admin adds your AI key and files.</li>
      <li>Run a measured trial on real, low-risk work. Then add more.</li>
    </ol>
    <p class="actions">${askButton}<a class="button" href="/starting">How a trial runs</a></p>
    <p class="new">${s.name} is new. We begin with a few companies, one or two departments at a time.</p>`)}
  <nav class="reel" aria-label="Chapters"><ol>${CHAPTERS.map(([id, name]) => html`<li><a href="#${id}">${name}</a></li>`)}</ol><span class="line" aria-hidden="true"></span></nav>`;

// ---- the other pages -----------------------------------------------------------
const part = (title: string, items: readonly string[], picture: Safe | string = "", id = "") => html`<section class="part${picture ? " pictured" : ""}"${id ? html` id="${id}"` : ""}><h2>${title}</h2>${list(items)}${picture}</section>`;

const safety = (_s: FrontSettings, files: boolean): Safe => html`${opening("Your work, kept safe.", "Only what our own tests check is said here. No outside company has tested the product yet.", "", detail(files, "hall", "band"))}
  ${part("Your files and your people", [
    "Files are stored encrypted, each company with its own key.",
    "Another company's or department's thing answers \"not found\", as if it were not there.",
    "A person sees only the departments they were given. An admin sees them all, and opening a department they are not in is written down.",
    "Changes to people, files and connected tools are written down, and most can be undone. A removed file waits in a bin.",
    "Each company uses its own AI key and its own account with the AI provider.",
  ], detail(files, "files"))}
  ${part("The agents", [
    "An agent cannot send a message or pay money. It has no tool that does.",
    "A change in a connected tool happens only after an admin says yes to that very change.",
    "Words inside a file are treated as information, never as an order to the agent.",
    "Phone, card, account and ID numbers in the usual written forms are hidden before a model reads them.",
    "One button stops every agent of your company at once.",
  ], detail(files, "line"))}
  ${part("Signing in", [
    "You can sign in with a passkey: a fingerprint, face or PIN. It never leaves your device.",
    "An admin can forbid staying signed in.",
    "Passwords are stored only as a scrambled form that cannot be turned back.",
    "Too many wrong tries are refused for a while.",
    "Dangerous actions can ask you to confirm it is you.",
  ], detail(files, "door"))}
  ${part("What is not covered", [
    "What a job reads is sent to the AI provider, under your company's own account.",
    "We cannot stop a company's own admin from misusing what the company lets them do.",
    "Removing a file puts it in the bin. Everything of a company is erased when its admin asks for it: after fourteen days, by a person, with a written confirmation. Backups made before keep it, locked, for up to a year.",
    "An AI can be wrong. Read an answer before you act on it.",
  ])}<p class="actions"><a class="button" href="/privacy">Privacy (draft)</a><a class="button" href="/contact">Ask us something</a></p>`;

type Group = [id: string, group: string, items: ReadonlyArray<[question: string, answer: string]>];
const QA: readonly Group[] = [
  ["start", "Before you start", [
    ["Is it ready?", `It is new. It works on made-up companies and has had a few test runs with real AI. No company uses it yet; the first will try it with us on low-risk work. ${TRIED}`],
    ["What does it cost?", "Ask us about our monthly fee for each department. Your AI use is separate: your company uses its own AI key and pays the AI provider."],
    ["Can we sign up by ourselves?", "No. We add each company, and its admin adds its people."],
    ["Do you have single sign-on, an outside security test or certificates?", "Not yet. There is no sign-in with your Google or Microsoft accounts, no outside company has tested the product, and we hold no ISO 27001 or SOC 2 certificate."],
  ]],
  ["leaders", "From the person who decides", [
    ["Do our people need to know anything about AI?", "No. They write what they want as they would to a colleague, or press a question that is offered. One person sets up the AI account once, with steps on the page or together with us."],
    ["Will it work for us?", "Open the page of a department you know well. It shows what people ask, one worked example, the files it needs and what it does not do. If your people ask such things every week and the files exist, it can help. What it does also says for whom it does not fit yet."],
    ["Does it work with Tally?", "With what you export from it, as Excel or CSV. It does not connect to Tally by itself, and it writes nothing into it."],
    ["What does it take over?", "Finding, adding up, comparing and writing the first draft. Calls, approvals, payments and judgement stay with your people."],
    ["Who is in charge?", "Your admin. They choose who sees which department, can stop all agents with one button, and say yes before anything is changed in a connected tool."],
    ["How do we know it is worth it?", "From your own counts: what was accepted or marked not right, what your people say it saved, and what each job cost on your key."],
    ["How is it different from automation tools?", "Those follow steps somebody builds first. Here nobody builds steps: you say what you need."],
  ]],
  ["finance", "From finance", [
    ["Are the sums right?", "Figures are added up by code, not by the AI, and a second agent reads the answer. The AI can still misread a file, so check before you act."],
    ["Where did a number come from?", "The answer names the files it used, and a figure that was worked out keeps a record of how."],
    ["Can it move money or change the books?", "No. It has no tool that pays, and it does not write into your accounting system."],
    ["Can we cap what the AI costs?", "There is a monthly limit, which your admin can lower."],
  ]],
  ["hr", "From HR", [
    ["Who can see HR files?", "People you put in HR, and admins. When an admin who is not in HR opens it, that is written down."],
    ["Does it decide about people?", "No. It compares against criteria you write and drafts. A person decides."],
  ]],
  ["using", "Using it", [
    ["What happens when I ask?", "The agent reads the files you may see, fetching fresh numbers first if a tool is connected. Sums are done by our software, and a second agent reads the answer before you do. It arrives in Outcome."],
    ["Which files can it read?", "Excel, CSV, PDF with text, Word and plain text. It cannot read scans or photos."],
    ["Can the answer be wrong?", "Yes. Read it before you act on it, and mark it not right when it is."],
    ["We forgot a password.", "Your company's admin makes a reset link for you."],
  ]],
];
const questions = (_s: FrontSettings, files: boolean): Safe => html`${opening("Common questions.", "If yours is not here, write to us.", html`<nav class="jump" aria-label="Groups of questions">${QA.map(([id, group]) => html`<a href="#${id}">${group}</a>`)}<a href="/starting#it">From IT</a><a href="/what-it-does#tools">Tools</a></nav>`, detail(files, "roofs", "band"))}
  ${QA.map(([id, group, items]) => html`<section class="part" id="${id}"><h2>${group}</h2><div>${items.map(([q, a]) => html`<details><summary>${q}</summary><p>${a}</p></details>`)}</div></section>`)}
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
  { path: "/", title: "AI agents for your departments", description: "An AI assistant for each department of your company. Ask in plain words; it looks in your Excel and Tally lists, finds the answer and writes it up.", body: home },
  { path: "/find-my-money", title: "Find my money", description: "Where a company's money is stuck or lost, what may be the reason and who should act, from lists out of Tally or Excel.", colour: "band-mint", body: findMyMoney },
  { path: "/what-it-does", title: "What it does", description: "The whole product: asking, answers, decisions, files, regular work, tools, and for whom it fits.", colour: "band-blue", body: whatItDoes },
  { path: "/departments", title: "Departments", description: "The thirteen departments and what each one's agent looks after.", colour: "band-peach", body: departmentIndex },
  ...PUBLIC_DEPARTMENTS.map((x): FrontPage => ({ path: x.path, title: `${DEPARTMENTS[x.slug]!.name} department`, description: x.problem, colour: `d-${x.house}`, body: departmentPage(x) })),
  { path: "/starting", title: "Starting", description: "Which departments first, what your people bring, a four-week trial, cost and what IT will ask.", colour: "band-yellow", body: starting },
  { path: "/safety", title: "Safety", description: "How data is protected, and what is not covered.", colour: "band-mint", body: safety },
  { path: "/questions-and-answers", title: "Questions", description: "Questions from the person who decides, from finance, HR, IT and the people using it.", colour: "band-violet", body: questions },
  { path: "/contact", title: "Contact", description: "How to write to us.", colour: "band-coral", body: contact },
  { path: "/privacy", title: "Privacy (draft)", description: "Draft privacy notice.", colour: "band-night", body: privacy },
  { path: "/terms", title: "Terms (draft)", description: "Draft terms.", colour: "band-night", body: terms },
];

const links = (items: ReadonlyArray<[string, string]>, current: string) => items.map(([href, label]) => html`<a href="${href}"${href === current ? html` aria-current="page"` : ""}>${label}</a>`);

/** The top of every public page, and of the pages at the door (sign-in, a private link, asking for access). */
export function pageHead(s: FrontSettings, current: string): Safe {
  const pages = NAV.filter(([path]) => path !== "/login"), rest = NAV.filter(([path]) => path === "/login");
  // on a small screen the two pages sit in a menu, which needs no script
  return html`<header class="head"><a class="brand" href="/">${MARK}<span>${s.name}</span></a><nav aria-label="Main"><span class="wide">${links(pages, current)}</span><details class="menu"><summary>Menu</summary><div>${links(pages, current)}</div></details>${links(rest, current)}${askButton}</nav></header>`;
}
export const pageFoot = (s: FrontSettings, current: string): Safe =>
  html`<footer class="foot"><nav aria-label="More">${links(FOOT, current)}</nav><p>${s.name}. Every name and figure in an example is made up.</p></footer>`;

/**
 * The whole page. Only these may be found by search engines: every other page says noindex. `files` says the
 * site was given the public files (apps/front-files.ts); without them the pages are their words alone.
 */
export function frontDocument(page: FrontPage, s: FrontSettings, files: boolean): string {
  const isHome = page.path === "/";
  const head = !files ? "" : html`<link rel="preload" href="/front/fonts/display-500.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/front/fonts/text-400.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/front/front.css">${isHome ? html`<script src="/front/js/mode.js" data-page="home"></script><script type="module" src="/front/js/main.js"></script>` : ""}`;
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><title>${page.title} · ${s.name}</title><meta name="description" content="${page.description}"><link rel="canonical" href="${page.path}">${head}</head>
<body class="public ${isHome ? "home" : `inner ${page.colour ?? "band-blue"}`}"><a class="skip" href="#main">Skip to the page</a>
${pageHead(s, page.path)}
<main id="main" tabindex="-1">${page.body(s, files)}</main>
${pageFoot(s, page.path)}</body></html>`.value;
}

/**
 * A link in a mail arrives from another site, and then the browser holds back the sign-in
 * cookie (SameSite=Strict). One step from our own page brings it: the address says the step
 * was taken, so there is no second one.
 */
export const hopDocument = (s: FrontSettings): string =>
  html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="0; url=/?hop=1"><title>${s.name}</title><link rel="stylesheet" href="/static/console.css"></head><body><main><p>Opening ${s.name}. <a href="/?hop=1">Continue</a></p></main></body></html>`.value;
