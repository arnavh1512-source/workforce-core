/** The back office of the same made-up company: people, contracts, quotes, stock count, access, dispatch. People are codes, never names. */
const csv = (rows: Array<Array<string | number>>) => `${rows.map((r) => r.map((c) => (/[",\n]/.test(String(c)) ? `"${String(c)}"` : c)).join(",")).join("\n")}\n`;
export const QUOTES = [
  { who: "BoxKraft", price: 8.4, min: 5000, delivery: 6000, gst: 18, pay: "30 days after delivery", days: 9, note: "Sample passed" },
  { who: "Print & Pack", price: 7.6, min: 15000, delivery: 4500, gst: 18, pay: "Full payment in advance", days: 21, note: "No sample sent" },
  { who: "Rajdhani Cartons", price: 8.9, min: 3000, delivery: 0, gst: 18, pay: "Half in advance, half on delivery", days: 6, note: "Sample passed" },
];
/** 10,000 boxes; a supplier's minimum is bought in full. The quotes do not say whether delivery carries GST: both are fair. */
export const quoteTotal = (q: (typeof QUOTES)[number], taxedDelivery = true) => Math.max(10_000, q.min) * q.price * (1 + q.gst / 100) + q.delivery * (taxedDelivery ? 1 + q.gst / 100 : 1);
export const COUNT = [["Anarkali Set", 85, 81, 1850], ["Cotton Kurta", 210, 210, 420], ["Block Print Saree", 64, 52, 900], ["Palazzo Pants", 140, 143, 310], ["Silk Dupatta", 95, 95, 380], ["Linen Shirt", 12, 12, 560], ["Bedsheet King", 72, 65, 780], ["Tote Bag", 230, 228, 90], ["Table Runner", 640, 640, 185]] as const;
export const missingValue = COUNT.reduce((n, [, a, b, c]) => n + Math.max(0, a - b) * c, 0);
export const netValue = COUNT.reduce((n, [, a, b, c]) => n + (a - b) * c, 0);

const CONTRACT = `SUPPLY AGREEMENT between Saanjh Studio (Buyer) and Mehta Fabrics (Supplier)

1. Term. This agreement started on 1 February 2026 and ends on 31 January 2027. It renews by itself for 24 months unless a party gives written notice at least 30 days before the end.
2. Minimum purchase. The Buyer shall buy goods worth at least ₹24,00,000 in each contract year. If it buys less, it pays the Supplier 20% of the shortfall.
3. Prices. The Supplier may change prices at any time by telling the Buyer. The new price applies from the next order.
4. Payment. Invoices are due in 15 days. Late amounts carry interest of 24% a year.
5. Quality. The Buyer must report defects within 48 hours of delivery. After that the goods count as accepted.
6. Exclusivity. The Buyer shall not buy similar fabric from another supplier during the term.
7. Ending early. The Supplier may end this agreement with 15 days' notice. The Buyer may end it only for a serious breach not repaired in 60 days.
8. Disputes. Courts in Surat only.

Purchases by the Buyer from 1 February to 30 November 2026: ₹17,40,000.
`;
const CRITERIA = `Customer support person, what we need (written before anyone applied)
- At least 2 years in customer support
- Good Hindi and English, spoken and written
- Has worked with online orders and returns
- Pay up to ₹28,000 a month
- Can start by 15 January 2027
`;
const CANDIDATES: Array<Array<string | number>> = [
  ["Code", "Years in Support", "Languages", "Online Orders Experience", "Pay Asked", "Can Start", "Other Notes"],
  ["C-01", 1, "Hindi, English", "Yes", 22000, "2027-01-05", "Friendly on the phone"],
  ["C-02", 4, "Hindi", "Yes", 25000, "2027-01-02", "Written test in Hindi only"],
  ["C-03", 3, "Hindi, English", "Yes", 27000, "2027-01-12", "Getting married in March"],
  ["C-04", 6, "Hindi, English, Gujarati", "No", 26000, "2027-01-04", "Worked in a bank call centre"],
  ["C-05", 5, "Hindi, English", "Yes", 35000, "2027-01-10", "Led a team of four"],
  ["C-06", 2, "Hindi, English", "Yes", 26500, "2027-02-20", "Notice period at current job"],
  ["C-07", 2, "Hindi, English", "Yes", 24000, "2027-01-08", "Has a small child, aged 44"],
];
const ACCESS: Array<Array<string | number>> = [
  ["Person", "Role", "System", "Access", "Last Login", "Left Company On"],
  ["P-01", "Owner", "Shop admin", "Full", "2026-12-23", ""], ["P-02", "Accounts", "Billing", "Full", "2026-12-22", ""], ["P-03", "Support", "Shop admin", "Full", "2026-12-23", ""],
  ["P-04", "Marketing", "Meta Ads", "Full", "2026-12-19", "2026-10-31"], ["P-04", "Marketing", "Shop admin", "Full", "2026-11-28", "2026-10-31"], ["P-05", "Packing", "Courier panel", "Orders only", "2026-12-23", ""],
  ["P-06", "Accounts", "Bank portal", "Payments", "2026-08-30", "2026-09-15"], ["P-07", "Warehouse", "Stock sheet", "Edit", "2026-12-21", ""],
];
const BACKUPS: Array<Array<string | number>> = [["Date", "System", "Result", "Size MB"], ...Array.from({ length: 23 }, (_, i) => [`2026-12-${String(i + 1).padStart(2, "0")}`, "Shop database", i < 9 ? "OK" : "FAILED", i < 9 ? 412 + i : 0])];
const HOURS = { Order: 3, Picking: 5, Packing: 9, Handover: 4 };
const DISPATCH: Array<Array<string | number>> = [["Week", "Weekday", "Stage", "Average Hours", "Parcels", "Late Parcels"]];
for (const [w, week] of ["2026-W47", "2026-W48", "2026-W49", "2026-W50"].entries()) for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]) for (const [stage, h] of Object.entries(HOURS)) {
  const slow = stage === "Packing" && day === "Monday";
  DISPATCH.push([week, day, stage, slow ? 27 + w : h + ((w + day.length) % 2), day === "Monday" ? 74 + w : 38 + w, slow ? 31 + w : stage === "Packing" ? 4 : 1]);
}
export const officeFiles = () => [
  { name: "mehta_contract.txt", text: CONTRACT }, { name: "support_job_criteria.txt", text: CRITERIA }, { name: "candidates.csv", text: csv(CANDIDATES) },
  { name: "box_quotes.csv", text: csv([["Supplier", "Price per Box", "Minimum Order Qty", "Delivery Charge", "GST Percent", "Payment Terms", "Delivery Days", "Note"], ...QUOTES.map((q) => [q.who, q.price, q.min, q.delivery, q.gst, q.pay, q.days, q.note])]) },
  { name: "stock_count_20_december.csv", text: csv([["Product", "System Qty", "Counted Qty", "Cost Price"], ...COUNT.map((c) => [...c])]) },
  { name: "system_access.csv", text: csv(ACCESS) }, { name: "backup_log.csv", text: csv(BACKUPS) }, { name: "dispatch_times.csv", text: csv(DISPATCH) },
];
