import { demoFiles } from "./demo-books.ts";
import type { WorkspaceFiles } from "./files.ts";
import type { WorkspaceStore } from "./store.ts";
import { indiaDay } from "../core/india.ts";

/** The made-up files of the demo company, a manufacturer and distributor. Every name and figure is invented. */
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgaPj/HwAEhAKAR2nRlQAAAABJRU5ErkJggg==", "base64");

/** The books (demo-books.ts) and a few papers around them, as they would lie in each department. */
function samples(): Array<[department: string, name: string, content: string | Buffer]> {
  const day = (n: number) => indiaDay(Date.now() - n * 86_400_000);
  const bank = ["Date,Narration,Withdrawal,Deposit,Balance", ...Array.from({ length: 90 }, (_, i) => {
    const out = i % 30 === 5 ? "2650000.00" : i % 7 === 2 ? "410000.00" : "";
    return `${day(90 - i)},${i % 30 === 5 ? "Salaries and wages" : out ? "Supplier NEFT" : "NEFT from dealers"},${out},${out ? "" : "185000.00"},`;
  })];
  return [
    ...demoFiles().map((f): [string, string, string] => [f.department, f.name, f.text]),
    ["finance", "Bank statement (made up).csv", bank.join("\n")],
    ["customer_support", "Reply templates (made up).md", "# Replies\nThank you for writing to us. We will answer within one working day.\n"],
    ["front_desk", "About us (made up).txt", "Business: Aravali Flow Controls (made up)\nAddress: 14 Made-up Industrial Estate, Ahmedabad\nOpen: mon tue wed thu fri sat 09:00-18:00\nA person answers: 9 to 6"],
    ["front_desk", "Visitor log (made up).csv", "name,time\nDealer visit,10:30\nTransporter,14:00\n"],
    ["marketing", "Logo sample.png", PIXEL],
  ];
}

export async function seedDemoFiles(files: WorkspaceFiles, session: string): Promise<number> {
  const list = samples();
  for (const [department, name, content] of list) await files.add(session, department, name, Buffer.from(content));
  return list.length;
}

/** A few made-up parcels, one or more in each status. Sent and decided by the demo's admin. */
export async function seedDemoParcels(store: WorkspaceStore, files: WorkspaceFiles, session: string): Promise<number> {
  const first = async (department: string) => (await files.list(session, department)).files.at(-1)!.id;
  await store.sendFile(session, await first("sales"), "finance", "Please check the made-up list prices against cost.");
  await store.sendRequest(session, "hr", "sales", "Sales team leave dates for the dealer meet", "A made-up request.");
  await store.acceptParcel(session, await store.sendFile(session, await first("marketing"), "sales", "For the next made-up trade fair."), null);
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
    ["new prices.csv", "Price List (made up)\nitem,unit price,MRP\nGate valve 100 mm,4600,5200\nImpeller set,3200,3600\n"],
    ["scan0042.txt", "TAX INVOICE (made up)\nInvoice No: DEMO-42\nDate: 2026-11-03\nBill To: Konark Engineering (made up)\nGSTIN 24ABCDE1234F1Z5\nCGST 9% 41400 SGST 9% 41400\nGrand Total 542800\n"],
    ["valves.txt", "Quotation (made up)\nGate valves 10 x 4600\nSeal kits 20 x 1850\n"],
    ["bill from printer.txt", "TAX INVOICE (made up)\nInvoice No: P-7\nCGST 45 SGST 45\nTotal payable 590\n"],
    ["gate pass scan.pdf", "%PDF-1.4\n1 0 obj << /Type /Page >> endobj\n% a made-up scanned page with no text\n"],
  ];
  for (const [name, content] of samples) await files.addToInbox(session, "sales", name, Buffer.from(content));
  return samples.length;
}
