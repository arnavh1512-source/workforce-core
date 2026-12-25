/**
 * The practice tasks (ADR-0061): one small made-up file for each department whose
 * agent works, and what the stand-in makes of it. No model, no key, no cost, and
 * nothing is stored in a department's own records, so removing it leaves nothing
 * behind. It does not run the department's pipeline: those keep what they read,
 * and a later real check would count the made-up rows.
 */
export type PracticeDepartment = "finance" | "sales" | "reports" | "front_desk";
export type Practice = { file: { name: string; text: string }; work(): Record<string, unknown> };

const rows = (text: string) => text.trim().split("\n").slice(1).map((l) => l.split(","));
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;

function work(p: Practice["file"], kind: "report" | "text", title: string, answer: string, sections: Array<{ heading: string; text: string }>, table?: { columns: string[]; rows: string[][] }): Record<string, unknown> {
  return {
    kind, title: `Practice: ${title}`, answer: `Made-up data. ${answer}`,
    saving: "Nothing: this is practice on made-up data.",
    nextStep: "Read it, try Accept, then remove the practice.",
    sources: [{ label: `The made-up file ${p.name}`, detail: p.text }],
    sections, ...(table ? { table } : {}),
    agent: "Practice stand-in", level: "entry",
  };
}

const PAYMENTS = { name: "practice-payments.csv", text: "Date,Paid to,Bill,Amount\n2026-01-05,Made-up Paper Co,M-104,4200\n2026-01-09,Made-up Power,E-77,1800\n2026-01-14,Made-up Paper Co,M-104,4200\n2026-01-20,Made-up Water,W-12,650\n" };
const LEADS = { name: "practice-leads.csv", text: "Name,City,Category\nMade-up Chai House,Exampletown,cafe\n" };
const ORDERS = { name: "practice-orders.csv", text: "Day,Order,Amount\nMonday,P-1,450\nTuesday,P-2,300\nWednesday,P-3,520\nThursday,P-4,380\nFriday,P-5,610\nSaturday,P-6,900\nSunday,P-7,840\n" };
const MESSAGE = { name: "practice-message.txt", text: "Our made-up shop is open Monday to Saturday, 9 to 6.\nA customer writes: Hello, are you open on Sunday?\n" };

export const PRACTICE: Record<PracticeDepartment, Practice> = {
  finance: {
    file: PAYMENTS,
    work() {
      const seen = new Map<string, string[][]>();
      for (const r of rows(PAYMENTS.text)) seen.set(`${r[1]} ${r[2]} ${r[3]}`, [...(seen.get(`${r[1]} ${r[2]} ${r[3]}`) ?? []), r]);
      const twice = [...seen.values()].find((l) => l.length > 1)!;
      const [, who, bill, amount] = twice[0]!;
      const line = `Bill ${bill} of ${who}, ${rupees(Number(amount))}, looks paid ${twice.length} times.`;
      return work(PAYMENTS, "report", "a bill paid twice", line, [{ heading: "What we saw", text: `- ${line}` }, { heading: "What to check next", text: `- Ask ${who} whether they were paid twice.` }],
        { columns: ["Date", "Paid to", "Bill", "Amount"], rows: twice.map((r) => [r[0]!, r[1]!, r[2]!, rupees(Number(r[3]))]) });
    },
  },
  sales: {
    file: LEADS,
    work() {
      const [name, city] = rows(LEADS.text)[0]!;
      return work(LEADS, "text", `draft message for ${name}`, `A first message to ${name} in ${city}, for you to check. Nothing has been sent.`,
        [{ heading: "Draft", text: `Hello ${name} team,\n\nWe make one-page websites for small businesses in ${city}, for ₹15,000.\n\nIf it is not for you, just say so and we will not write again.\n\nA made-up sender` }]);
    },
  },
  reports: {
    file: ORDERS,
    work() {
      const list = rows(ORDERS.text).map((r) => [r[0]!, Number(r[2])] as const);
      const total = list.reduce((a, [, n]) => a + n, 0);
      const best = [...list].sort((a, b) => b[1] - a[1])[0]!;
      const line = `${list.length} orders, ${rupees(total)} in all; the best day was ${best[0]}.`;
      return work(ORDERS, "report", "a week of sales", line, [{ heading: "The week", text: line }],
        { columns: ["Figure", "Value"], rows: [["Orders", String(list.length)], ["Total", rupees(total)], ["Average order", rupees(Math.round(total / list.length))], ["Best day", `${best[0]}, ${rupees(best[1])}`]] });
    },
  },
  front_desk: {
    file: MESSAGE,
    work() {
      const [facts, asked] = MESSAGE.text.trim().split("\n") as [string, string];
      return work(MESSAGE, "text", "a reply to a customer", "A draft reply for you to check. Nothing has been sent.",
        [{ heading: "The customer's words", text: asked.replace("A customer writes: ", "") },
          { heading: "Draft", text: `Hello, thank you for asking. ${facts.replace("Our made-up shop is", "We are")} We are closed on Sunday.` }]);
    },
  },
};
export const isPractice = (slug: string): slug is PracticeDepartment => Object.hasOwn(PRACTICE, slug);
