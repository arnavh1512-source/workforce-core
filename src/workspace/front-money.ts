import { html, type Safe } from "../console/html.ts";
import { findMoney } from "../find-money/figures.ts";
import type { Book } from "../find-money/sources.ts";
import { buildTable, rawRows } from "../ingest/any-table.ts";
import { rupees } from "./front-departments.ts";
import { askButton, detail, list, opening } from "./front-parts.ts";
import { DEPARTMENTS } from "./guide-words.ts";

/**
 * "Find my money" on the public site (ADR-0095): what it shows, what to bring and whether it fits.
 * The example is not typed in: the product's own code works it out from the made-up lists below.
 */
const DAY = "2026-12-21";
export const LISTS: ReadonlyArray<[name: string, text: string]> = [
  ["sample-outstanding.csv", "Party's Name,Ref. No.,Pending Amount,Due on\nSample Distributors,S/101,1180000.00 Dr,9-Nov-26\nSample Distributors,S/114,660000.00 Dr,20-Nov-26\nSample Retail,S/120,725000.00 Dr,9-Dec-26\nSample Exports,S/131,410000.00 Dr,15-Jan-27\n"],
  ["sample-complaints.csv", "Date,Customer,Complaint,Status\n2026-11-04,Sample Distributors,40 pieces came damaged,open\n"],
  ["sample-stock.csv", "Item,Qty,Value,Last issued\nOld valve 65 mm,540,783000,2026-03-30\nPump 3 HP,40,556000,2026-12-18\n"],
  ["sample-purchases.csv", "Date,Supplier,Item,Qty,Rate,Amount,Bill No\n2026-10-14,Sample Bearings,Bearing set,225,640,144000,B-118\n2026-10-29,Sample Bearings,Bearing set,225,640,144000,B-118\n2026-11-20,Sample Bearings,Bearing set,100,640,64000,B-131\n"],
];
export const example = () => {
  let id = 0;
  return findMoney(LISTS.map(([name, text], i): Book => ({ ...buildTable(rawRows(name, Buffer.from(text)), (s) => s, () => ++id), id: String(i), name, department: "finance", day: DAY })));
};
const HEAD = { overdue: "Late from customers", idle: "Lying in stock that does not move", paidMore: "Paid too much, or sold too low" } as const;

const sheet = (): Safe => {
  const r = example();
  return html`<figure class="result"><div class="sheet"><p class="from">Find my money, first week. Made-up example, worked out by the product's own code.</p>
    <h3>Where the money is</h3>
    <table><thead><tr><th scope="col">What</th><th scope="col">Amount</th></tr></thead>
      <tbody>${(Object.keys(HEAD) as Array<keyof typeof HEAD>).map((k) => html`<tr><th scope="row">${HEAD[k]}</th><td data-label="Amount">${rupees((r.figures[k] ?? 0) / 100)}</td></tr>`)}</tbody></table>
    <p>Three different things, so they are not added together.</p>
    <h3>What to do about it</h3>
    <table class="told"><thead><tr><th scope="col">Case</th><th scope="col">Amount</th><th scope="col">What the lists say</th><th scope="col">Who</th></tr></thead>
      <tbody>${r.cases.map((c) => html`<tr><th scope="row">${c.title}</th><td data-label="Amount">${rupees(c.amount / 100)}</td><td data-label="What the lists say">${c.reasons[0]?.text ?? c.facts[0]!.text}</td><td data-label="Who">${DEPARTMENTS[c.departments[0]!]!.name}</td></tr>`)}</tbody></table>
    <p class="source">From ${LISTS.map(([n]) => n).join(", ")}</p></div></figure>`;
};

const BRING: ReadonlyArray<[name: string, where: string, shows: string]> = [
  ["Outstanding list", "Tally: Display More Reports, Statements of Accounts, Outstandings, Receivables", "Who is late, by how much and how long."],
  ["Stock list with ages", "Tally: Display More Reports, Statements of Inventory, Ageing Analysis", "What has not moved for more than 180 days."],
  ["Purchase register", "Tally: Display More Reports, Account Books, Purchase Register", "Bills entered twice. With item, quantity and rate also what you now buy dearer."],
  ["Sales register with cost", "Your sales or costing sheet", "What is sold for less than it costs."],
];

export const findMyMoney = (_s: unknown, files: boolean): Safe => html`${opening("Find my money.", "Bring lists you already have. See where your company's money is stuck or lost, in rupees, what may be the reason, and who should act. Then the same page every week.",
    html`<nav class="jump" aria-label="On this page"><a href="#page">The page</a><a href="#bring">What you bring</a><a href="#test">Test it yourself</a><a href="#fit">Does it fit us?</a><a href="#not">What it does not do</a></nav>`, detail(files, "hall", "band"))}
  <section class="part" id="page"><h2>What you see</h2><div>${sheet()}
    <p>A list of who owes you money, you have. What is missing is the reason. Accounts sees that a customer is late; support knows that 40 pieces came damaged. This page puts the two side by side.</p></div></section>
  <section class="part" id="bring"><h2>What you bring</h2><div><p>As Excel or CSV. One list is enough to begin; each shows its own part.</p>
    <ul>${BRING.map(([name, where, shows]) => html`<li><strong>${name}.</strong> ${shows} ${where} (menus differ between versions).</li>`)}</ul>
    <p>If you also have complaints, credit notes or a dispatch log, add them: they often hold the reason.</p></div></section>
  <section class="part" id="week"><h2>Every week</h2>${list([
    "Add the new outstanding and stock lists. The page is ready when your admin opens it.",
    "The first week stays beside this week, so you see whether it is getting better.",
    "Each case gets a person, a day and an outcome: promised, paid, disputed, credit note.",
    "A promise that was not kept comes back to the top as soon as a newer list shows it.",
  ])}</section>
  <section class="part" id="test"><h2>Test it yourself, without us</h2><div><p>Take ten minutes with your own lists before you write to us:</p>
    <ul><li>Your five most overdue customers: does one of them have an open complaint or an order you have not sent?</li>
      <li>Your stock: which three items have not moved since the last festival season, and what are they worth?</li>
      <li>Your purchase register, sorted by bill number: does any supplier's bill stand there twice?</li></ul>
    <p>If you find nothing, you may not need this. If you find something, this page looks at every customer, item and bill, every week.</p></div></section>
  <section class="part" id="fit"><h2>Does it fit us?</h2><div class="two"><div><h3>Yes, if</h3>${list([
      "You make or distribute goods and sell on credit.",
      "Your lists come out of Tally, Excel or other software.",
      "Somebody will open the page each week and make the calls.",
    ])}</div><div><h3>Not yet, if</h3>${list([
      "Nearly all your sales are paid at once.",
      "Your books are on paper.",
      "You want software that calls or writes to your customers by itself.",
      "You want your lists fetched from Tally without anybody exporting them.",
    ])}</div></div></section>
  <section class="part" id="not"><h2>What it does not do</h2>${list([
    "It sends nothing and calls nobody. Your people do.",
    "It does not check your GST credit against the portal.",
    "It does not know why a customer is late. It shows what your lists say, and you ask.",
    "It does not tell you what you saved. It shows what left the list, and your people say why.",
    "It has been tried with made-up lists only. The first companies will try it with us.",
  ])}</section>
  <section class="part" id="ai"><h2>Does it use AI?</h2><p>Not for this page. The figures are worked out by ordinary code, the same way every time, so it costs you nothing in AI use. The department agents are there when you want to ask further.</p></section>
  <p class="actions">${askButton}<a class="button" href="/starting">How a company starts</a></p>`;
