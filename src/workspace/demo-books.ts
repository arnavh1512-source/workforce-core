/**
 * The demo company's books (ADR-0090): a manufacturer and distributor of pumps and valves.
 * Every name and figure is made up. The files are built from the day the demo starts, and
 * the prepared answers are worked out from those same files by code: no model, no key.
 */
import { indiaDay } from "../core/india.ts";
export type DemoFile = { department: string; name: string; text: string };
export type DemoAnswer = { department: string | null; question: string; work: Record<string, unknown> };

const DEALERS = ["Shakti Hardware Stores", "Nandini Agro Agencies", "Konark Engineering", "Malwa Pipe Traders", "Sahyadri Infra Projects",
  "Ganga Irrigation House", "Vistara Process Industries", "Coromandel Mill Stores", "Aravind Water Solutions", "Deccan Sugar Works"] as const;
const SALESMEN = ["Rohit Shah", "Meena Nair", "Prakash Rao"] as const;
const ITEMS: ReadonlyArray<readonly [item: string, line: string, price: number, cost: number]> = [
  ["Monoblock pump 3 HP", "Pumps", 18_400, 13_900], ["Submersible pump 5 HP", "Pumps", 31_500, 25_600], ["Gate valve 100 mm", "Valves", 4_600, 3_050],
  ["Butterfly valve 150 mm", "Valves", 7_900, 5_200], ["Mechanical seal kit", "Spares", 1_850, 950], ["Impeller set", "Spares", 3_200, 1_900],
];
const SUPPLIERS: ReadonlyArray<readonly [supplier: string, item: string, rate: number, rise: number, days: number]> = [
  ["Bhavani Castings", "CI casing", 2_450, 0.11, 18], ["Sterling Winding Wire", "Copper winding wire (kg)", 812, 0.07, 9], ["Om Bearings", "Bearing set", 640, 0, 6],
  ["Narmada Steels", "SS shaft", 1_180, 0.04, 14], ["Vindhya Rubber", "Seal and gasket set", 215, -0.02, 7],
];
const RECEIVABLES = "Receivables ageing (made up).csv";
const SALES = "Sales register (made up).csv";
const QUOTES = "Open quotations (made up).csv";
const PURCHASES = "Purchase register (made up).csv";
const STOCK = "Stock summary (made up).csv";
const DISPATCH = "Dispatch log (made up).csv";
const COMPLAINTS = "Complaints (made up).csv";

const csv = (header: string, lines: ReadonlyArray<ReadonlyArray<string | number>>) => `${[header, ...lines.map((l) => l.join(","))].join("\n")}\n`;
export const demoRows = (text: string): string[][] => text.trim().split("\n").slice(1).map((l) => l.split(","));
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
/** Rupees as these companies say them. */
export const lakh = (n: number): string => (Math.abs(n) >= 1e7 ? `₹${(n / 1e7).toFixed(2)} crore` : `₹${(n / 1e5).toFixed(2)} lakh`);
const DAY = 86_400_000;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const pick = <T>(list: readonly T[], i: number): T => list[i % list.length]!;

export function demoFiles(today: Date = new Date()): DemoFile[] {
  const day = (ago: number) => indiaDay(today.getTime() - ago * DAY);
  const salesman = (dealer: number) => pick(SALESMEN, dealer);
  const sales = Array.from({ length: 180 }, (_, i) => {
    const [item, line, price, cost] = pick(ITEMS, i * 5 + (i % 7));
    const dealer = (i * 3 + (i % 11)) % DEALERS.length, qty = 2 + ((i * 7) % 13);
    return [day(90 - Math.floor(i / 2)), `AFC/${3001 + i}`, DEALERS[dealer]!, salesman(dealer), line, item, qty, qty * price, qty * cost];
  });
  const receivables = Array.from({ length: 48 }, (_, i) => {
    const dealer = (i * 7) % DEALERS.length, late = ((i * 29) % 140) - 30;
    return [DEALERS[dealer]!, salesman(dealer), `AFC/${2801 + i}`, day(late + 45), day(late), 60_000 + ((i * 41) % 37) * 14_500];
  });
  const quotes = Array.from({ length: 12 }, (_, i) => {
    const dealer = (i * 3) % DEALERS.length;
    return [`QT-${411 + i}`, DEALERS[dealer]!, salesman(dealer), 180_000 + ((i * 17) % 13) * 145_000, day(2 + ((i * 11) % 34)), i % 6 === 4 ? "won" : "open"];
  });
  // Six months of buying: each supplier's rate moves from the first month's to the last.
  const purchases = Array.from({ length: 30 }, (_, i) => {
    const [supplier, item, rate, rise, lead] = pick(SUPPLIERS, i), month = Math.floor(i / SUPPLIERS.length);
    const at = Math.round(rate * (1 + (rise * month) / 5)), qty = 100 + ((i * 13) % 9) * 25;
    const ago = 165 - month * 30 - (i % 5);
    return [day(ago), supplier, item, qty, at, qty * at, lead + (rise > 0.05 ? month : 0), `B-${5101 + i}`, ago > 30 ? day(ago - 30) : ""];
  });
  // One bill of the bearing supplier came a second time and was paid a second time.
  const again = purchases[17]!;
  purchases.splice(18, 0, [day(58), ...again.slice(1, 8), day(29)] as typeof again);
  const stock: Array<[string, string, number, number, string]> = [
    ["Monoblock pump 3 HP", "Pumps", 64, 889_600, day(2)], ["Submersible pump 5 HP", "Pumps", 41, 1_049_600, day(5)], ["Gate valve 100 mm", "Valves", 310, 945_500, day(3)],
    ["Butterfly valve 150 mm", "Valves", 122, 634_400, day(11)], ["Mechanical seal kit", "Spares", 480, 456_000, day(1)], ["Impeller set", "Spares", 160, 304_000, day(24)],
    ["Old model foot valve 65 mm", "Valves", 540, 783_000, day(262)], ["Discontinued pump 1 HP", "Pumps", 58, 446_600, day(318)], ["Brass bush (old size)", "Spares", 2_100, 189_000, day(231)],
    ["Cast flange 200 mm", "Valves", 96, 278_400, day(196)],
  ];
  const dispatch = Array.from({ length: 30 }, (_, i) => {
    const due = 24 - i, slip = i % 4 === 1 ? 2 + (i % 5) : i % 9 === 3 ? 9 : 0;
    const sent = due - slip >= 0 && !(i % 13 === 7) ? day(due - slip) : "";
    const why = slip || (!sent && due > 0) ? pick(["castings awaited", "motor testing", "transport not arranged", "credit hold"], i) : "";
    return [`SO-${701 + i}`, pick(DEALERS, i * 3), day(due), sent, 90_000 + ((i * 23) % 19) * 38_000, why];
  });
  const file = (department: string, name: string, text: string): DemoFile => ({ department, name, text });
  return [
    file("invoices", RECEIVABLES, csv("Dealer,Salesman,Invoice,Invoice date,Due date,Amount", receivables)),
    file("invoices", "Credit notes (made up).csv", csv("Date,Dealer,Reason,Amount", [
      [day(41), DEALERS[0]!, "Rate difference", 38_500], [day(33), DEALERS[3]!, "Damaged in transit", 21_200], [day(27), DEALERS[5]!, "Quarterly scheme", 144_000],
      [day(12), DEALERS[3]!, "Damaged in transit", 17_800], [day(6), DEALERS[8]!, "Short supply", 9_400]])),
    file("sales", SALES, csv("Date,Invoice,Dealer,Salesman,Product line,Item,Qty,Value,Material cost", sales)),
    file("sales", QUOTES, csv("Quotation,Dealer,Salesman,Value,Last contact,Status", quotes)),
    file("sales", "Price list (made up).csv", csv("item,list price", ITEMS.map(([item, , price]) => [item, price]))),
    file("procurement", PURCHASES, csv("Date,Supplier,Item,Qty,Rate,Amount,Days to deliver,Bill,Paid", purchases)),
    file("inventory", STOCK, csv("Item,Product line,Qty,Value,Last issued", stock)),
    file("operations", DISPATCH, csv("Order,Dealer,Promised,Dispatched,Value,Reason", dispatch)),
    file("operations", "Plant opening checklist (made up).txt", "Compressor pressure checked. Test bench calibrated. Fire exits clear. Dispatch bay empty by 10.\n"),
    file("finance", "Budget and actual (made up).csv", csv("Head,Budget,Actual", [["Raw material", 8_400_000, 9_150_000], ["Salaries and wages", 2_600_000, 2_640_000], ["Freight outward", 520_000, 688_000], ["Power", 410_000, 396_000], ["Dealer schemes", 600_000, 742_000]])),
    file("finance", "Month end steps (made up).txt", "1. Match every bank account.\n2. Match the purchase register with the GST portal statement.\n3. Close the books.\n"),
    file("hr", "Headcount and exits (made up).csv", csv("Team,People,Joined this year,Left this year", [["Plant", 118, 22, 17], ["Sales", 26, 7, 6], ["Accounts", 9, 1, 0], ["Dispatch and stores", 21, 6, 5], ["Service", 14, 2, 1]])),
    file("hr", "Holiday calendar (made up).csv", "date,holiday\n2027-01-26,Republic Day\n2027-03-22,Holi\n"),
    file("legal", "Contracts and renewals (made up).csv", csv("Party,Contract,Ends,Penalty", [[DEALERS[9]!, "Annual supply", day(-38), "0.5% a week of delay"], ["Bhavani Castings", "Rate contract", day(-21), "none"], ["Factory landlord", "Lease", day(-160), "three months notice"]])),
    file("customer_support", COMPLAINTS, csv("Date,Dealer,Complaint,Status", [[day(14), DEALERS[3]!, "Valve arrived damaged", "open"], [day(9), DEALERS[6]!, "Pump seal leaking", "open"], [day(5), DEALERS[1]!, "Wrong size sent", "closed"], [day(2), DEALERS[3]!, "Carton broken in transit", "open"]])),
    file("it", "Access list (made up).csv", csv("Person,System,Still employed", [["P-01", "Accounting software", "yes"], ["P-02", "Corporate net banking", "yes"], ["P-07", "Accounting software", "no"]])),
    file("marketing", "Campaign ideas (made up).md", "# Ideas\n- Monsoon scheme for slow dealers\n- Stall at the irrigation trade fair\n"),
    file("reports", "Management meeting points (made up).txt", "Collections, late dispatches and old stock, every Monday.\n"),
  ];
}

/** The questions of the demo's working day, and their prepared answers. */
export const QUESTION = {
  ageing: "Show the debtor ageing by salesman and whom to call first.",
  margin: "What is our margin by product line?",
  quotes: "Which quotations are still open, and which should we follow up first?",
  prices: "Which suppliers have raised prices or stretched lead times?",
  stock: "What is the value of dead stock, and where is it lying?",
  dispatch: "Which orders are late for dispatch, and why?",
  losing: "Where are we losing money, and why?",
  advisor: "What are the three biggest problems in our business right now?",
} as const;

/** The demo goal's tasks. Each agent's part is answered with the same figures as the question beside it. */
export const GOAL_TASKS: ReadonlyArray<{ department: string; task: string; like: string; title: string }> = [
  { department: "invoices", task: "Call the three dealers with the most overdue money.", like: QUESTION.ageing, title: "Goal: whom to call for overdue money" },
  { department: "sales", task: "Agree a payment date with each dealer before the next order.", like: QUESTION.ageing, title: "Goal: dealers to agree a payment date with" },
  { department: "operations", task: "Send out the orders that are past their date.", like: QUESTION.dispatch, title: "Goal: orders to send out" },
  { department: "finance", task: "List the old receivables salesman by salesman.", like: QUESTION.ageing, title: "Goal: old receivables by salesman" },
];

export function demoAnswers(today: Date = new Date()): DemoAnswer[] {
  const files = demoFiles(today);
  const rows = (name: string) => demoRows(files.find((f) => f.name === name)!.text);
  const now = indiaDay(today);
  const table = (columns: string[], list: string[][]) => ({ columns, rows: list });
  const answer = (department: string | null, question: string, names: string[], title: string, line: string, next: string,
    sections: Array<{ heading: string; text: string }>, t: { columns: string[]; rows: string[][] }): DemoAnswer => ({
    department, question,
    work: {
      kind: "report", title, answer: `Made-up data. ${line}`, saving: "Not estimated: this is a made-up demo.", nextStep: next,
      sources: names.map((n) => ({ label: n, detail: "A made-up file of the demo company. The figures were added up from it by code." })),
      sections, table: t, agent: "Prepared demo answer, no AI", level: "entry",
    },
  });
  const bullets = (list: string[]) => list.map((x) => `- ${x}`).join("\n");

  const open = rows(RECEIVABLES).map((r) => ({ dealer: r[0]!, salesman: r[1]!, late: daysBetween(r[4]!, now), amount: Number(r[5]) }));
  const old = open.filter((x) => x.late > 60);
  const total = sum(open.map((x) => x.amount)), oldTotal = sum(old.map((x) => x.amount));
  const worst = DEALERS.map((d) => ({ d, n: sum(old.filter((x) => x.dealer === d).map((x) => x.amount)) })).sort((a, b) => b.n - a.n).slice(0, 3);
  const bySalesman = SALESMEN.map((s) => {
    const mine = open.filter((x) => x.salesman === s);
    const band = (from: number, to: number) => lakh(sum(mine.filter((x) => x.late >= from && x.late <= to).map((x) => x.amount)));
    return [s, lakh(sum(mine.map((x) => x.amount))), band(-1e9, 0), band(1, 60), band(61, 1e9)];
  });

  const lines = ["Pumps", "Valves", "Spares"].map((line) => {
    const mine = rows(SALES).filter((r) => r[4] === line);
    const value = sum(mine.map((r) => Number(r[7]))), cost = sum(mine.map((r) => Number(r[8])));
    return { line, value, cost, margin: ((value - cost) / value) * 100 };
  }).sort((a, b) => b.margin - a.margin);

  const quotes = rows(QUOTES).filter((r) => r[5] === "open").map((r) => ({ id: r[0]!, dealer: r[1]!, salesman: r[2]!, value: Number(r[3]), quiet: daysBetween(r[4]!, now) }));
  const quiet = quotes.filter((x) => x.quiet > 14).sort((a, b) => b.value - a.value);

  const drift = SUPPLIERS.map(([supplier, item]) => {
    const mine = rows(PURCHASES).filter((r) => r[1] === supplier).sort((a, b) => a[0]!.localeCompare(b[0]!));
    const first = mine[0]!, last = mine.at(-1)!;
    return { supplier, item, from: Number(first[4]), to: Number(last[4]), pct: (Number(last[4]) / Number(first[4]) - 1) * 100, leadFrom: Number(first[6]), leadTo: Number(last[6]) };
  }).sort((a, b) => b.pct - a.pct);
  const dearer = drift.filter((x) => x.pct > 3);

  const stock = rows(STOCK).map((r) => ({ item: r[0]!, line: r[1]!, value: Number(r[3]), idle: daysBetween(r[4]!, now) }));
  const dead = stock.filter((x) => x.idle > 180).sort((a, b) => b.value - a.value);
  const deadTotal = sum(dead.map((x) => x.value));

  const orders = rows(DISPATCH).map((r) => ({ id: r[0]!, dealer: r[1]!, promised: r[2]!, sent: r[3]!, value: Number(r[4]), why: r[5]! }));
  const waiting = orders.filter((x) => !x.sent && x.promised < now);
  const sentLate = orders.filter((x) => x.sent && x.sent > x.promised);
  const waitingValue = sum(waiting.map((x) => x.value));

  // One answer across four departments: the amount from one, the reason from another.
  const paid = rows(PURCHASES).filter((r) => r[8]);
  const twice = paid.find((r, i) => paid.findIndex((x) => x[1] === r[1] && x[7] === r[7]) < i)!;
  const [, hurt] = rows(COMPLAINTS).find((r) => r[2] === "Valve arrived damaged" && r[3] === "open")!;
  const stuck = sum(open.filter((x) => x.dealer === hurt && x.late > 0).map((x) => x.amount));
  const still = dead.reduce((a, b) => (b.idle > a.idle ? b : a));

  const list: DemoAnswer[] = [
    answer("invoices", QUESTION.ageing, [RECEIVABLES], "Debtor ageing by salesman",
      `${lakh(total)} is receivable, of which ${lakh(oldTotal)} is more than 60 days past due.`, `Call ${worst[0]!.d} first.`,
      [{ heading: "Call first", text: bullets(worst.map((x) => `${x.d}: ${lakh(x.n)} more than 60 days late`)) }],
      table(["Salesman", "Receivable", "Not yet due", "1 to 60 days late", "Over 60 days late"], bySalesman)),
    answer("finance", QUESTION.margin, [SALES], "Margin by product line",
      `${lines[0]!.line} earn the best margin, ${lines[0]!.margin.toFixed(1)}%; ${lines.at(-1)!.line.toLowerCase()} the lowest, ${lines.at(-1)!.margin.toFixed(1)}%.`, "Check the freight and scheme cost of the weakest line before the next price list.",
      [{ heading: "What this counts", text: "Sales value less material cost, over the last ninety days. Freight, schemes and wages are not taken off." }],
      table(["Product line", "Sales", "Material cost", "Margin"], lines.map((x) => [x.line, lakh(x.value), lakh(x.cost), `${x.margin.toFixed(1)}%`]))),
    answer("sales", QUESTION.quotes, [QUOTES], "Open quotations to follow up",
      `${quotes.length} quotations are open, worth ${lakh(sum(quotes.map((x) => x.value)))}; ${quiet.length} have had no contact for more than 14 days.`, `Follow up ${quiet[0]!.id} with ${quiet[0]!.dealer}.`,
      [{ heading: "Draft, for you to send", text: `Hello, this is about our quotation ${quiet[0]!.id}. Is there anything you would like us to change or explain?` }],
      table(["Quotation", "Dealer", "Salesman", "Value", "Days without contact"], quiet.map((x) => [x.id, x.dealer, x.salesman, lakh(x.value), String(x.quiet)]))),
    answer("procurement", QUESTION.prices, [PURCHASES], "Supplier price and lead time drift",
      `${dearer.length} suppliers raised their rate by more than 3% in six months; ${dearer[0]!.supplier} the most, ${dearer[0]!.pct.toFixed(1)}%.`, `Ask ${dearer[0]!.supplier} for their reason, and get one more quote.`,
      [{ heading: "Before you decide", text: "A higher rate may be a metal price. Check it against what you agreed." }],
      table(["Supplier", "Item", "Rate then", "Rate now", "Change", "Days to deliver"], drift.map((x) => [x.supplier, x.item, `₹${x.from}`, `₹${x.to}`, `${x.pct.toFixed(1)}%`, `${x.leadFrom} to ${x.leadTo}`]))),
    answer("inventory", QUESTION.stock, [STOCK], "Dead stock",
      `${lakh(deadTotal)} of stock has not been issued for more than 180 days, out of ${lakh(sum(stock.map((x) => x.value)))}.`, `Decide what to clear first: ${dead[0]!.item}.`,
      [{ heading: "What this counts", text: "Items with no issue for more than 180 days, at the value in the stock summary." }],
      table(["Item", "Product line", "Value", "Days idle"], dead.map((x) => [x.item, x.line, lakh(x.value), String(x.idle)]))),
    answer("operations", QUESTION.dispatch, [DISPATCH], "Late dispatches",
      `${waiting.length} orders worth ${lakh(waitingValue)} are past their date and not sent; ${sentLate.length} more left late.`, `Start with ${waiting[0]!.id} for ${waiting[0]!.dealer}.`,
      [{ heading: "Why", text: bullets([...new Set(waiting.concat(sentLate).map((x) => x.why).filter(Boolean))].map((why) => `${why}: ${waiting.concat(sentLate).filter((x) => x.why === why).length} orders`)) }],
      table(["Order", "Dealer", "Promised", "Value", "Reason"], waiting.map((x) => [x.id, x.dealer, x.promised, lakh(x.value), x.why]))),
    answer(null, QUESTION.losing, [RECEIVABLES, COMPLAINTS, STOCK, PURCHASES], "Where the money is, and why",
      `${lakh(stuck)} is overdue from ${hurt}, who has an open complaint: valves arrived damaged. ${lakh(deadTotal)} lies in stock that does not move, and one bill of ${lakh(Number(twice[5]))} was paid twice.`,
      `Settle the damaged valves with ${hurt} first, then ask for the payment.`,
      [{ heading: "Why they may not be paying", text: `Accounts sees ${lakh(stuck)} overdue. Customer support has the reason: ${hurt} reported damaged valves and nobody closed it.` },
        { heading: "Stock that does not move", text: `${still.item} has not been issued for ${still.idle} days.` },
        { heading: "A bill paid twice", text: `${twice[1]}, bill ${twice[7]}: the same number, the same amount, two payments. Ask for it back.` }],
      table(["Where", "Amount", "Why", "Who should act"], [[`Overdue from ${hurt}`, lakh(stuck), "Valves arrived damaged, complaint still open", "Customer support, then Finance"],
        ["Stock that does not move", lakh(deadTotal), "Old models, no issue for 180 days or more", "Sales and Inventory"], ["A bill paid twice", lakh(Number(twice[5])), `Bill ${twice[7]} entered two times`, "Procurement"]])),
    answer(null, QUESTION.advisor, [RECEIVABLES, DISPATCH, STOCK], "Three things for this week",
      `Old receivables of ${lakh(oldTotal)}, unsent orders of ${lakh(waitingValue)} and dead stock of ${lakh(deadTotal)}.`, `Call ${worst[0]!.d} about their overdue invoices.`,
      [{ heading: "1. Money stuck with dealers", text: `${lakh(oldTotal)} of ${lakh(total)} is more than 60 days past due. ${worst[0]!.d} has the most.` },
        { heading: "2. Orders not leaving", text: `${waiting.length} orders are past their date. ${waiting[0]!.id} for ${waiting[0]!.dealer} is the first.` },
        { heading: "3. Stock that does not move", text: `${lakh(deadTotal)} has not been issued in half a year, most of it in ${dead[0]!.item}.` }],
      table(["Problem", "Amount"], [["Over 60 days late", lakh(oldTotal)], ["Past date, not sent", lakh(waitingValue)], ["Dead stock", lakh(deadTotal)]])),
  ];
  return [...list, ...GOAL_TASKS.map((g) => ({ department: g.department, question: g.task, work: { ...list.find((a) => a.question === g.like)!.work, title: g.title } }))];
}
