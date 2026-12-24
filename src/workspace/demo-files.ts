import type { WorkspaceFiles } from "./files.ts";
import type { WorkspaceStore } from "./store.ts";

/** A few made-up files for each department of a demo company. Every name and figure is invented. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaPj/HwAEhAKAR2nRlQAAAABJRU5ErkJggg==", "base64");

const SAMPLES: Record<string, Array<[name: string, content: string | Buffer]>> = {
  hr: [["Holiday calendar.csv", "date,holiday\n2027-01-26,Republic Day\n2027-03-22,Holi\n"], ["Welcome note.md", "# Welcome\nThis is a made-up note for new joiners.\n"]],
  finance: [["Budget draft.csv", "head,amount\nRent,40000\nTravel,12000\n"], ["Month end steps.txt", "1. Match the bank statement.\n2. Close the books.\n"]],
  sales: [["Price list.csv", "item,price\nStarter pack,999\nTeam pack,4999\n"], ["Call notes.txt", "Made-up call: the customer asked for a quote by Friday.\n"]],
  customer_support: [["Reply templates.md", "# Replies\nThank you for writing to us. We will answer within a day.\n"]],
  legal: [["Contract checklist.txt", "Parties, term, payment, ending, signatures.\n"]],
  it: [["Device list.csv", "device,holder\nLaptop 1,Demo person\n"]],
  procurement: [["Vendor shortlist.csv", "vendor,item\nExample Supplies,Paper\n"]],
  marketing: [["Campaign ideas.md", "# Ideas\n- Festival offer\n- Customer stories\n"], ["Logo sample.png", PIXEL]],
  invoices: [["Invoice register.csv", "number,amount\nDEMO-001,1500\n"]],
  reports: [["Weekly summary.txt", "A made-up summary of the week.\n"]],
  front_desk: [["Visitor log.csv", "name,time\nDemo visitor,10:30\n"]],
  inventory: [["Stock count.csv", "item,shelf,system\nDemo soap,18,20\nDemo towel,40,40\n"]],
  operations: [["Opening checklist.txt", "Lights on. Card machine tested. Float counted. (Made-up demo text.)\n"]],
};

export async function seedDemoFiles(files: WorkspaceFiles, session: string): Promise<number> {
  let added = 0;
  for (const [department, list] of Object.entries(SAMPLES)) {
    for (const [name, content] of list) {
      await files.add(session, department, name, Buffer.from(content));
      added++;
    }
  }
  return added;
}

/** A few made-up parcels, one or more in each status. Sent and decided by the demo's admin. */
export async function seedDemoParcels(store: WorkspaceStore, files: WorkspaceFiles, session: string): Promise<number> {
  const first = async (department: string) => (await files.list(session, department)).files.at(-1)!.id;
  await store.sendFile(session, await first("sales"), "finance", "Please check the made-up prices.");
  await store.sendRequest(session, "hr", "sales", "Sales team holiday dates", "A made-up request.");
  await store.acceptParcel(session, await store.sendFile(session, await first("marketing"), "sales", "For the next made-up campaign."), null);
  await store.acceptParcel(session, await store.sendRequest(session, "finance", "it", "A second screen", ""), "Ordered. (Made up.)");
  await store.returnParcel(session, await store.sendFile(session, await first("procurement"), "finance", ""), "This is last year's list (made up).");
  await store.withdrawParcel(session, await store.sendRequest(session, "front_desk", "it", "Printer is offline", "Fixed itself (made up)."));
  return 6;
}

/**
 * Made-up files for the File Sorter, dropped into the Sales Inbox: one it is sure
 * of, one for another department, one it is unsure of, one with something missing
 * and one it cannot read.
 */
export async function seedDemoInbox(files: WorkspaceFiles, session: string): Promise<number> {
  const samples: Array<[string, string]> = [
    ["new prices.csv", "Price List (made up)\nitem,unit price,MRP\nStarter pack,999,1199\nTeam pack,4999,5499\n"],
    ["scan0042.txt", "TAX INVOICE (made up)\nInvoice No: DEMO-42\nDate: 2026-11-03\nBill To: Demo Traders\nGSTIN 24ABCDE1234F1Z5\nCGST 9% 90 SGST 9% 90\nGrand Total 1180\n"],
    ["chairs.txt", "Quotation (made up)\nChairs 10 x 900\nTables 2 x 2500\n"],
    ["bill from printer.txt", "TAX INVOICE (made up)\nInvoice No: P-7\nCGST 45 SGST 45\nTotal payable 590\n"],
    ["shop photo scan.pdf", "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n% a made-up scanned page with no text\n"],
  ];
  for (const [name, content] of samples) await files.addToInbox(session, "sales", name, Buffer.from(content));
  return samples.length;
}

/** What the four department agents work from in the demo: all made up. */
export async function seedDemoAgents(store: WorkspaceStore, files: WorkspaceFiles, session: string): Promise<void> {
  const add = (department: string, name: string, content: string) => files.add(session, department, name, Buffer.from(content));
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
  const bank = ["Date,Narration,Withdrawal,Deposit,Balance", ...Array.from({ length: 90 }, (_, i) => `${day(90 - i)},${i % 30 === 5 ? "Rent" : "Card sales"},${i % 30 === 5 ? "40000.00" : ""},${i % 30 === 5 ? "" : "3000.00"},`)];
  await store.runnerSetupSet(session, "finance", [await add("finance", "demo bank statement.csv", bank.join("\n"))], "", "cafe");
  const orders = ["Name,Created at,Total,Subtotal,Discount Amount,Payment Method,Financial Status,Lineitem name,Lineitem quantity,Lineitem price",
    ...Array.from({ length: 21 }, (_, i) => `#${1001 + i},${day(21 - i)} 12:00:00 +0530,${500 + i}.00,${500 + i}.00,0.00,Razorpay,paid,Made-up tea,1,${500 + i}.00`)];
  await store.runnerSetupSet(session, "reports", [await add("reports", "demo orders export.csv", orders.join("\n"))], "", "");
  const leads = "Name,City,Category\nMade-up Smile Clinic,Ahmedabad,clinic\nMade-up Chai Corner,Ahmedabad,cafe\n";
  await store.runnerSetupSet(session, "sales", [await add("sales", "demo lead list.csv", leads)],
    "Name: Asha\nBusiness: Asha Web Studio\nCity: Ahmedabad\nService: a one-page website for your business | 15000", "");
  await store.runnerSetupSet(session, "front_desk", [],
    "Business: Made-up Chai Corner\nKind: cafe\nAddress: 1 Made-up Road, Ahmedabad\nOpen: mon tue wed thu fri sat 09:00-18:00\nService: Masala chai | 40\nA person answers: 10 to 6\nEmergency: call 112", "");
}
