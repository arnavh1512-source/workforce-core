/**
 * What the public site says about each department (ADR-0089). Who it is for: established, profitable companies
 * (decision 57). Names, and what an agent never does, come from guide-words.ts, the table the app itself uses.
 * Every example is made up; its totals are worked out here, never typed. No sentence is used on two departments.
 */

/** A made-up worked example. Columns after the first are numbers; `money` ones are rupees, `total` ones are added up. */
export type Example = {
  asked: string;
  files: readonly string[];
  columns: readonly string[];
  rows: ReadonlyArray<readonly [string, ...number[]]>;
  /** A further column worked out from a row's numbers. */
  worked?: { column: string; money?: boolean; total?: boolean; of: (n: readonly number[]) => number };
  money: readonly number[];
  total: readonly number[];
  /** What the answer says, from the figures worked out. */
  answer: (at: { sum: (column: number) => number; rows: ReadonlyArray<readonly [string, ...number[]]>; top: (column: number) => readonly [string, ...number[]]; rs: (n: number) => string }) => string;
};

export type Department = {
  slug: string;
  /** Its house in the model. */
  house: string;
  path: string;
  /** The trouble today, in two sentences. */
  problem: string;
  asks: readonly string[];
  /** What comes back from the first question. */
  comesBack: string;
  files: readonly string[];
  example: Example;
  not: readonly string[];
  access: string;
};

export const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

const d = (slug: string, house: string, rest: Omit<Department, "slug" | "house" | "path">): Department => ({ slug, house, path: `/departments/${slug.replaceAll("_", "-")}`, ...rest });

export const PUBLIC_DEPARTMENTS: readonly Department[] = [
  d("finance", "finance", {
    problem: "The month closes, and the reason a margin moved is still spread over four sheets and two people. By the time it is pieced together, the review meeting has passed.",
    asks: ["Where did margin move this quarter, and why?", "Which cost lines grew faster than sales?", "How much cash will we have at the end of next month?", "Where is money leaking that nobody has noticed?", "Which business line earns the least on what it sells?", "What changed in the profit and loss since last month?", "Which payments go out in the next fortnight?", "Put this year's costs beside last year's, line by line."],
    comesBack: "The figures behind the change, line by line, and the file each came from.",
    files: ["Profit and loss by month, as your accounting system exports it", "The trial balance or ledger dump", "Bank statements in CSV or Excel", "The budget, if you keep one"],
    example: {
      asked: "Where did margin move this quarter, and why?",
      files: ["sample-pnl-q2.xlsx", "sample-pnl-q3.xlsx"],
      columns: ["Cost line", "Last quarter", "This quarter"],
      rows: [["Raw material", 4_10_00_000, 4_62_00_000], ["Freight outward", 38_00_000, 51_00_000], ["Power", 22_00_000, 23_00_000]],
      worked: { column: "Change", money: true, total: true, of: (n) => n[1]! - n[0]! },
      money: [0, 1],
      total: [0, 1],
      answer: ({ sum, top, rs }) => `The three lines cost ${rs(sum(2))} more than last quarter. ${top(2)[0]} is the largest part, ${rs(top(2)[2]! - top(2)[1]!)}.`,
    },
    not: ["It does not pass entries or change your books.", "It does not give tax or audit opinions."],
    access: "The finance head and the people who already see the ledgers. Keep it away from anyone who should not see salaries or bank balances.",
  }),
  d("sales", "sales", {
    problem: "A dealer can be buying less for three months before anyone says so out loud. The numbers were there all along, in an export nobody had time to open.",
    asks: ["Which dealers are buying less than they did last quarter?", "Which products carry the quarter, and which have stalled?", "How far is each region from its target?", "Which enquiries have had no reply for a week?", "Where did we lose orders, and what was said at the time?", "Write a first note to three dealers who stopped ordering.", "What should the regional managers look at this month?", "Which customers buy only one thing from us?"],
    comesBack: "The dealers who fell, by how much, and what to ask each of them.",
    files: ["Sales register or invoice export, by date and customer", "Target sheet by region or person", "Enquiry or CRM export", "Your price list"],
    example: {
      asked: "Which dealers are buying less than they did last quarter?",
      files: ["sample-sales-register.csv"],
      columns: ["Dealer", "Last quarter", "This quarter"],
      rows: [["Sample Retail", 62_40_000, 41_10_000], ["Sample Traders", 38_00_000, 29_50_000], ["Sample Agencies", 21_75_000, 19_25_000]],
      worked: { column: "Fall", money: true, total: true, of: (n) => n[0]! - n[1]! },
      money: [0, 1],
      total: [0, 1],
      answer: ({ sum, top, rs }) => `Together they bought ${rs(sum(2))} less. Start with ${top(2)[0]}, whose fall of ${rs(top(2)[1]! - top(2)[2]!)} is the biggest of the three.`,
    },
    not: ["It does not promise a price or a discount to anybody.", "It does not write into your CRM."],
    access: "The sales head and regional managers. A salesperson who should see only their own accounts needs their own files kept apart, so do not add them until you have done that.",
  }),
  d("invoices", "invoice", {
    problem: "Receivables are known in total and unknown in detail. Follow-up goes to whoever shouted last, while the oldest money waits.",
    asks: ["Which receivables are past 60 days, and who follows up?", "Which invoices are disputed, and about what?", "How much is due from each distributor this week?", "Was any invoice raised twice?", "Which dispatches have not been billed?", "Draft a firm, polite reminder for the oldest overdue account.", "What did we collect last month against what fell due?", "Which customers pay late every time?"],
    comesBack: "The overdue bills, oldest first, with the total.",
    files: ["Outstanding receivables, as your accounting system exports them", "Invoice register", "Bank statement showing receipts", "Credit terms by customer, in any sheet"],
    example: {
      asked: "Which receivables are past 60 days?",
      files: ["sample-outstanding.xlsx"],
      columns: ["Customer", "61 to 90 days", "Over 90 days"],
      rows: [["Sample Industries", 14_20_000, 0], ["Sample Exports", 6_80_000, 11_40_000], ["Sample Depot", 0, 4_15_000]],
      worked: { column: "Past 60 days", money: true, total: true, of: (n) => n[0]! + n[1]! },
      money: [0, 1],
      total: [0, 1],
      answer: ({ sum, top, rs }) => `${rs(sum(2))} is past 60 days, of which ${rs(sum(1))} is past 90. ${top(1)[0]} holds the largest of the oldest money.`,
    },
    not: ["It does not send the reminder; you do.", "It does not mark anything as paid."],
    access: "The accounts receivable team and whoever owns collections. Salespeople usually need the list for their accounts, which a request to Invoices can give them after a yes.",
  }),
  d("reports", "reports", {
    problem: "The monthly review deck takes days to assemble and is out of date when shown. Two teams bring two different figures for the same thing.",
    asks: ["One page for the monthly review: what changed?", "Put this month beside the same month last year.", "Which five numbers should the leadership team watch weekly?", "Make the same report as last month, with this month's files.", "Explain the biggest movement in plain words for the board.", "Which figures in these two sheets disagree?", "Turn this export into a table by region and product.", "What should not be in this report any more?"],
    comesBack: "The numbers that matter, worked out from your files.",
    files: ["The exports your reviews are built from", "Last month's report, so the shape is known", "A sheet that says how you count a number, if there is one"],
    example: {
      asked: "One page for the monthly review: what changed?",
      files: ["sample-orders-september.csv"],
      columns: ["Week", "Orders received", "Orders dispatched"],
      rows: [["Week 1", 182, 171], ["Week 2", 204, 166], ["Week 3", 197, 201], ["Week 4", 221, 190]],
      worked: { column: "Left to dispatch", total: true, of: (n) => n[0]! - n[1]! },
      money: [],
      total: [0, 1],
      answer: ({ sum }) => `${sum(0)} orders came in and ${sum(1)} went out, leaving ${sum(2)} more open than at the start of the month. Week 2 is where the gap opened.`,
    },
    not: ["It does not circulate anything on its own.", "It does not fill a gap in the data with a guess."],
    access: "Whoever prepares and reads management reviews. Remember that a report made from an admin's question can draw on every file, so its answer stays with admins.",
  }),
  d("customer_support", "support", {
    problem: "Complaints from large accounts arrive by mail, phone notes and sheets, and the pattern shows only after an escalation. Nobody can say quickly what is still open.",
    asks: ["Which complaints from enterprise accounts are still open?", "What do customers complain about most, and how do we stop it at its cause?", "Which account raised the same fault twice?", "Sort this week's tickets by urgency.", "Draft a reply to an account manager about a repeated defect.", "How long do complaints of each kind stay open?", "Which product batch do the complaints point to?", "What should operations hear from this month's tickets?"],
    comesBack: "The open complaints by urgency, with a reply drafted.",
    files: ["Ticket export from your helpdesk", "Complaint register in Excel", "Warranty or return records", "Product and batch list"],
    example: {
      asked: "Which complaints from enterprise accounts are still open?",
      files: ["sample-tickets.csv"],
      columns: ["Kind of complaint", "Open", "Older than a week"],
      rows: [["Damaged in transit", 12, 7], ["Wrong item sent", 5, 1], ["Billing mismatch", 9, 4]],
      money: [],
      total: [0, 1],
      answer: ({ sum, top }) => `${sum(0)} complaints are open and ${sum(1)} of them are over a week old. ${top(1)[0]} accounts for most of the old ones.`,
    },
    not: ["It does not commit to a refund or a replacement.", "It does not reply to the customer itself."],
    access: "The support head and the people who answer accounts. Product and operations can be asked in, or sent the findings through the Courier.",
  }),
  d("front_desk", "frontdesk", {
    problem: "The same questions about dispatch, documents and visits reach the desk every day, and each reply is written afresh. Answers differ with whoever is on duty.",
    asks: ["Draft a reply to a distributor asking about a late dispatch.", "What are we asked most often, and what is our standard answer?", "Write the note to send when an office is closed for a holiday.", "Which visitor or call requests are still waiting?", "Turn these rough notes into a clear reply in our tone.", "Who should this enquiry be handed to?", "List the documents a new dealer must send us.", "Rewrite this reply so that it promises nothing we cannot keep."],
    comesBack: "A reply written for you to check and send yourself.",
    files: ["Your standard answers and policies, in Word or text", "The directory of who handles what", "A register of enquiries, if you keep one"],
    example: {
      asked: "Draft a reply to a distributor asking about a late dispatch.",
      files: ["sample-dispatch-register.xlsx"],
      columns: ["Item on the order", "Ordered", "Already sent"],
      rows: [["Valve, 40 mm", 500, 320], ["Gasket set", 1200, 1200], ["Coupling", 300, 90]],
      worked: { column: "Still to come", total: true, of: (n) => n[0]! - n[1]! },
      money: [],
      total: [0, 1],
      answer: ({ sum }) => `Draft: "Of ${sum(0)} pieces on your order, ${sum(1)} have left us and ${sum(2)} are still to come. We will write again with their date."`,
    },
    not: ["It does not confirm an appointment or a delivery date on its own.", "It does not speak for another department."],
    access: "The people at the desk and whoever checks their replies. They do not need Finance or HR files to do this work.",
  }),
  d("marketing", "marketing", {
    problem: "Money goes to several channels and each reports its own success. Which of them led to orders is a matter of opinion.",
    asks: ["Which campaigns brought enquiries that became orders?", "What did each channel cost per enquiry last quarter?", "Plan the next quarter's campaigns for dealers.", "Which trade show paid back its cost?", "Draft three posts about a new product, with claims we can stand behind.", "Which regions get spend but few enquiries?", "Write a brief for the agency from these results.", "What should we stop spending on?"],
    comesBack: "What each channel brought in, from the figures you hold.",
    files: ["Spend by campaign from your ad accounts", "Enquiry export with its source", "Order export, to join against enquiries"],
    example: {
      asked: "Which campaigns brought enquiries that became orders?",
      files: ["sample-campaigns.csv", "sample-enquiries.csv"],
      columns: ["Campaign", "Spend", "Orders"],
      rows: [["Trade show", 9_60_000, 24], ["Search advertising", 4_20_000, 21], ["Dealer newsletter", 90_000, 9]],
      worked: { column: "Spend per order", money: true, of: (n) => Math.round(n[0]! / n[1]!) },
      money: [0],
      total: [0, 1],
      answer: ({ sum, rows, rs }) => {
        const best = [...rows].sort((a, b) => a[1]! / a[2]! - b[1]! / b[2]!)[0]!;
        return `${rs(sum(0))} of spend is behind ${sum(1)} orders. ${best[0]} is the cheapest for each order, at ${rs(Math.round(best[1]! / best[2]!))}.`;
      },
    },
    not: ["It does not publish a post or move an ad budget by itself.", "It does not invent a claim about your product."],
    access: "The marketing team and whoever signs off spend. An admin decides whether a change in Meta Ads may be prepared, and says yes to each one.",
  }),
  d("hr", "hr", {
    problem: "Open roles age quietly while managers assume someone is on them. Screening notes, leave records and policies sit in different places.",
    asks: ["Which roles have been open longest, and where are they stuck?", "Compare these candidates against our written criteria.", "Draft the job description for a plant maintenance lead.", "What does the first fortnight look like for a new regional manager?", "Who has leave piling up?", "Two department heads are not getting along. What should I do?", "Which policy answers this question, and what does it say?", "Summarise exit interview notes without naming people."],
    comesBack: "The open roles, their age and the step each waits on.",
    files: ["Recruitment tracker", "Leave and attendance export", "HR policies in Word or PDF", "Written screening criteria"],
    example: {
      asked: "Which roles have been open longest, and where are they stuck?",
      files: ["sample-hiring-tracker.xlsx"],
      columns: ["Role", "Days open", "Candidates in hand"],
      rows: [["Maintenance lead", 74, 2], ["Area sales manager", 51, 6], ["Accounts executive", 23, 11]],
      money: [],
      total: [1],
      answer: ({ sum, top }) => `${top(0)[0]} has waited ${top(0)[1]} days with only ${top(0)[2]} candidates. There are ${sum(1)} candidates across the three roles.`,
    },
    not: ["It does not choose who is hired, promoted or let go.", "It does not rank people by anything your criteria leave out."],
    access: "HR only, as a rule. Its files hold personal matters, and a file never leaves HR for another department without somebody there saying yes.",
  }),
  d("legal", "legal", {
    problem: "A renewal date is found the week after it passed. The clause that matters is somewhere in a long PDF that two people once read.",
    asks: ["Which customer and vendor contracts renew in the next 90 days?", "What did we promise this customer about delivery and penalties?", "What are the key points and risks of this draft?", "Which agreements have no end date?", "Compare this vendor's terms with our usual ones.", "Which contracts let the other side leave at short notice?", "List our duties under this agreement with their dates.", "What should we ask the lawyer about this clause?"],
    comesBack: "The dates, key points and risks. Not legal advice.",
    files: ["Contracts as PDF with text or Word", "A contract register, if you have one", "Your standard terms"],
    example: {
      asked: "Which contracts renew in the next 90 days?",
      files: ["sample-contract-register.xlsx"],
      columns: ["Agreement", "Days left", "Value a year"],
      rows: [["Sample Logistics, carriage", 19, 36_00_000], ["Sample Systems, software", 47, 8_50_000], ["Sample Estates, warehouse", 82, 54_00_000]],
      money: [1],
      total: [1],
      answer: ({ sum, rows, rs }) => `${rows.length} agreements worth ${rs(sum(1))} a year come up. ${rows[0]![0]} is first, in ${rows[0]![1]} days.`,
    },
    not: ["It does not sign, send or accept terms.", "It does not replace your lawyer's reading."],
    access: "The legal or compliance lead and the executives who sign. Contracts carry prices, so think before adding a whole sales team.",
  }),
  d("it", "it", {
    problem: "People leave and their logins stay. Whether last night's backup ran is assumed until the day it is needed.",
    asks: ["Who still has access after leaving?", "Did the backups run this week?", "Which systems have no named owner?", "Which licences do we pay for and not use?", "What is unsafe in this access list?", "Which machines are past their warranty?", "Write the checklist for a joiner and a leaver.", "What would we lose if this server failed today?"],
    comesBack: "The access that looks wrong, for a person to change.",
    files: ["User and access lists exported from your systems", "The list of people who joined and left", "Asset and licence registers", "Backup logs as text or CSV"],
    example: {
      asked: "Which licences do we pay for and not use?",
      files: ["sample-licences.csv"],
      columns: ["Tool", "Seats unused", "Cost of a seat a month"],
      rows: [["Design software", 6, 2_400], ["Meeting software", 31, 650], ["CRM", 9, 1_800]],
      worked: { column: "Paid for nothing a month", money: true, total: true, of: (n) => n[0]! * n[1]! },
      money: [1],
      total: [0],
      answer: ({ sum, rs }) => `${sum(0)} seats are unused, costing ${rs(sum(2))} a month. Check each with its manager before cancelling.`,
    },
    not: ["It does not add, remove or reset anyone's account.", "It does not scan your network."],
    access: "The IT head and administrators. Never give it files that hold passwords or keys: it needs lists of who has what, and nothing secret.",
  }),
  d("procurement", "procurement", {
    problem: "Quotes are compared on unit price, and freight, terms and late supply show up afterwards. The history of a supplier lives in one buyer's head.",
    asks: ["Compare these three vendor quotes by total landed cost.", "Which supplier delivered late most often this year?", "What do we buy every month that has no rate contract?", "Where did a unit price rise without notice?", "Which items depend on a single supplier?", "Draft the questions to put to a vendor before renewal.", "What did we pay for this item over the last year?", "Which orders are due and not yet acknowledged?"],
    comesBack: "The quotes side by side, by full cost.",
    files: ["Vendor quotations as PDF, Word or Excel", "Purchase order export", "Goods receipt records with dates"],
    example: {
      asked: "Compare these three vendor quotes by total landed cost.",
      files: ["sample-quote-a.pdf", "sample-quote-b.pdf", "sample-quote-c.xlsx"],
      columns: ["Vendor", "Goods", "Freight and duty"],
      rows: [["Sample Metals", 18_00_000, 2_10_000], ["Sample Alloys", 18_60_000, 90_000], ["Sample Foundry", 17_40_000, 2_95_000]],
      worked: { column: "Landed cost", money: true, of: (n) => n[0]! + n[1]! },
      money: [0, 1],
      total: [],
      answer: ({ rows, rs }) => {
        const best = [...rows].sort((a, b) => a[1]! + a[2]! - (b[1]! + b[2]!))[0]!;
        const cheap = [...rows].sort((a, b) => a[1]! - b[1]!)[0]!;
        return `${best[0]} is lowest once it reaches you, at ${rs(best[1]! + best[2]!)}. ${cheap[0]} quotes the lowest price for goods and is not the cheapest.`;
      },
    },
    not: ["It does not raise or approve a purchase order.", "It does not write to a vendor."],
    access: "The procurement head and buyers, and finance if they approve spend. Quotes are sensitive, so keep them inside those people.",
  }),
  d("inventory", "inventory", {
    problem: "One item stops a line while another has not moved since spring. Stock on the system and stock on the floor are only compared at year end.",
    asks: ["What will run short before the next shipment arrives?", "Which items have not moved in six months?", "Where does the physical count differ from the records?", "How many weeks of cover does each fast item have?", "What should we reorder this week, and how much?", "Which stock is close to expiry?", "How much money is tied up in slow items?", "Which warehouse could cover another's shortage?"],
    comesBack: "What is running low, and when to reorder.",
    files: ["Stock on hand export, by item and location", "Issue or consumption records", "Open purchase orders", "The last physical count"],
    example: {
      asked: "What will run short before the next shipment arrives?",
      files: ["sample-stock.xlsx", "sample-consumption.csv"],
      columns: ["Item", "In stock", "Used a week"],
      rows: [["Bearing 6204", 420, 180], ["Seal kit", 1_500, 210], ["Drive belt", 90, 65]],
      worked: { column: "Weeks of cover", of: (n) => Math.floor(n[0]! / n[1]!) },
      money: [],
      total: [0, 1],
      answer: ({ rows }) => {
        const short = rows.filter((r) => Math.floor(r[1]! / r[2]!) < 3).map((r) => r[0]);
        return `With a shipment three weeks away, ${short.join(" and ")} will not last. The rest is covered.`;
      },
    },
    not: ["It does not place a replenishment order.", "It does not adjust stock records."],
    access: "Stores, planning and purchase. People who only issue material do not need it.",
  }),
  d("operations", "operations", {
    problem: "An order misses its date and every step says it was someone else's. The procedure exists on paper and is followed differently in each shift.",
    asks: ["Which orders missed their dispatch date, and where did they wait?", "Which step holds work longest?", "Write the procedure for incoming material inspection.", "Make a daily opening checklist for the plant.", "What went wrong on the days output fell?", "Which checks were skipped last month?", "How should this work pass from one shift to the next?", "What would remove the most waiting from this process?"],
    comesBack: "Where orders wait, and for how long.",
    files: ["Order and dispatch export with dates", "Production or job logs", "Existing procedures and checklists", "Downtime records"],
    example: {
      asked: "Which orders missed their dispatch date, and where did they wait?",
      files: ["sample-order-steps.csv"],
      columns: ["Waiting at", "Orders late", "Days lost in all"],
      rows: [["Quality check", 14, 39], ["Packing", 6, 8], ["Transporter pick-up", 9, 21]],
      money: [],
      total: [0, 1],
      answer: ({ sum, top }) => `${sum(0)} orders were late and lost ${sum(1)} days between them. ${top(1)[0]} is where most of that time went.`,
    },
    not: ["It does not tick a check that nobody did.", "It does not control any machine."],
    access: "The operations head, plant or shift managers and process owners. Give operators the checklists it writes, not the whole department.",
  }),
];

/** An example's table as numbers: each row with its worked column, and the totals of the columns that are added up. */
export function worked(e: Example) {
  const rows = e.rows.map(([name, ...n]) => [name, ...n, ...(e.worked ? [e.worked.of(n)] : [])] as [string, ...number[]]);
  const columns = [...e.columns, ...(e.worked ? [e.worked.column] : [])];
  const money = [...e.money, ...(e.worked?.money ? [e.columns.length - 1] : [])];
  const total = [...e.total, ...(e.worked?.total ? [e.columns.length - 1] : [])];
  const sum = (column: number) => rows.reduce((n, r) => n + (r[column + 1] as number), 0);
  const top = (column: number) => [...rows].sort((a, b) => (b[column + 1] as number) - (a[column + 1] as number))[0]!;
  return { rows, columns, money, total, sum, answer: e.answer({ sum, rows, top, rs: rupees }) };
}
