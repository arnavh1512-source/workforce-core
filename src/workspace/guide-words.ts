/**
 * What the Guide says (ADR-0061): the tour, "Meet your departments" and the Getting
 * started list. Every sentence a person reads there is in this one file, so Hindi
 * and Gujarati can follow. DEPARTMENTS is the one table of what each department can
 * do today: README and the town follow it, and a test holds it to the real adapters.
 */
export type DepartmentTruth = {
  name: string;
  /**
   * Every department's agent answers any request from the files (ADR-0065). "works": it also has a
   * job of its own that runs the same way each time; "planned": that job is still to come.
   */
  status: "works" | "planned";
  /** One sentence: what the department does (works) or will do (planned). README says the same. */
  does: string;
  today: readonly string[];
  /** Three example tasks. In a department that works, "Try this" puts one into Ask for work. */
  examples: readonly [string, string, string];
  needs: readonly string[];
  back: string;
  never: readonly string[];
  planned: readonly string[];
  /** What a finished piece of work is, where there is one. */
  result?: "report" | "text";
};

const KEY = "Your company's AI key (an admin adds it)";
const planned = (name: string, does: string, examples: DepartmentTruth["examples"], never: readonly string[], will: readonly string[]): DepartmentTruth => ({
  name, status: "planned", does, examples, never, planned: will, today: [],
  needs: ["Your files", KEY],
  back: "The finished answer, in Outcome.",
});

export const DEPARTMENTS: Readonly<Record<string, DepartmentTruth>> = {
  finance: {
    name: "Finance", status: "works", result: "report",
    does: "Checks your business records for money that leaks and writes a short report.",
    today: ["Reads the bank statements, sales, appointments or invoices you choose (CSV, XLSX or PDF).", "Looks for where money leaks, and a second agent tries to prove each finding wrong.", "Writes a short report with the calculation behind each amount."],
    examples: ["Check our chosen files for where money leaks.", "This month's business check-up, please.", "I added newer records: check them again."],
    needs: ["The files to read, chosen by an admin", "Your kind of business (clinic, cafe, hotel or shop)", KEY],
    back: "A report in Outcome. It arrives there by itself when the work is done.",
    never: ["Move or pay money.", "Change your records.", "Give tax or legal advice."],
    planned: ["Running by itself on new records"],
  },
  sales: {
    name: "Sales", status: "works", result: "text",
    does: "Drafts a first message to each lead in your list, for you to check and send.",
    today: ["Reads your lead list, up to 20 leads at a time.", "Writes a draft for each lead from what you wrote about your business, and checks it."],
    examples: ["Draft a first message for each lead in our list.", "I added new leads: draft messages for them.", "Write to our leads about our services."],
    needs: ["Your lead list (a CSV file with Name and City)", "A few lines about you and what you sell, with prices", KEY],
    back: "One draft per lead in Outcome.",
    never: ["Send a message to anyone.", "Draft for a lead on your do-not-contact list."],
    planned: ["Reading a lead's website", "Planning follow-ups"],
  },
  reports: {
    name: "Reports", status: "works", result: "report",
    does: "Makes your shop's weekly numbers from an orders export.",
    today: ["Reads a Shopify orders export (CSV) you choose.", "Works out the numbers of its newest whole week and checks them."],
    examples: ["Make the weekly numbers from our newest export.", "This week's sales figures, please.", "I uploaded a new export: make the numbers again."],
    needs: ["Your shop's orders export (CSV)", KEY],
    back: "A weekly report in Outcome.",
    never: ["Send a report to anyone by itself.", "Change anything in your shop."],
    planned: ["A live connection to your shop", "Monthly reports, alerts and monthly ideas"],
  },
  front_desk: {
    name: "Front desk", status: "works", result: "text",
    does: "Drafts a reply to a customer's message from your own business information.",
    today: ["Drafts a reply to a message you paste into Ask for work.", "Says when a person should answer instead."],
    examples: ["Hello, are you open on Sunday?", "How much is your cheapest service?", "I would like to change my booking to Friday."],
    needs: ["Your business information: address, hours, prices", "The customer's message", KEY],
    back: "A draft reply in Outcome.",
    never: ["Send anything to a customer.", "Book, cancel or take a payment."],
    planned: ["A connected WhatsApp or website chat", "Taking bookings"],
  },
  invoices: planned("Invoices", "Will prepare invoices and chase late payments politely.",
    ["Prepare this month's invoices.", "Write a polite reminder for a late payment.", "List who has not paid yet."],
    ["Send or pay anything without a person's OK."], ["Preparing invoices", "Chasing late payments politely"]),
  customer_support: planned("Customer support", "Will sort requests by urgency and draft an apology and a fix.",
    ["Sort these complaints by urgency.", "Draft a reply to an unhappy customer.", "List what is still open."],
    ["Promise a refund by itself."], ["Sorting requests by urgency", "Drafting an apology and a fix"]),
  hr: planned("HR", "Will write job posts, screen fairly and prepare a new person's first week.",
    ["Write a job post for a shop assistant.", "Prepare the first week for a new person.", "Draft questions for an interview."],
    ["Decide who is hired or let go."], ["Writing job posts", "Screening fairly", "Preparing the first week"]),
  marketing: planned("Marketing", "Will plan offers and check that claims are honest.",
    ["Plan a festival offer.", "Check these claims before we print them.", "Draft three posts about our new service."],
    ["Publish anything without a person's OK."], ["Planning offers with an owner and a result", "Checking that claims are honest"]),
  legal: planned("Legal/Compliance", "Will pull out the key points of a contract and check care of personal data. Not legal advice.",
    ["What are the key points of this contract?", "When does this agreement end?", "Where do we keep customers' personal data?"],
    ["Give legal advice or sign anything."], ["Key points of a contract", "Checking care of personal data"]),
  it: planned("IT", "Will handle access requests, passwords and backup checks.",
    ["Who needs access to our shop account?", "Check that last night's backup ran.", "Make a list of our devices."],
    ["Change anyone's access without a person's OK."], ["Access requests", "Password and backup checks"]),
  procurement: planned("Procurement", "Will compare three quotes and check suppliers.",
    ["Compare these three quotes.", "Check this new supplier.", "List what we buy every month."],
    ["Order or pay by itself."], ["Comparing quotes", "Checking suppliers"]),
  inventory: planned("Inventory", "Will find differences in stock counts and say when to reorder.",
    ["Compare this stock count with last month's.", "What should we reorder?", "Which items have not sold?"],
    ["Order stock by itself."], ["Finding differences in counts", "Saying when to reorder"]),
  operations: planned("Operations", "Will write clear procedures and run daily checklists.",
    ["Write the steps for closing the shop.", "Make a daily opening checklist.", "Turn these notes into a procedure."],
    ["Mark a check as done that no one did."], ["Writing procedures", "Daily checklists"]),
};

/** What every department has, whether an agent works there or not. */
export const EVERY_DEPARTMENT = ["Keeps your files, encrypted, with undo.", "The File Sorter suggests where a dropped file belongs.", "The Courier takes a file or a request to another department."];

export const README_STATE = { works: "Answers any request from your files; also has a job of its own", planned: "Answers any request from your files; jobs of its own are planned" } as const;

export const WORDS = {
  meet: "Meet your departments",
  meetIntro: "Only the departments you may open are here. An admin can add you to more.",
  meetNone: "You are not in a department yet. Ask a company admin to add you.",
  works: "Ask it anything, or start its usual job",
  planned: "Ask it anything",
  notReal: "A result made without real AI says so.",
  today: "What it does for you",
  todayAny: "Ask it anything in your own words: a report, a reason, a plan, a message, or what to do next. It goes through the files and brings back the finished answer.",
  todayUsual: "Its usual job",
  always: "In every department",
  examples: "Example tasks",
  tryThis: "Try this",
  tryNote: "Fills in Ask for work. Nothing is asked until you press the button there.",
  tried: "An example is filled in below. Change it if you like, then press Ask for work. Nothing has been asked yet.",
  needs: "What it needs",
  back: "What comes back, and where",
  never: "What it will never do",
  plannedHead: "Planned, not built yet",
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
    files: ["Choose what an agent works from", "/meet"],
    task: ["Ask for your first piece of work (practice counts)", "/meet"],
    decision: ["Decide on your first result", "/outcome"],
  },
} as const;
