/**
 * The practice tasks (ADR-0061, ADR-0090): one small made-up file, as an established company
 * would have it, for each department with a practice task, and what the stand-in makes of it. No model, no key, no cost, and
 * nothing is stored in a department's own records, so removing it leaves nothing
 * behind. It does not run the department's pipeline: those keep what they read,
 * and a later real check would count the made-up rows.
 */
export type PracticeDepartment = "finance" | "sales" | "reports" | "front_desk";
export type Practice = { file: { name: string; text: string }; work(): Record<string, unknown> };

const rows = (text: string) => text.trim().split("\n").slice(1).map((l) => l.split(","));
const rupees = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
/** Every file is read as on this day, so that its answer is the same on every day. */
const AS_ON = "2026-03-31";
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const before = (n: number) => new Date(Date.parse(AS_ON) - n * 86_400_000).toISOString().slice(0, 10);
const csv = (header: string, lines: ReadonlyArray<ReadonlyArray<string | number>>) => `${[header, ...lines.map((l) => l.join(","))].join("\n")}\n`;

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

// Forty open invoices: customer, days past the due date (below zero: not yet due), amount.
const PARTIES = [["Made-up Northline Agencies", "R. Shah"], ["Made-up Kaveri Engineering", "M. Nair"], ["Made-up Sunrise Traders", "R. Shah"], ["Made-up Deccan Projects", "P. Rao"],
  ["Made-up Orbit Supplies", "M. Nair"], ["Made-up Girnar Industries", "P. Rao"], ["Made-up Coastal Fabricators", "R. Shah"], ["Made-up Vindhya Infra", "M. Nair"]] as const;
const OVERDUE = [-20, -12, -5, 0, 4, 9, 15, 22, 28, 33, 41, 47, 52, 58, 63, 70, 78, 85, 96, 121];
const DEBTORS = {
  name: "practice-debtors.csv",
  text: csv("Customer,Salesman,Invoice,Due date,Amount", Array.from({ length: 40 }, (_, i) => {
    const [customer, salesman] = PARTIES[i % PARTIES.length]!;
    return [customer, salesman, `INV-${2001 + i}`, before(OVERDUE[(i * 7) % OVERDUE.length]!), 45_000 + ((i * 37) % 23) * 18_000 + i * i * 100];
  })),
};
const QUOTES = {
  name: "practice-quotations.csv",
  text: csv("Quotation,Customer,Salesman,Value,Last contact,Status", [
    ["QT-301", "Made-up Northline Agencies", "R. Shah", 640000, before(4), "open"],
    ["QT-302", "Made-up Kaveri Engineering", "M. Nair", 1850000, before(26), "open"],
    ["QT-303", "Made-up Sunrise Traders", "R. Shah", 275000, before(31), "open"],
    ["QT-304", "Made-up Deccan Projects", "P. Rao", 2410000, before(8), "open"],
    ["QT-305", "Made-up Orbit Supplies", "M. Nair", 390000, before(19), "won"],
    ["QT-306", "Made-up Girnar Industries", "P. Rao", 1120000, before(17), "open"],
    ["QT-307", "Made-up Coastal Fabricators", "R. Shah", 560000, before(45), "lost"],
    ["QT-308", "Made-up Vindhya Infra", "M. Nair", 930000, before(2), "open"],
    ["QT-309", "Made-up Northline Agencies", "R. Shah", 180000, before(22), "open"],
  ]),
};
/** A quotation is gone quiet after this many days without contact. */
const QUIET_DAYS = 14;
const DISPATCH = {
  name: "practice-dispatch-log.csv",
  text: csv("Order,Customer,Promised,Dispatched,Value", [
    ["SO-501", "Made-up Northline Agencies", "2026-03-04", "2026-03-04", 310000],
    ["SO-502", "Made-up Kaveri Engineering", "2026-03-06", "2026-03-11", 725000],
    ["SO-503", "Made-up Sunrise Traders", "2026-03-09", "2026-03-08", 145000],
    ["SO-504", "Made-up Deccan Projects", "2026-03-11", "2026-03-19", 1280000],
    ["SO-505", "Made-up Orbit Supplies", "2026-03-13", "2026-03-13", 96000],
    ["SO-506", "Made-up Girnar Industries", "2026-03-16", "2026-03-18", 410000],
    ["SO-507", "Made-up Coastal Fabricators", "2026-03-18", "2026-03-17", 530000],
    ["SO-508", "Made-up Vindhya Infra", "2026-03-20", "", 870000],
    ["SO-509", "Made-up Kaveri Engineering", "2026-03-23", "2026-03-23", 215000],
    ["SO-510", "Made-up Northline Agencies", "2026-03-25", "2026-03-24", 188000],
    ["SO-511", "Made-up Deccan Projects", "2026-03-27", "", 640000],
    ["SO-512", "Made-up Sunrise Traders", "2026-04-06", "", 260000],
  ]),
};
const MESSAGE = { name: "practice-message.txt", text: "Our made-up company takes service calls Monday to Saturday, 9 to 6.\nA customer writes: A pump at our site has stopped. Can your engineer come on Sunday?\n" };

export const PRACTICE: Record<PracticeDepartment, Practice> = {
  finance: {
    file: DEBTORS,
    work() {
      const list = rows(DEBTORS.text).map((r) => ({ customer: r[0]!, salesman: r[1]!, late: days(r[3]!, AS_ON), amount: Number(r[4]) }));
      const bands: Array<[string, number, number]> = [["Not yet due", -Infinity, 0], ["1 to 30 days late", 1, 30], ["31 to 60 days late", 31, 60], ["61 to 90 days late", 61, 90], ["More than 90 days late", 91, Infinity]];
      const total = sum(list.map((x) => x.amount));
      const old = list.filter((x) => x.late > 60);
      const by = (key: "customer" | "salesman") => [...new Set(list.map((x) => x[key]))]
        .map((name) => ({ name, all: sum(list.filter((x) => x[key] === name).map((x) => x.amount)), old: sum(old.filter((x) => x[key] === name).map((x) => x.amount)) }))
        .sort((a, b) => b.old - a.old);
      const first = by("customer")[0]!;
      const line = `${list.length} open invoices, ${rupees(total)} in all; ${rupees(sum(old.map((x) => x.amount)))} is more than 60 days late. Follow up ${first.name} first.`;
      return work(DEBTORS, "report", "debtor ageing", line, [
        { heading: "By age, as on 31 March 2026", text: bands.map(([label, from, to]) => `- ${label}: ${rupees(sum(list.filter((x) => x.late >= from && x.late <= to).map((x) => x.amount)))}`).join("\n") },
        { heading: "What to check next", text: `- ${first.name} has ${rupees(first.old)} more than 60 days late. Ask whether any of it is disputed.` }],
        { columns: ["Salesman", "Outstanding", "More than 60 days late"], rows: by("salesman").map((x) => [x.name, rupees(x.all), rupees(x.old)]) });
    },
  },
  sales: {
    file: QUOTES,
    work() {
      const open = rows(QUOTES.text).filter((r) => r[5] === "open").map((r) => ({ id: r[0]!, customer: r[1]!, salesman: r[2]!, value: Number(r[3]), quiet: days(r[4]!, AS_ON) }));
      const quiet = open.filter((x) => x.quiet > QUIET_DAYS).sort((a, b) => b.value - a.value);
      const first = quiet[0]!;
      const line = `As on 31 March 2026, ${open.length} quotations are open, worth ${rupees(sum(open.map((x) => x.value)))}. ${quiet.length} of them, worth ${rupees(sum(quiet.map((x) => x.value)))}, have had no contact for more than ${QUIET_DAYS} days.`;
      return work(QUOTES, "report", "a follow-up plan for open quotations", line, [
        { heading: "Order of follow-up", text: quiet.map((x, i) => `${i + 1}. ${x.id}, ${x.customer}: ${x.salesman}, silent for ${x.quiet} days`).join("\n") },
        { heading: "Draft for the first, for you to send", text: `Hello, this is about our quotation ${first.id}. Is there anything you would like us to change or explain before you decide?\n\nA made-up sender` }],
        { columns: ["Quotation", "Customer", "Value", "Days without contact"], rows: quiet.map((x) => [x.id, x.customer, rupees(x.value), String(x.quiet)]) });
    },
  },
  reports: {
    file: DISPATCH,
    work() {
      const list = rows(DISPATCH.text).map((r) => ({ id: r[0]!, customer: r[1]!, promised: r[2]!, sent: r[3]!, value: Number(r[4]) }));
      const sent = list.filter((x) => x.sent);
      const late = sent.filter((x) => x.sent > x.promised).sort((a, b) => days(b.promised, b.sent) - days(a.promised, a.sent));
      const waiting = list.filter((x) => !x.sent && x.promised < AS_ON);
      const worst = late[0]!;
      const line = `As on 31 March 2026, of ${list.length} orders ${sent.length - late.length} left on time, ${late.length} left late, and ${waiting.length} are past their date and not sent, worth ${rupees(sum(waiting.map((x) => x.value)))}.`;
      return work(DISPATCH, "report", "dispatch delays", line, [
        { heading: "Longest delay", text: `${worst.id} for ${worst.customer} left ${days(worst.promised, worst.sent)} days late.` },
        { heading: "Not yet sent", text: waiting.map((x) => `- ${x.id}, ${x.customer}: promised ${x.promised}`).join("\n") }],
        { columns: ["Figure", "Value"], rows: [["Orders", String(list.length)], ["Left on time", String(sent.length - late.length)], ["Left late", String(late.length)], ["Past date, not sent", String(waiting.length)], ["Value not sent", rupees(sum(waiting.map((x) => x.value)))]] });
    },
  },
  front_desk: {
    file: MESSAGE,
    work() {
      const [facts, asked] = MESSAGE.text.trim().split("\n") as [string, string];
      return work(MESSAGE, "text", "a reply to a customer", "A draft reply for you to check. Nothing has been sent.",
        [{ heading: "The customer's words", text: asked.replace("A customer writes: ", "") },
          { heading: "Draft", text: `Hello, thank you for telling us. ${facts.replace("Our made-up company takes", "We take")} We do not take calls on Sunday. Please tell us the pump's model and your site, so that we can plan the visit.` }]);
    },
  },
};
export const isPractice = (slug: string): slug is PracticeDepartment => Object.hasOwn(PRACTICE, slug);
