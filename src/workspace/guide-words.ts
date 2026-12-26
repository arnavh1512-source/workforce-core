/**
 * What the Guide says (ADR-0061): the tour, "Meet your departments" and the Getting
 * started list. Every sentence a person reads there is in this one file, so Hindi
 * and Gujarati can follow. DEPARTMENTS is the one table of what each department's agent
 * looks after: README and the town follow it, and a test holds it to the agents' roles.
 */
export type DepartmentTruth = {
  name: string;
  /** One sentence: what its agent looks after. README says the same. */
  does: string;
  /** Three things a person could ask. "Try this" puts one into Ask for work. */
  examples: readonly [string, string, string];
  never: readonly string[];
};

export const DEPARTMENTS: Readonly<Record<string, DepartmentTruth>> = {
  finance: {
    name: "Finance",
    does: "Money in and out: profit, costs, cash, what is owed, and where money leaks.",
    examples: ["Where are we losing money?", "Give me this month's profit and loss.", "How much cash will we have next month?"],
    never: ["Move or pay money.", "Change your records."],
  },
  sales: {
    name: "Sales",
    does: "What sells, to whom and why; reports, plans, offers and messages to leads.",
    examples: ["Make a report of this month's sales.", "Sales fell last month. Why, and what should I do?", "Write a first message to our three best leads."],
    never: ["Send a message to anyone."],
  },
  reports: {
    name: "Reports",
    does: "Clear reports and tables from any of your files.",
    examples: ["Make a one-page report of the last quarter.", "Compare this month with last month.", "What are the five numbers I should watch?"],
    never: ["Send a report to anyone by itself."],
  },
  front_desk: {
    name: "Front desk",
    does: "Customers' questions, replies and bookings, for you to send.",
    examples: ["Write a reply to this customer's message.", "What do customers ask us most?", "Draft a notice that our office is closed on Friday."],
    never: ["Send anything to a customer.", "Take a booking or a payment."],
  },
  invoices: {
    name: "Invoices",
    does: "What is billed, paid, pending and late, and polite reminders.",
    examples: ["Which payments are pending, and since when?", "Write a polite reminder for the oldest unpaid invoice.", "Was any bill entered twice?"],
    never: ["Send or pay anything."],
  },
  customer_support: {
    name: "Customer support",
    does: "What customers complain about, why, and the reply that puts it right.",
    examples: ["Sort these complaints by urgency.", "What do customers complain about most, and how do we stop it?", "Draft a reply to an unhappy customer."],
    never: ["Promise or pay a refund."],
  },
  hr: {
    name: "HR",
    does: "Hiring, fair screening, first weeks, leave and people's problems.",
    examples: ["Write a job post for a sales engineer.", "Compare these candidates with our criteria.", "Two heads of department do not get along. What should I do?"],
    never: ["Decide who is hired or let go."],
  },
  marketing: {
    name: "Marketing",
    does: "What each advert and channel brings in, and plans, posts and offers with honest claims.",
    examples: ["Which adverts are worth their money?", "Plan a festival offer.", "Draft three posts about our new product."],
    never: ["Publish anything.", "Spend an advert budget."],
  },
  legal: {
    name: "Legal/Compliance",
    does: "The key points, dates and risks in your contracts. Not legal advice.",
    examples: ["What are the key points of this contract?", "Which agreements end or renew soon?", "What did we promise this supplier?"],
    never: ["Give legal advice or sign anything."],
  },
  it: {
    name: "IT",
    does: "Access, backups and systems, and what is unsafe in them.",
    examples: ["Who still has access that should not?", "Did our backups run?", "Make a list of our systems and who owns them."],
    never: ["Change anyone's access."],
  },
  procurement: {
    name: "Procurement",
    does: "Suppliers and quotes compared by their full cost, and when to buy.",
    examples: ["Compare these quotes by their full cost.", "Which supplier is late most often?", "What do we buy every month?"],
    never: ["Order or pay by itself."],
  },
  inventory: {
    name: "Inventory",
    does: "What is in stock, what runs out, what does not move, and what to order.",
    examples: ["What should we reorder this week?", "Which items have not sold?", "Where does the count differ from the records?"],
    never: ["Order stock by itself."],
  },
  operations: {
    name: "Operations",
    does: "How the work flows, where it gets stuck, and the steps and checklists for it.",
    examples: ["Where do our orders get stuck?", "Write the steps for checking a consignment before dispatch.", "Make a daily opening checklist."],
    never: ["Mark a check as done that no one did."],
  },
};
/** Ambrose, on the first page (ADR-0068). */
export const ASK = {
  title: "Ask Ambrose anything about your company",
  button: "Ask Ambrose",
  what: "He goes through all of your files. The answer arrives in Outcome.",
  examples: ["What are the three biggest problems in my business right now?", "Which payments are pending, and who do I call first?", "What should we do next month?"],
} as const;
export const NEEDS = ["Your files: Excel, CSV, PDF, Word or text", "Your company's AI key (an admin adds it)"];
export const BACK = "The finished answer, in Outcome. It arrives there by itself.";

/** What every department has, besides its agent. */
export const EVERY_DEPARTMENT = ["Keeps your files, encrypted, with undo.", "The File Sorter suggests where a dropped file belongs.", "The Courier takes a file or a request to another department."];

export const WORDS = {
  meet: "Meet your departments",
  meetIntro: "Only the departments you may open are here. An admin can add you to more.",
  meetNone: "You are not in a department yet. Ask a company admin to add you.",
  notReal: "A result made without real AI says so.",
  today: "What it does for you",
  todayAny: "Ask it anything in your own words: a report, a reason, a plan, a message, or what to do next. It goes through the files and brings back the finished answer.",
  always: "In every department",
  examples: "Example tasks",
  tryThis: "Try this",
  tryNote: "Fills in Ask for work. Nothing is asked until you press the button there.",
  tried: "An example is filled in below. Change it if you like, then press Ask for work. Nothing has been asked yet.",
  needs: "What it needs",
  back: "What comes back, and where",
  never: "What it will never do",
  practiceHead: "Practise first",
  practiceWhat: "A small made-up file, run by the stand-in. It costs nothing, needs no AI key, is marked Practice and can be removed with one press.",
  practiceFile: "See the made-up file",
  practiceGo: "Do the practice task",
  practiceOpen: "The practice task is in progress or done.",
  practiceSee: "See where it is",
  practiceRemove: "Remove the practice",
  practiceTag: "Practice",
  practiceResult: "Practice on made-up data. Try the buttons: nothing here is real work.",
} as const;

/** One stop of the tour: a title and two sentences. */
export type Words = { title: string; say: readonly [string, string] };
export type StopId = "home" | "departments" | "ask" | "outcome" | "people" | "money" | "stop";
export const TOUR: Record<StopId, Words> = {
  home: { title: "Home, and dropping a file", say: ["Hello, I am Gigi, and this is Home.", "Drop a file in the box below and the File Sorter suggests where it belongs; nothing moves until you say yes."] },
  departments: { title: "Your departments", say: ["Each department has its own files and its own helpers.", "Open one here to see what it can do today and what is only planned."] },
  ask: { title: "Ask for work", say: ["Say what you want done, in your own words.", "Then you can watch it: asked, working, being carried, arrived."] },
  outcome: { title: "Outcome, and deciding", say: ["Finished work arrives here.", "Read it, then accept it, change it or say it is not right; nothing is sent to anyone."] },
  people: { title: "People and rights", say: ["Invite your people here and choose their departments.", "A person sees only their own departments; an admin sees them all."] },
  money: { title: "AI key and money", say: ["The agents use your company's own AI key, which is added here.", "Without a key real work waits, but practice tasks still run."] },
  stop: { title: "The stop button, and Get help", say: ["One press here stops every agent of your company at once.", "If you are stuck, Get help in the list of places sends your message to us."] },
};
/** For someone who is not an admin, the last stop is only Get help. */
export const TOUR_HELP: Words = { title: "Get help", say: ["Stuck, or something looks wrong?", "Write it here; simple questions are answered at once, the rest go to the person who runs the app."] };

export const CARD = {
  name: "Gigi, your guide",
  stop: (n: number, of: number) => `Stop ${n} of ${of}`,
  next: "Next",
  finish: "Finish",
  skip: "Skip",
  waiting: "Your tour is waiting at this stop:",
  goOn: "Go on",
  finished: "That was the tour. You can take it again from the Guide. Now meet your departments.",
  again: "Show me around again",
} as const;

export const CHECKLIST = {
  title: "Getting started",
  done: "done",
  todo: "to do",
  hide: "Hide this list",
  items: {
    people: ["Invite your people", "/people"],
    key: ["Add your AI key", "/ai-key"],
    files: ["Add your files", "/drop"],
    task: ["Ask for your first piece of work (practice counts)", "/meet"],
    decision: ["Decide on your first result", "/outcome"],
  },
} as const;
