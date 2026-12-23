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
