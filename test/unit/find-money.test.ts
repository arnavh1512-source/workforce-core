import { describe, expect, it } from "vitest";
import { buildTable, rawRows } from "../../src/ingest/any-table.ts";
import { clean } from "../../src/ingest/clean.ts";
import { findMoney, type CaseKind } from "../../src/find-money/figures.ts";
import { known, paise, sameName, type Book } from "../../src/find-money/sources.ts";
import { demoFiles } from "../../src/workspace/demo-books.ts";

/** "Find my money" (ADR-0095): which list is which, and what is counted. All lists are made up. */
let n = 0;
const book = (name: string, text: string, day = "2026-12-21", department = "finance"): Book => {
  let id = 0;
  return { ...buildTable(rawRows(name, Buffer.from(text)), clean, () => ++id), id: `f${++n}`, name, department, day };
};
const DUE = "Date,Ref. No.,Party's Name,Pending Amount,Due on,Overdue by days\n";
const only = (r: ReturnType<typeof findMoney>, kind: CaseKind) => r.cases.filter((c) => c.kind === kind).map((c) => [c.title, c.amount / 100]);

describe("which list is which", () => {
  it.each([
    ["Tally's bills receivable", "Bills Receivable.csv", `${DUE}1-Apr-26,S/101,Ravi Traders,"12,500.00 Dr",16-May-26,219\n`, "outstanding"],
    ["Tally's, with its headings above", "Outstandings.csv", `Made-up Pumps Pvt Ltd\nBills Receivable\n1-Apr-26 to 21-Dec-26\n${DUE}1-Apr-26,S/101,Ravi Traders,"12,500.00",16-May-26,219\n`, "outstanding"],
    ["what we owe others", "Bills Payable.csv", `${DUE}1-Apr-26,P/1,Bhavani Castings,900.00 Cr,16-May-26,219\n`, null],
    ["suppliers' outstanding", "x.csv", "Supplier,Bill No,Pending,Due date\nA,1,500,2026-10-01\n", null],
    ["a purchase register", "Purchase Register.csv", "Date,Particulars,Voucher No.,Gross Total\n1-Apr-26,Bhavani Castings,17,5000\n2-Apr-26,Om Bearings,18,600\n", "purchases"],
    ["stock with its last movement", "Stock.csv", "Item,Qty,Value,Last issued\nPump,4,9000,2026-01-05\n", "stock"],
    ["stock with its age", "Ageing.csv", "Particulars,Quantity,Value,Age (days)\nPump,4 Nos,9000,300\n", "stock"],
    ["sales with cost", "s.csv", "Date,Customer,Item,Qty,Value,Material cost\n2026-12-01,A,Pump,1,900,700\n", "sales"],
    ["sales without cost", "s.csv", "Date,Customer,Item,Qty,Value\n2026-12-01,A,Pump,1,900\n", null],
    ["leave of the staff", "l.csv", "Name,Days,From\nAsha,3,2026-12-01\n", null],
    ["a budget", "b.csv", "Head,Budget,Actual\nPower,5,6\n", null],
  ])("%s", (_n, name, text, role) => expect(known(book(name, text))?.role ?? null).toBe(role));
  it("every list of the demo company is known for what it is", () => {
    const roles = Object.fromEntries(demoFiles(new Date("2026-12-21T06:00:00Z")).filter((f) => f.name.endsWith(".csv")).map((f) => [f.name.replace(" (made up).csv", ""), known(book(f.name, f.text))?.role ?? null]));
    expect(roles).toMatchObject({ "Receivables ageing": "outstanding", "Purchase register": "purchases", "Sales register": "sales", "Stock summary": "stock", Complaints: "complaints", "Credit notes": "credit_notes", "Dispatch log": "dispatch", "Price list": null, "Budget and actual": null, "Headcount and exits": null, "Contracts and renewals": null, "Holiday calendar": null, "Access list": null });
  });
  it("reads amounts and names as Tally and people write them", () => {
    expect([paise("1,000.00 Dr"), paise("1,000.00 Cr"), paise("(500)"), paise("₹ 2,50,000"), paise("about 5")]).toEqual([100_000, -100_000, -50_000, 25_000_000, null]);
    expect(sameName("M/s. Konark Engineering Pvt. Ltd.")).toBe(sameName("KONARK  ENGINEERING"));
    expect(sameName("Konark Engineering")).not.toBe(sameName("Konark Engineers"));
    expect(sameName("शक्ति हार्डवेयर")).toBe("शक्ति हार्डवेयर");
  });
});

describe("money that is owed and late", () => {
  const list = book("Receivables.csv", `${DUE}1-Aug-26,S/1,Ravi Traders,"10,000.00 Dr",15-Sep-26,97\n1-Dec-26,S/2,Ravi Traders,"5,000.00 Dr",15-Jan-27,\n2-Aug-26,S/3,RAVI TRADERS PVT LTD,"2,000.00 Dr",16-Sep-26,96\n10-Dec-26,On account,Ravi Traders,"3,000.00 Cr",,\n1-Sep-26,S/4,Asha Stores,"4,000.00 Dr",1-Oct-26,81\n5-Sep-26,S/5,Om Mills,"1,000.00 Dr",5-Oct-26,77\n9-Dec-26,On account,Om Mills,"9,000.00 Cr",,\n,,Total,"10,000.00 Dr",,\n`);
  it("adds up each customer's late bills, less what they paid ahead, and leaves the total row out", () => {
    const r = findMoney([list]);
    expect(only(r, "overdue")).toEqual([["Ravi Traders", 9_000], ["Asha Stores", 4_000]]);
    expect(r.figures).toEqual({ owed: 1_800_000, overdue: 1_300_000, idle: null, paidMore: null });
    expect(r.cases[0]!.facts[0]).toMatchObject({ rows: [2, 4] });
    expect(r.cases[0]!.facts[0]!.text).toContain("S/1, by 97 days");
    expect(r.asOf).toEqual({ overdue: "2026-12-21" });
  });
  it("says why, from the lists of other departments; only what is open, recent and theirs", () => {
    const r = findMoney([list,
      book("Complaints.csv", "Date,Customer,Complaint,Status\n2026-12-01,M/s Ravi Traders,40 pieces came damaged,open\n2026-12-02,Ravi Traders,Late reply,closed\n2025-01-02,Ravi Traders,Old story,open\n2026-12-02,Other,Wrong size,open\n"),
      book("Dispatch.csv", "Order,Customer,Promised,Dispatched,Reason\nSO-9,Asha Stores,2026-12-10,,castings awaited\nSO-8,Asha Stores,2026-12-01,2026-12-05,\nSO-7,Asha Stores,2026-12-30,,\nSO-6,Asha Stores,2026-12-02,,credit hold\n")]);
    const [ravi, asha] = r.cases;
    expect(ravi!.reasons.map((x) => x.text)).toEqual(['Open complaint since 1 Dec 2026: "40 pieces came damaged".']);
    expect([ravi!.departments[0], ravi!.next]).toEqual(["customer_support", "Settle the complaint first, then ask for the payment."]);
    expect(asha!.reasons.map((x) => x.text)).toEqual(["Order SO-9 was promised for 10 Dec 2026 and is not sent: castings awaited."]);
  });
  it("only the newest list counts, as of its own day and not of today", () => {
    const old = book("Old.csv", `${DUE}1-Aug-26,S/1,Ravi Traders,99000,15-Sep-26,\n`, "2026-12-14");
    const r = findMoney([old, list]);
    expect(only(r, "overdue")[0]).toEqual(["Ravi Traders", 9_000]);
    expect(r.sources.map((s) => [s.name, s.used])).toEqual([["Receivables.csv", true], ["Old.csv", false]]);
  });
  it("without due dates a bill is late after 45 days, and it says so", () => {
    const r = findMoney([book("Outstanding.csv", "Bill date,Bill no,Customer,Balance\n2026-10-01,1,Ravi,1000\n2026-12-01,2,Ravi,500\n")]);
    expect(only(r, "overdue")).toEqual([["Ravi", 1_000]]);
    expect(r.cases[0]!.facts[0]!.text).toContain("45 days from the bill");
  });
});

describe("stock that lies still", () => {
  it("is what has not moved for more than 180 days, and is not called a loss", () => {
    const r = findMoney([book("Stock.csv", "Item,Qty,Value,Last issued\nOld valve,540,783000,2026-04-01\nPump,4,9000,2026-12-05\nBush,9,500,2026-05-30\nNever,1,700,\n")]);
    expect(only(r, "idle")).toEqual([["Old valve", 783_000], ["Bush", 500]]);
    expect(r.figures.idle).toBe(78_350_000);
    expect(r.cases[0]!.facts[0]!.text).toContain("not a loss");
  });
});

describe("money paid too much", () => {
  const BUY = "Date,Supplier,Item,Qty,Rate,Amount,Bill\n";
  it("a bill entered twice; not one with many items, nor a number that comes again next year", () => {
    const r = findMoney([book("Purchases.csv", `${BUY}2026-10-01,Om Bearings,Set,10,640,6400,B-0101\n2026-11-05,OM BEARINGS,Set,10,640,6400,b 101\n2026-10-02,Om Bearings,Seal,10,640,6400,B-0101\n2026-10-03,Steel,Rod,1,9000,9000,7\n2025-10-03,Steel,Rod,1,9000,9000,7\n2026-10-04,Cash,Tea,1,2000,2000,cash\n2026-10-05,Cash,Tea,1,2000,2000,cash\n`)]);
    expect(only(r, "twice")).toEqual([["Om Bearings, bill B-0101", 6_400]]);
    expect(r.cases[0]!.facts[0]!.rows).toEqual([2, 3]);
    expect(r.figures.paidMore).toBe(640_000);
  });
  it("two registers that overlap do not make a bill come twice", () => {
    const rows = "2026-10-01,Om,Set,10,640,6400,B-1\n2026-10-09,Om,Set,10,640,6400,B-2\n";
    expect(findMoney([book("Purchases Oct.csv", BUY + rows), book("Purchases all.csv", `${BUY}${rows}2026-11-01,Om,Set,1,640,640,B-3\n`)]).cases).toEqual([]);
  });
  it("the same thing dearer than before, counted only above the earlier rate", () => {
    const r = findMoney([book("Purchases.csv", `${BUY}2026-05-01,Bhavani,Casing,100,2000,200000,1\n2026-06-01,Bhavani,Casing,300,2000,600000,2\n2026-11-01,Bhavani,Casing,100,2300,230000,3\n2026-12-01,Bhavani,Casing,100,2040,204000,4\n2026-12-01,New,Casing,100,9000,900000,5\n`)]);
    expect(only(r, "dearer")).toEqual([["Casing from Bhavani", 30_000]]);
  });
  it("sold for less than its cost, not a return", () => {
    const r = findMoney([book("Sales.csv", "Date,Customer,Item,Value,Material cost\n2026-12-01,A,Pump,5000,7000\n2026-12-02,B,Pump,6000,7000\n2026-12-02,B,Valve,900,500\n2026-12-03,B,Pump,-5000,-3000\n2026-01-03,B,Pump,1,9000\n")]);
    expect(only(r, "below_cost")).toEqual([["Pump", 3_000]]);
  });
});

describe("as a whole", () => {
  const demo = () => demoFiles(new Date("2026-12-21T06:00:00Z")).filter((f) => f.name.endsWith(".csv")).map((f) => book(f.name, f.text, "2026-12-21", f.department));
  it("finds what the demo's books hide: who has a complaint, the bill paid twice, the old stock", () => {
    const r = findMoney(demo());
    expect(only(r, "twice")).toHaveLength(1);
    expect(only(r, "idle").map((x) => x[0])).toEqual(["Old model foot valve 65 mm", "Discontinued pump 1 HP", "Cast flange 200 mm", "Brass bush (old size)"]);
    expect(r.cases.find((c) => c.title === "Malwa Pipe Traders")!.reasons.map((x) => x.text).join(" ")).toContain("Valve arrived damaged");
    expect(r.figures.overdue).toBe(r.cases.filter((c) => c.kind === "overdue").reduce((a, c) => a + c.amount, 0));
  });
  it("gives the same again whatever the order of the files, and says nothing where there is no list", () => {
    const books = demo(), a = findMoney(books), b = findMoney([...books].reverse());
    expect(b.cases).toEqual(a.cases);
    expect(findMoney([])).toEqual({ figures: { owed: null, overdue: null, idle: null, paidMore: null }, cases: [], sources: [], asOf: {} });
  });
  it("a long register is read in time that grows with its length", () => {
    const rows = Array.from({ length: 60_000 }, (_, i) => `2026-${String(1 + (i % 12)).padStart(2, "0")}-05,S${i % 900},I${i % 70},${1 + (i % 9)},${100 + (i % 40)},${(1 + (i % 9)) * (100 + (i % 40))},B${i}`).join("\n");
    const b = book("Purchases.csv", `Date,Supplier,Item,Qty,Rate,Amount,Bill\n${rows}\n`), t = performance.now();
    findMoney([b]);
    expect(performance.now() - t).toBeLessThan(5000);
  }, 20_000); // making the list takes time too; the five seconds are for reading it
});
