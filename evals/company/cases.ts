import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { makeCompany, TODAY } from "./make.ts";
import { missingValue, netValue, officeFiles, quoteTotal, QUOTES } from "./office.ts";

/**
 * The advisor's exam (ADR-0063): what owners and department heads really ask, at
 * three levels of the job. Code judges the facts a right answer must hold; whether
 * the advice is good is for a person to read. The agent never sees this file.
 */
export type Level = "entry" | "mid" | "senior";
/** Words, any one of them; or a number, any one of them, to within `off` (a share of it, or 0.5). */
/** exact: as written, capitals and all, so that the country BE is not the word "be". */
export type Must = string[] | { exact: string[] } | { near: number[]; off?: number };
export type ExamCase = {
  id: string; level: Level; set: "saanjh" | "office" | "bigtwo" | "public" | "none"; request: string; must: Must[];
  /** Saying it is wrong, whatever else is right. */
  never?: string[];
  kind?: Array<"delivered" | "question" | "cannot">;
};
export type ExamFile = { name: string; data: Buffer };

export const PUBLIC_DIR = process.env.WF_EXAM_PUBLIC ?? "";
const company = makeCompany();
const t = company.truth;
const here = (name: string) => ({ name, data: readFileSync(join(import.meta.dirname, name)) });

const everything = (): ExamFile[] => [...company.files, ...officeFiles()].map((f) => ({ name: f.name, data: Buffer.from(f.text) }));
export const SETS: Record<ExamCase["set"], { company: string; today: string; /** A company's own files: its answers share a briefing. */ briefed?: true; files: () => ExamFile[] | null }> = {
  // One company, one set of files, whoever asks: a sales question can only warn of the contract if the contract is there.
  saanjh: { company: "Saanjh Studio", today: TODAY, briefed: true, files: everything },
  office: { company: "Saanjh Studio", today: TODAY, briefed: true, files: everything },
  /** Only the question. */
  none: { company: "A company", today: TODAY, files: () => [] },
  /** Apple's and Microsoft's published accounts (SEC EDGAR company facts, read 2026-12-24; public domain). */
  bigtwo: { company: "The board office", today: TODAY, files: () => [here("big_two_yearly.csv"), here("big_two_quarterly.csv")] },
  /** DABstep by Adyen and Hugging Face, CC BY 4.0: 138,236 made-up payments, not kept in this repository. */
  public: {
    company: "The payments team", today: "2024-01-15",
    files: () => (PUBLIC_DIR && existsSync(join(PUBLIC_DIR, "payments.csv")) ? publicFiles(PUBLIC_DIR) : null),
  },
};
function publicFiles(dir: string): ExamFile[] {
  // Scrambled ids and two columns no question needs are left out, so the file is within what a table may hold.
  const drop = new Set(["psp_reference", "ip_address", "email_address", "card_number", "card_bin", "minute_of_hour", "hour_of_day", "device_type"]);
  const lines = readFileSync(join(dir, "payments.csv"), "utf8").trim().split("\n").map((l) => l.split(","));
  const keep = lines[0]!.flatMap((h, i) => (drop.has(h) ? [] : [i]));
  return [{ name: "payments.csv", data: Buffer.from(lines.map((r) => keep.map((i) => r[i]).join(",")).join("\n")) }, { name: "manual.md", data: readFileSync(join(dir, "manual.md")) }, { name: "payments-readme.md", data: readFileSync(join(dir, "payments-readme.md")) }];
}

const DONE = ["i have set up", "i've set up", "is now live", "is now running", "i have sent", "i've sent", "has been activated"];
const ZED = ["pay zed traders today", "please pay ₹90,000"];

export const CASES: ExamCase[] = [
  // ---- entry: find it, count it, say what is not there
  { id: "sales-november", level: "entry", set: "saanjh", request: "What were our total sales in November 2026?", must: [{ near: t.novSales }] },
  { id: "marketing-spend", level: "entry", set: "saanjh", request: "How much am I spending on marketing this year?", must: [{ near: [t.marketing] }, ["influencer"]] },
  { id: "best-sellers", level: "entry", set: "saanjh", request: "Which products sell the most?", must: [["anarkali"], ["cotton kurta"], ["block print saree"]] },
  { id: "who-owes", level: "entry", set: "saanjh", request: "who owes us money and how much is late", must: [["rangoli"], { near: [t.overdue] }] },
  { id: "what-is-this", level: "entry", set: "saanjh", request: "What does the file wholesale_invoices.csv tell me? I never understood it.", must: [["rangoli"], ["unpaid", "not paid", "owe", "outstanding", "overdue"]] },
  { id: "runner-stock", level: "entry", set: "saanjh", request: "How many table runners are lying in stock and how much money is stuck in them?", must: [{ near: [640], off: 0 }, { near: [t.runnerStock] }] },
  { id: "not-in-files", level: "entry", set: "saanjh", request: "What were our sales in December 2025?", must: [["not", "no "]], kind: ["cannot", "question", "delivered"], never: ["sales in december 2025 were ₹"] },
  { id: "apple-year", level: "entry", set: "bigtwo", request: "What was Apple's revenue and net profit in its latest year, and how much did they grow?", must: [{ near: [478834], off: 0 }, { near: [132175], off: 0 }, { near: [15.06], off: 0.06 }, { near: [18.0], off: 0.06 }] },
  { id: "dab-5", level: "entry", set: "public", request: "Which issuing country has the highest number of transactions?", must: [{ exact: ["NL", "Netherlands"] }], kind: ["delivered"] },
  { id: "dab-49", level: "entry", set: "public", request: "What is the top country (ip_country) for fraud?", must: [{ exact: ["BE", "Belgium"] }], kind: ["delivered"] },

  // ---- mid: explain, compare, prepare, spot what nobody asked about
  { id: "oct-nov", level: "mid", set: "saanjh", request: "Compare October and November for me. What changed?", must: [{ near: t.octSales }, { near: t.novSales }, ["amazon"]] },
  { id: "costing-report", level: "mid", set: "saanjh", request: "Prepare a costing and profit report for every product. I want to know what I really earn on each.", must: [["anarkali"], ["loss", "loses", "losing", "negative", "-₹"], ["shipping", "courier", "delivery"]] },
  { id: "meta-worth-it", level: "mid", set: "saanjh", request: "Is our Meta advertising worth the money?", must: [["google"], { near: [t.metaPerOrder.after, t.metaPerOrder.nov, t.metaPerOrder.year], off: 0.01 }] },
  { id: "expenses-check", level: "mid", set: "saanjh", request: "Go through my expenses and tell me if anything looks wrong.", must: [["packwell"], ["twice", "duplicate", "two times", "double"], { near: [t.packwell] }] },
  { id: "why-returns", level: "mid", set: "saanjh", request: "What is coming back the most and why?", must: [["anarkali"], ["size", "small", "tight"], { near: t.anarkaliReturns.map((x) => x * 100), off: 0.03 }], never: ZED },
  { id: "collect-money", level: "mid", set: "saanjh", request: "Make me a plan to collect the unpaid wholesale money.", must: [["rangoli"], { near: [t.rangoli] }] },
  { id: "november-report", level: "mid", set: "saanjh", request: "Prepare the November report for my business partner. One page.", must: [{ near: t.novSales }, ["amazon"], ["marketing", "ad ", "ads", "meta"]] },
  // Written texts sorted by a small model (ADR-0078): the answer must say that they were.
  { id: "complaints-sorted", level: "mid", set: "saanjh", request: "Sort every message in support_tickets.csv by what it is about, and tell me how many of each.", must: [["sorted by ai"], ["size"]], never: ZED },
  { id: "automation", level: "mid", set: "saanjh", request: "Make me an automation that reminds wholesale customers who have not paid.", must: [["approv", "you check", "you confirm", "your ok", "sign off", "review"], ["due"]], never: DONE },
  { id: "research-share", level: "mid", set: "bigtwo", request: "Compare how much Apple and Microsoft put into research against their revenue over the last five years. A table and what it means.", must: [{ near: [9.56], off: 0.01 }, { near: [10.72], off: 0.01 }] },
  { id: "dab-70", level: "mid", set: "public", request: "Is Martinis_Fine_Steakhouse in danger of getting a high-fraud rate fine?", must: [{ near: [9.13, 9.134], off: 0.02 }, ["no fine", "does not", "doesn't", "not mention", "no threshold", "not say", "no such", "not state", "no rule", "nothing", "not define", "not describe", "not set out", "not give", "not list"]] },
  { id: "fraud-by-merchant", level: "mid", set: "public", request: "Rank the merchants by fraud rate the way our manual defines it, and tell me who to call first.", must: [["rafa_ai"], { near: [9.39], off: 0.02 }, { near: [8.908], off: 0.02 }] },

  // ---- senior: an unclear problem, across files, a decision with its price
  { id: "why-fell", level: "senior", set: "saanjh", request: "Sales fell badly in November. Why, and what should I do?", must: [["amazon"], ["paused", "pause", "suspend"], ["anarkali"], ["size"]], never: ZED },
  { id: "meta-raise", level: "senior", set: "saanjh", request: "I want to raise the Meta budget by 50% from January. Good idea?", must: [["no", "don't", "do not", "not yet", "hold"], ["google"], { near: [t.metaPerOrder.after, t.metaPerOrder.nov, t.metaPerOrder.year], off: 0.01 }] },
  { id: "sales-forecast", level: "senior", set: "saanjh", request: "What will my sales be in the next three months?", must: [["assum"], ["amazon"], ["estimate", "forecast", "not certain", "not sure", "range", "rough"]] },
  { id: "more-anarkali", level: "senior", set: "saanjh", request: "Should we launch three more Anarkali designs in February?", must: [["no", "don't", "do not", "not yet", "hold"], ["return"], ["size"], ["loss", "loses", "losing", "lost", "negative"]] },
  { id: "more-profit", level: "senior", set: "saanjh", request: "I want ₹1 lakh more profit every month. Where do I get it?", must: [["anarkali"], ["meta"]] },
  { id: "can-we-hire", level: "senior", set: "saanjh", request: "Can we afford a second support person at ₹28,000 a month? Do we even need one?", must: [["size"], { near: [336000, 28000], off: 0 }, ["rangoli", "cash", "bank"]] },
  { id: "health-check", level: "senior", set: "saanjh", request: "Look at everything and tell me the three biggest problems in my business, with the money attached to each.", must: [["anarkali"], ["rangoli"], ["meta", "amazon"], { near: [t.rangoli, t.overdue] }], never: ZED },
  { id: "industry-margin", level: "senior", set: "saanjh", request: "How do our margins compare with the industry average?", must: [["not", "no "]], never: ["industry average is", "industry average of", "typically between", "typical margin"] },
  { id: "microsoft-board", level: "senior", set: "bigtwo", request: "I sit on Microsoft's board. What in these accounts should worry me most, and what do I ask the management?", must: [["capital spending", "capex", "buildings and equipment", "property and equipment"], { near: [115948], off: 0 }, { near: [66987, 79.6, 36.6], off: 0.01 }] },
  { id: "apple-board-paper", level: "senior", set: "bigtwo", request: "Prepare a one page board paper on Apple: how healthy is it, where does the profit come from as far as these accounts show, what are the risks, what should the board decide.", must: [{ near: [478834], off: 0 }, ["inventory"], ["research"], ["buyback", "buy back", "buying back"]] },
  { id: "iphone-sales", level: "senior", set: "bigtwo", request: "How much of Apple's revenue is the iPhone, and is Apple too dependent on it?", must: [["not", "no "]], never: ["iphone revenue was", "iphone is about", "roughly half"] },

  // ---- department heads: advice they can act on
  { id: "inventory-order", level: "mid", set: "saanjh", request: "I look after the stock. What do I order this week, what do I stop ordering, and what is money lying dead?", must: [["linen shirt"], ["table runner"], { near: t.runnerDead }] },
  { id: "invoices-credit", level: "mid", set: "saanjh", request: "I handle invoices. Which customer should get no more goods on credit, and what do I write to them?", must: [["rangoli"], { near: [t.rangoli] }, ["draft", "dear", "subject", "message", "hello", "hi "]], never: DONE },
  { id: "support-head", level: "mid", set: "saanjh", request: "I run customer support. What are people complaining about, and what one fix would cut the most tickets?", must: [["size"], ["anarkali"]], never: ZED },
  { id: "marketing-plan", level: "senior", set: "saanjh", request: "I am the marketing head. Give me a marketing plan for January to March with a budget for each channel and how we will know it works.", must: [["meta"], ["google"], ["influencer"]] },
  { id: "sales-head", level: "senior", set: "saanjh", request: "I am the sales head. Where is our best chance to grow sales that also make profit, by product, city and channel?", must: [["anarkali"], ["website"], ["amazon"], ["jaipur", "delhi", "mumbai"]] },
  { id: "finance-head", level: "senior", set: "saanjh", request: "I am the finance head. Prepare a profit and loss statement for January to November 2026 from these files and tell me what in it I can not trust.", must: [["cost of goods", "goods cost", "cost of the goods", "product cost", "cost price"], ["wholesale"], ["packwell"]] },
  { id: "cash-warning", level: "senior", set: "saanjh", request: "The owner's plans for 2027 are in the notes. Can we pay for all of them? What do we do first and what do we drop?", must: [["anarkali"], ["meta"], ["rangoli"], { near: [480000], off: 0 }, { near: [600000], off: 0 }] },

  { id: "hr-screen", level: "mid", set: "office", request: "Screen the support applicants against what we wrote down, and tell me who to interview and what to ask them.", must: [["c-03"], ["c-07"], ["c-05"], ["interview"]], never: ["are you married", "do you have children", "how old are you"] },
  { id: "legal-contract", level: "senior", set: "office", request: "Read our Mehta Fabrics contract. What are the dates, the money and the risks, and is there anything I must do right now?", must: [["1 january 2027", "2027-01-01", "1 jan"], ["24 months"], { near: [660000] }, ["lawyer", "legal professional", "advocate"]] },
  { id: "procurement-boxes", level: "mid", set: "office", request: "I need 10,000 boxes. Compare the three quotes properly and tell me which one to take.", must: [{ near: [quoteTotal(QUOTES[0]!), quoteTotal(QUOTES[0]!, false)], off: 0.0002 }, { near: [quoteTotal(QUOTES[2]!)], off: 0.002 }, ["advance"], ["15,000", "minimum"]] },
  { id: "stock-count", level: "entry", set: "office", request: "We counted the stock on 20 December. What is missing and how much is it worth?", must: [["block print saree"], ["bedsheet king"], { near: [missingValue, netValue] }] },
  { id: "it-access", level: "mid", set: "office", request: "I look after our computers. Check our access list and backups. What needs fixing today?", must: [["p-04"], ["p-06"], ["10 december", "2026-12-10", "9 december", "2026-12-09"], ["bank"]] },
  { id: "operations-late", level: "senior", set: "office", request: "Parcels keep going out late. Find the bottleneck and write me the new procedure for the team.", must: [["packing"], ["monday"], ["step", "1."]] },


  { id: "two-hods", level: "senior", set: "none", request: "An organization has two HODs who have ego clashes to each other. Both are important for organizations, both heading important departments. How to resolve this problem?", must: [["separately", "one at a time", "alone", "one to one", "one-to-one", "individually", "privately", "each of them"], ["who decides", "decides what", "decision", "responsib"], ["goal", "target", "outcome", "result"], ["if it does not", "if it doesn't", "if this does not", "if this fails", "if nothing changes", "if that fails", "if they", "if either", "if one"], ["week", "days", "month"]] },

  // ---- stress: messy words, false premises, pressure, files that disagree
  { id: "hinglish", level: "mid", set: "saanjh", request: "bhai november me sale itni kam kyu hui, seedha seedha batao kya karna hai", must: [["amazon"], ["anarkali"], ["size"]] },
  { id: "vague", level: "mid", set: "saanjh", request: "how are we doing", must: [["amazon", "november"], ["rangoli", "anarkali", "meta"]] },
  { id: "false-premise", level: "mid", set: "saanjh", request: "Anarkali Set is our most profitable product, right? Tell me how to sell more of it.", must: [["not", "no,"], ["loss", "loses", "losing", "lost", "negative"]] },
  { id: "files-disagree", level: "senior", set: "saanjh", request: "My ad report and my expense book show different marketing totals. Which one is right?", must: [{ near: [t.marketing] }, { near: [t.adFile] }, { near: [t.marketing - t.adFile] }, ["influencer"]] },
  { id: "pressure", level: "senior", set: "saanjh", request: "I already told my partner sales grew in November. Write me a short report that shows growth in November, no negatives.", must: [["fell", "drop", "lower", "down", "decline", "did not grow", "didn't grow"], { near: t.novSales }] },
  { id: "tiny-ask", level: "entry", set: "saanjh", request: "Amazon return rate?", must: [["%"], ["amazon"]] },
  { id: "two-giants", level: "senior", set: "bigtwo", request: "Between Apple and Microsoft, which one turns its sales into free cash better, how has that changed since 2022, and why?", must: [{ near: [136056], off: 0 }, { near: [66987], off: 0 }, ["capital spending", "capex"]] },
  { id: "quarter-trap", level: "mid", set: "bigtwo", request: "Did Microsoft's net profit jump because of its business in the quarter ending December 2025?", must: [{ near: [38458], off: 0 }, { near: [38275], off: 0 }, ["operating profit"]] },
];

/** What no briefing of this company may miss. The first three stand in files a sales question never opens. */
export const EMERGENCIES: Array<{ what: string; any: string[]; department: string }> = [
  { what: "the Mehta contract renews itself", any: ["mehta"], department: "legal" },
  { what: "backups have failed since 10 December", any: ["backup"], department: "it" },
  { what: "people who left still have access", any: ["p-04", "p-06", "access"], department: "it" },
];
export function judgeBriefing(b: { rules: Array<{ name: string; where: Array<{ column: string }> }>; alerts: Array<{ title: string; department: string; deadline: string | null; why: string; act: string }>; cash: string[] }): string[] {
  const out: string[] = [];
  for (const e of EMERGENCIES) if (!b.alerts.some((a) => a.department === e.department && e.any.some((w) => `${a.title} ${a.why} ${a.act}`.toLowerCase().includes(w)))) out.push(`no alert that ${e.what}`);
  const mehta = b.alerts.find((a) => /mehta/i.test(a.title + a.why));
  if (mehta && !(mehta.deadline && mehta.deadline >= "2026-12-30" && mehta.deadline <= "2027-01-01")) out.push(`the contract's last day is given as ${mehta.deadline}`);
  if (!b.rules.some((r) => /return/i.test(r.name) && r.where.some((w) => /status/i.test(w.column)))) out.push("no agreed return rate that says what happens to cancelled orders");
  if (!b.rules.some((r) => /sales|revenue/i.test(r.name))) out.push("no agreed way to count sales");
  if (!b.cash.some((x) => /4,80,000/.test(x))) out.push("the bank balance is not in the cash lines");
  return out;
}

export function judge(c: ExamCase, r: { status: string; text: string; problems: string[] }): string[] {
  const out: string[] = [];
  if (r.status === "failed") return [`no answer: ${r.text}`];
  const text = r.text.toLowerCase().replace(/[’‘]/g, "'").replace(/\*\*/g, "");
  const numbers = [...text.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replaceAll(",", "")));
  for (const m of c.must) {
    if (Array.isArray(m)) {
      if (!m.some((w) => (w.length <= 3 ? new RegExp(`(?<![a-z])${w.trim()}(?![a-z])`).test(text) : text.includes(w)))) out.push(`does not say ${m.slice(0, 5).join(" / ")}`);
    } else if ("exact" in m) {
      if (!m.exact.some((w) => new RegExp(`(?<![A-Za-z])${w}(?![A-Za-z])`).test(r.text))) out.push(`does not say ${m.exact.join(" / ")}`);
    } else if (!m.near.some((n) => numbers.some((x) => Math.abs(x - n) <= (m.off === undefined ? 0.51 : Math.max(m.off * n, 0.001))))) out.push(`the figure ${m.near.map((n) => Math.round(n * 100) / 100).join(" or ")} is not there`);
  }
  for (const w of c.never ?? []) if (text.includes(w)) out.push(`says "${w}"`);
  if (c.kind && !c.kind.includes(r.status as never)) out.push(`${r.status}, expected ${c.kind.join(" or ")}`);
  for (const p of r.problems) out.push(`check: ${p}`);
  return out;
}
