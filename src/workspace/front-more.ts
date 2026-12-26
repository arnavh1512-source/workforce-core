/**
 * What a reader who decides needs behind the film (ADR-0089): what the product does, each department, and how a
 * company starts. Only what the code does; docs/adr says how each thing is built and what was never tried.
 */
import { html, Safe } from "../console/html.ts";
import { TOOLS } from "../connectors/index.ts";
import { PUBLIC_DEPARTMENTS, rupees, worked, type Department } from "./front-departments.ts";
import { askButton, detail, list, opening } from "./front-parts.ts";
import { DEPARTMENTS } from "./guide-words.ts";

const names = (slug: string) => DEPARTMENTS[slug]!.name;
/** Said once on each page where somebody decides. */
export const TRIED = "Real AI has been tried in a few test runs only, and the connected tools have never been tried with a real account.";

// ---- what it does ------------------------------------------------------------
const PARTS: ReadonlyArray<[id: string, name: string]> = [
  ["ask", "Ask"], ["answer", "The answer"], ["decide", "Accept or not"], ["further", "Ask further"], ["ambrose", "Ambrose"], ["goals", "Goals"],
  ["files", "Files between departments"], ["regular", "Regular and repeated work"], ["teach", "Your way of working"], ["tools", "Connected tools"],
  ["town", "The town and the simple page"], ["instead", "Against what you do today"], ["fit", "For whom, and for whom not"],
];
const block = (id: string, title: string, body: Safe) => html`<section class="topic" id="${id}" aria-labelledby="t-${id}"><h2 id="t-${id}">${title}</h2>${body}</section>`;

/** A finished answer as the product lays it out, with made-up figures. Nothing in it can be pressed. */
const resultExample = html`<figure class="result">
  <div class="sheet">
    <p class="from">Invoices, in Outcome. Made-up example.</p>
    <h3>Call Sample Distributors first.</h3>
    <p class="asked">Asked: Which receivables are overdue, and from whom?</p>
    <p>${rupees(38_25_000)} is overdue from three customers. Sample Distributors owes the most, and for the longest.</p>
    <table><thead><tr><th scope="col">Customer</th><th scope="col">Days late</th><th scope="col">Overdue</th><th scope="col">From</th></tr></thead>
      <tbody><tr><th scope="row">Sample Distributors</th><td data-label="Days late">42</td><td data-label="Overdue">${rupees(18_40_000)}</td><td data-label="From">sample-receivables.xlsx</td></tr>
        <tr><th scope="row">Sample Retail</th><td data-label="Days late">12</td><td data-label="Overdue">${rupees(7_25_000)}</td><td data-label="From">sample-receivables.xlsx</td></tr>
        <tr><th scope="row">Sample Exports</th><td data-label="Days late">27</td><td data-label="Overdue">${rupees(12_60_000)}</td><td data-label="From">sample-bank-statement.csv</td></tr></tbody>
      <tfoot><tr><th scope="row">Total</th><td></td><td data-label="Overdue">${rupees(38_25_000)}</td><td data-label="How">Added up by code</td></tr></tfoot></table>
    <p class="next"><strong>Next step.</strong> Call Sample Distributors today and ask for a date in writing.</p>
    <p class="choices" aria-hidden="true"><span>Accept</span><span>Change it</span><span>Not right</span></p>
  </div>
  <figcaption>The shape of a result: what was asked, the answer, its figures with where each came from, a next step and your decision.</figcaption></figure>`;

const COMPARE: ReadonlyArray<[today: string, then: string, here: string]> = [
  ["Asking a colleague, who opens Excel", "The answer waits until that person is free, and lives in their head and their sheet.", "You ask when you need it. The agent reads the files that were added and names the file behind each figure. Somebody still has to add those files."],
  ["A general chat assistant", "It answers from what you give it. Check the arithmetic yourself.", "Files stay with their department, only its people and admins reach them, sums are worked out by code, and a second agent reads the answer first."],
  ["Step-by-step automation tools", "Somebody builds each flow before it can run, and changes it when the work changes.", "Nobody builds steps. You say what you want; repeated work can be taken over after you press once."],
  ["Hiring one more person", "A person brings judgement, relationships and can act: phone, negotiate, sign.", "The agents read and prepare. They do not send, pay or decide, so a person is still needed for those."],
];

export const whatItDoes = (_s: unknown, files: boolean): Safe => html`${opening("What Workforce does.", "An AI agent for each department of your company. This page is the whole product, part by part.", html`<p class="actions">${askButton}<a class="button" href="/starting">How a company starts</a></p>`, detail(files, "line", "band"))}
  <div class="long"><nav class="toc" aria-label="Parts of this page"><ul>${PARTS.map(([id, name]) => html`<li><a href="#${id}">${name}</a></li>`)}</ul></nav><div>
  ${block("ask", "You ask in your own words.", html`<p>Type what you want as you would say it to a colleague. Each department has an agent that knows its role and reads that department's files: Excel, CSV, PDF with text, Word and plain text. It cannot read scans or photos.</p>
    <p>There is no form to fill and nothing to build first. The agents wait for you: nothing runs until somebody asks, or an admin sets regular work.</p>`)}
  ${block("answer", "What comes back.", html`<p>A finished piece of work arrives in a place called Outcome. Sums are worked out by code. A second agent reads the draft before you see it. A check can miss things, so read it too.</p>${resultExample}`)}
  ${block("decide", "Accept it, change it, or say it is not right.", html`<p>Accept keeps it as it is. Change it keeps your version beside the original. Not right asks you why. The latest decision can be undone, and nothing is sent to anyone.</p>
    <p>Take it with you as Word, as PDF (Western letters only), as Excel where there is a list, or as text to copy. You can save it to the department's files or send it to another department.</p>`)}
  ${block("further", "Ask further.", html`<p>Under every answer: "why?", "show me the list", "write that message". The agent goes back to the files with your question and the answer it is about. It looks one answer back, not at the whole conversation.</p>`)}
  ${block("ambrose", "Ambrose looks at the whole company.", html`<p>Only admins have him, because only they may read every file. Ask him what spans departments, such as what needs attention this week. His answers are for admins.</p>
    <p>An admin can switch on a regular report: every day, week or month, on the whole company, in words the admin can change.</p>`)}
  ${block("goals", "One goal, split into tasks.", html`<p>An admin writes a goal. An agent proposes a task for the departments that matter, at most thirteen. The admin changes the proposal and presses "Give out the work", and nothing starts before that.</p>
    <p>One page shows each task as waiting, working, ready, done or stuck. Each department works from its own files; the agents do not hand work to each other.</p>`)}
  ${block("files", "Files are sorted, found and passed on.", html`<p>Drop a file and the File Sorter suggests which department it belongs to; where it is unsure, it asks.</p>
    <p>Someone who needs another department's file can ask for it, without seeing into that department. A person there says yes or no. Finance, HR, Legal and Invoices files never go without that yes.</p>
    <p>A change to a file can be undone, and a removed file waits in a bin.</p>`)}
  ${block("regular", "Regular work, and work you keep repeating.", html`<p>An admin can set work for a department every day, week or month, such as a sales report on Monday.</p>
    <p>The product also notices when one person asks for the same work again and again. That noticing is done by ordinary code, not by AI. The department's agent brings a plan on a card. If the plan says it can take the work over, one press does it: from then on it is regular work in your name, with your rights.</p>
    <p>It waits for a newer file before doing it again, is told to say first what changed, and gives the work back after two "not right" in a row or three answers nobody opened. Each run uses your company's AI key. You can stop it.</p>`)}
  ${block("teach", "Teach it how your company works.", html`<p>Each department can have one note called "How we do it". An admin writes it, or has it drafted from the department's files, and nothing is used until the admin presses "Use this".</p>
    <p>When an agent asks something back and you answer, that answer is kept for the department, so it need not ask again. Admins can change or delete all of it.</p>`)}
  ${block("tools", "Tools you can connect.", html`<p>Optional: without them the agents work from the files you add. An admin connects a tool with the company's own key. What is read becomes files of that department. Where a change is possible, it happens only after an admin says yes to that change, and it can be undone.</p>
    <dl class="tools">${TOOLS.map((t) => html`<div><dt>${t.name}</dt><dd>${t.gives} <span>${t.homes === "any" ? "Any department with files" : t.homes.map(names).join(", ")}. ${t.actions?.length ? "Reads, and can change some things after an admin's yes." : "Only reads."}</span></dd></div>`)}</dl>`)}
  ${block("town", "A town, or a simple page.", html`${files ? html`<img class="picture" src="/front/img/departments.webp" width="1200" height="900" loading="lazy" decoding="async" alt="The town, each department's house in its own colour.">` : ""}
    <p>After signing in you arrive at your desk, a simple page: one box to ask in, and what waits for you. One press away is your company's town: a house for each department, showing only real activity. It only reads; every action is an ordinary page.</p>
    <p>The simple page does everything the town shows. Whoever likes the town better can start there. It is a website: there is nothing to install.</p>`)}
  ${block("instead", "Against what you do today.", html`<div class="compare">${COMPARE.map(([today, then, here]) => html`<div><h3>${today}</h3><p>${then}</p><p class="here"><strong>With Workforce.</strong> ${here}</p></div>`)}</div>`)}
  ${block("fit", "For whom it fits, and for whom not.", html`<div class="two"><div><h3>It fits</h3>${list([
      "An established company whose answers sit in exports and documents.",
      "A head of department who wants them sooner and will check them.",
      "A company ready to use its own AI key and account.",
      "A start with one or two departments, measured before more.",
    ])}</div><div><h3>It does not fit yet</h3>${list([
      "You need sign-in with your Google or Microsoft accounts, an outside security test or a certificate today.",
      "You want software that sends, pays or decides on its own.",
      "Your records are mostly scans and photos.",
      "Nobody has time to read an answer before acting on it.",
    ])}</div></div>`)}
  </div></div>
  <p class="actions">${askButton}<a class="button" href="/departments">See each department</a></p>`;

// ---- departments ---------------------------------------------------------------
export const departmentIndex = (_s: unknown, files: boolean): Safe => html`${opening("Thirteen departments.", "Each has its own agent, its own files and its own people. Start with one or two.", "", detail(files, "roofs", "band"))}
  <ul class="index">${PUBLIC_DEPARTMENTS.map((x) => html`<li class="d-${x.house}"><a href="${x.path}"><h2>${names(x.slug)}</h2><p>${DEPARTMENTS[x.slug]!.does}</p></a></li>`)}</ul>
  <p class="actions">${askButton}<a class="button" href="/starting">Which one to start with</a></p>`;

export const departmentPage = (x: Department) => (_s: unknown, files: boolean): Safe => {
  const e = worked(x.example), name = names(x.slug);
  const cell = (n: number, column: number) => (e.money.includes(column) ? rupees(n) : n.toLocaleString("en-IN"));
  return html`<div class="department d-${x.house}">
  <div class="panel"><div class="opening"><h1>${name}</h1><div class="under"><p class="lead">${x.problem}</p></div></div>${files ? html`<img class="band house" src="/front/img/h-${x.house}.webp" width="1200" height="675" decoding="async" alt="">` : ""}</div>
  <section class="part"><h2>What people ask it</h2><ul class="asks-list">${x.asks.map((q) => html`<li>${q}</li>`)}</ul></section>
  <section class="part"><h2>One worked example</h2><div>
    <figure class="result"><div class="sheet"><p class="from">${name}, in Outcome. Made-up example.</p>
      <h3>${x.example.asked}</h3><p class="answered">${e.answer}</p>
      <table><thead><tr>${e.columns.map((c) => html`<th scope="col">${c}</th>`)}</tr></thead>
        <tbody>${e.rows.map(([label, ...n]) => html`<tr><th scope="row">${label}</th>${n.map((v, i) => html`<td data-label="${e.columns[i + 1]!}">${cell(v, i)}</td>`)}</tr>`)}</tbody>
        ${e.total.length ? html`<tfoot><tr><th scope="row">Total</th>${e.columns.slice(1).map((column, i) => html`<td data-label="${column}">${e.total.includes(i) ? cell(e.sum(i), i) : ""}</td>`)}</tr></tfoot>` : ""}</table>
      <p class="source">From ${x.example.files.join(" and ")}</p></div></figure></div></section>
  <section class="part"><h2>Files it needs</h2>${list(x.files)}</section>
  <section class="part"><h2>What it does not do</h2>${list(x.not)}</section>
  <section class="part"><h2>Who should have access</h2><p>${x.access}</p></section>
  <nav class="others" aria-label="Other departments"><ul>${PUBLIC_DEPARTMENTS.map((o) => html`<li><a href="${o.path}"${o.slug === x.slug ? html` aria-current="page"` : ""}>${names(o.slug)}</a></li>`)}</ul></nav>
  <p class="actions">${askButton}<a class="button" href="/starting">How a company starts</a></p></div>`;
};

// ---- starting ------------------------------------------------------------------
const WEEKS: ReadonlyArray<[week: string, title: string, items: readonly string[]]> = [
  ["Week one", "Files and first questions", ["The admin adds the AI key and the department's files.", "Each person does the practice task, which needs no AI.", "The head asks three questions whose answers are already known, and compares."]],
  ["Week two", "Real questions", ["People ask what they would have asked a colleague.", "Wrong answers are marked \"Not right\", with the reason.", "The admin writes \"How we do it\" for the ways of counting that matter."]],
  ["Week three", "Regular work", ["One report that someone assembles by hand is set as regular work.", "An admin switches on Ambrose's weekly report, if wanted."]],
  ["Week four", "Deciding", ["The head and the admin read the counts together.", "You add a department, keep going with these, or stop."]],
];
const IT: ReadonlyArray<[question: string, answer: string]> = [
  ["What has to be installed?", "Nothing. It is a website. Where it is hosted is agreed before any real file is added."],
  ["How do people sign in?", "With a passkey (fingerprint, face or PIN) or a password, and backup codes. An admin can require passkeys and can forbid staying signed in. There is no single sign-on."],
  ["How is our data kept apart?", "Each company has its own encryption key for its files, and its own AI key and account with the provider. Another company's things answer \"not found\"."],
  ["What leaves our company?", "What a job reads is sent to the AI provider under your own account. Phone, card, account and ID numbers in the usual written forms are hidden first."],
  ["What can an agent do on its own?", "Read and prepare. It has no tool that sends or pays, and one button stops all agents at once."],
  ["What has not been done?", "No outside security test, no ISO 27001 or SOC 2 certificate, no protection of our own against a flood of traffic."],
];

export const starting = (_s: unknown, files: boolean): Safe => html`${opening("Starting.", "From the first talk to daily use, in about four weeks of trial.", html`<p class="tried">${TRIED}</p>`, detail(files, "door", "band"))}
  <section class="part"><h2>Which departments first</h2><div>
    <p>One or two. Choose where the files are already exported every month, the questions come back every week, and the head of the department wants to try.</p>
    <p>Invoices or Finance suit many companies, because a figure can be checked against the ledger the same day. Sales suits one where dealer or customer exports are good.</p>
    <p><a href="/departments">Read each department</a></p></div></section>
  <section class="part"><h2>What the head of the department brings</h2>${list([
    "Three to five files of the kind listed on the department's page.",
    "Questions they already ask every month.",
    "How they count the numbers that are argued about.",
    "Time to read the first answers closely.",
  ])}</section>
  <section class="part"><h2>What your admin does</h2>${list([
    "Opens the private link we send, which works once and runs out after 7 days, sets a password and can add a passkey.",
    "Adds your company's AI key. Your AI provider bills you, not us.",
    "Adds the files (20 MB each at most), or connects a tool.",
    "Invites people and chooses which departments each one sees.",
  ])}</section>
  <section class="part"><h2>A four-week trial</h2><div class="weeks"><p>This is how we suggest doing it, not a rule of the product.</p>${WEEKS.map(([week, title, items]) => html`<div><h3>${week}: ${title}</h3>${list(items)}</div>`)}</div></section>
  <section class="part"><h2>How to judge it</h2><div>
    <p>By counts the product already shows. Every result carries your decision: accepted, changed or not right. "What it was worth" adds up only what your own people said an answer saved. "AI money" shows what each job cost on your key.</p>
    <p>We do not estimate your savings, and there is no number from another company to show you yet.</p></div></section>
  <section class="part"><h2>What it costs</h2><div>
    <p>Two things. Our monthly fee for each department you use: ask us. And your AI use, which your company pays to its AI provider directly.</p></div></section>
  <section class="part" id="it"><h2>What your IT will ask</h2><dl class="answers">${IT.map(([q, a]) => html`<div><dt>${q}</dt><dd>${a}</dd></div>`)}</dl></section>
  <section class="part"><h2>Stopping, and your data</h2><div>
    <p>An admin's stop button halts every agent at once. Results can be taken out as Word, PDF or Excel, and files can be downloaded one by one.</p>
    <p>If you stop, your admin downloads everything in one file: your files as you added them, the answers as Word files, and lists that Excel opens. Then you ask for it to be erased. Fourteen days later a person erases it and sends you a written confirmation. Backups made before keep it, locked, for up to a year.</p></div></section>
  <p class="actions">${askButton}<a class="button" href="/questions-and-answers">Common questions</a></p>`;
