/**
 * Ready questions and first files for kinds of business (ADR-0075). Only words. An admin
 * chooses the kind; the department pages and "Try this" then show its questions, chosen by
 * number, so nothing typed by others gets into the box. A test holds every set to
 * DEPARTMENTS: its departments, what each never does, and no invented numbers.
 */
export type FirstFile = { name: string; where: string; department: string };
export type BusinessKind = {
  label: string;
  about: string;
  files: readonly [FirstFile, FirstFile, FirstFile, FirstFile, FirstFile];
  departments: Readonly<Record<string, readonly [string, string, string]>>;
};

const file = (name: string, where: string, department: string): FirstFile => ({ name, where, department });
const BANK = file("Bank statement", "CSV or Excel from your net banking", "finance");

export const BUSINESS_KINDS: Readonly<Record<string, BusinessKind>> = {
  online_shop: {
    label: "Online shop",
    about: "You sell through your own website, a marketplace or social media, and send parcels.",
    files: [
      file("Orders export", "CSV from your shop or marketplace seller panel", "sales"),
      BANK,
      file("Advert spend report", "CSV from Meta or Google ads manager", "marketing"),
      file("Stock list", "Excel or CSV of items and quantities", "inventory"),
      file("Customer complaints and returns", "Export of chats or emails, or your return sheet", "customer_support"),
    ],
    departments: {
      sales: ["Which products sell most, and which have stopped selling?", "Where do most of our orders come from?", "Why did orders change compared with last month?"],
      finance: ["After courier and platform charges, what are we really earning?", "Which payments from the marketplace have not reached our bank?", "Where is our money leaking?"],
      marketing: ["Which adverts are worth their money?", "Plan an offer for the coming festival.", "Draft three posts about our best-selling product."],
      inventory: ["Which items are about to run out?", "Which items are lying unsold?", "What should we order this week?"],
      customer_support: ["Why are customers returning parcels?", "What do customers complain about most?", "Draft a reply to a customer whose parcel is late."],
      reports: ["Make a one-page report of last month's orders.", "Compare this month with last month.", "Which five numbers should I watch every week?"],
    },
  },
  counter_shop: {
    label: "Shop with a counter",
    about: "Customers walk in, and you sell and bill at the counter.",
    files: [
      file("Sales or billing register", "Excel or CSV export from your billing software", "sales"),
      BANK,
      file("Stock list", "Excel or CSV from your billing software, or your stock book typed up", "inventory"),
      file("Supplier bills", "PDF or photos scanned to PDF from your bill file", "procurement"),
      file("Udhaar (credit) list", "Excel list of customers who owe you, from your khata", "invoices"),
    ],
    departments: {
      sales: ["What sells most, and on which days?", "Which items sold less than last month?", "What can we offer to bring customers back?"],
      finance: ["How much did we really earn last month?", "Which expenses have grown?", "Will we have enough cash for the festival stock?"],
      inventory: ["What should we reorder this week?", "Which stock has not moved for a long time?", "Where does the count differ from the records?"],
      invoices: ["Who owes us money, and since when?", "Write a polite reminder for our oldest udhaar.", "Was any bill entered twice?"],
      procurement: ["Which supplier gives us the better rate?", "Which supplier delivers late most often?", "What do we buy every month?"],
      marketing: ["Plan a festival offer for our shop.", "Draft a WhatsApp message about new stock, for us to send.", "Which offer worked better last time?"],
    },
  },
  clinic: {
    label: "Clinic",
    about: "A clinic or small health practice. These are business questions only, never about anyone's health.",
    files: [
      file("Collections register", "Excel or CSV of fees received, without patient details", "finance"),
      BANK,
      file("Appointment counts", "Excel of appointments by day and time, without names or reasons", "operations"),
      file("Clinic timings, services and fees", "A Word or PDF note you write once", "front_desk"),
      file("Purchase bills for supplies", "PDF from your suppliers", "procurement"),
    ],
    departments: {
      finance: ["How much did we collect last month, and what did we spend?", "Which costs have gone up?", "Where is money leaking in the clinic?"],
      operations: ["On which days and hours is the clinic busiest?", "Write the steps for opening the clinic each morning.", "Where does the waiting get stuck at the front?"],
      front_desk: ["Write a reply to someone asking about timings and fees.", "What do callers ask us most?", "Draft a notice that the clinic is closed on a holiday."],
      procurement: ["Which supplier is cheaper for the things we buy often?", "What do we buy every month?", "Which supplier is late most often?"],
      hr: ["Write a job post for a receptionist.", "Make a simple leave record for our staff.", "Write the first-week plan for a new front desk person."],
      invoices: ["Which bills are still pending, and since when?", "Write a polite reminder for the oldest pending bill.", "Was any bill entered twice?"],
    },
  },
  restaurant: {
    label: "Restaurant",
    about: "A restaurant, cafe, sweet shop or cloud kitchen.",
    files: [
      file("Sales by dish or bill", "CSV or Excel from your billing (POS) software", "sales"),
      BANK,
      file("Delivery app payout report", "CSV from your delivery partner's restaurant panel", "finance"),
      file("Kitchen purchases", "Excel of what you bought and at what rate", "procurement"),
      file("Customer reviews and complaints", "Copy of reviews and complaints into a text or Excel file", "customer_support"),
    ],
    departments: {
      sales: ["Which dishes sell most, and which hardly sell?", "Which days and hours bring the most sales?", "What should we add or drop from the menu?"],
      finance: ["After delivery app commission, what do we really earn?", "Which costs have grown faster than sales?", "Will we have enough cash for salaries and rent?"],
      procurement: ["Where are we paying more for the same items?", "Which supplier is late most often?", "What do we buy every week?"],
      inventory: ["What should the kitchen order tomorrow?", "Which items are wasted or left over most?", "Where does the count differ from the records?"],
      customer_support: ["What do customers complain about most?", "Draft a reply to a poor review.", "Which complaints should we fix first?"],
      operations: ["Write the steps for closing the kitchen at night.", "Where do delivery orders get delayed?", "Make a daily hygiene and opening checklist."],
      hr: ["Write a job post for a cook or helper.", "Make a weekly duty roster template.", "Write the first-week plan for a new waiter."],
    },
  },
  workshop: {
    label: "Factory or workshop",
    about: "You make or repair things, to order or for stock.",
    files: [
      file("Sales invoices", "Excel or CSV export from your accounting software", "sales"),
      BANK,
      file("Raw material and stock register", "Excel of material in and out", "inventory"),
      file("Purchase orders and supplier quotes", "PDF or Excel from your suppliers", "procurement"),
      file("Job or production log", "Excel of jobs, dates started and dates delivered", "operations"),
    ],
    departments: {
      operations: ["Which jobs are getting delayed, and at which step?", "Write the steps for checking a finished piece.", "Make a daily machine checklist."],
      inventory: ["Which raw material will run short?", "What stock is lying unused?", "What should we order this week?"],
      procurement: ["Compare these supplier quotes by their full cost.", "Which supplier is late most often?", "What do we buy every month?"],
      finance: ["Which work makes money and which does not?", "How much money is stuck with customers and in stock?", "Where are our costs rising?"],
      invoices: ["Which customers are late in paying?", "Write a polite reminder for the oldest unpaid invoice.", "Was any bill entered twice?"],
      sales: ["Which customers give us the most business?", "Which customers have stopped ordering?", "Write a first message to a likely new customer."],
    },
  },
  wholesaler: {
    label: "Wholesaler or distributor",
    about: "You buy in bulk and supply shops or other businesses, often on credit.",
    files: [
      file("Sales register by party", "Excel or CSV export from your accounting software", "sales"),
      file("Outstanding (receivables) report", "Excel or PDF from your accounting software", "invoices"),
      file("Stock report", "Excel or CSV from your accounting or billing software", "inventory"),
      BANK,
      file("Supplier price lists", "PDF or Excel from your companies and suppliers", "procurement"),
    ],
    departments: {
      invoices: ["Which parties have crossed their credit days?", "Whom should we call first for payment?", "Write a polite payment reminder for a regular party."],
      sales: ["Which parties are buying less than before?", "Which products move fastest, and in which area?", "What offer can we give to slow parties?"],
      inventory: ["What should we reorder this week?", "Which items have not sold?", "Where does the count differ from the records?"],
      finance: ["Which products give the best margin after discounts?", "How much cash will we have next month?", "Where is our money leaking?"],
      procurement: ["Which supplier's rate is better after all charges?", "Which supplier is late most often?", "What do we buy every month?"],
      operations: ["Where do orders get stuck before dispatch?", "Write the steps for loading and dispatch.", "Make a daily godown checklist."],
    },
  },
  services: {
    label: "Services or agency",
    about: "You sell your time and skill: an agency, consultancy, repair or home service.",
    files: [
      file("Invoices raised", "Excel or CSV export from your accounting software", "invoices"),
      BANK,
      file("Leads or enquiry list", "Excel or CSV from your phone, forms or CRM", "sales"),
      file("Client contracts", "PDF or Word copies you signed", "legal"),
      file("Project or job tracker", "Excel of work promised and dates", "operations"),
    ],
    departments: {
      sales: ["Which enquiries should we follow up first?", "Write a first message to our three best leads.", "Why are we losing enquiries?"],
      finance: ["Which clients are worth our time?", "How much cash will we have next month?", "Where are we losing money?"],
      invoices: ["Which clients have not paid, and since when?", "Write a polite reminder for the oldest unpaid invoice.", "Was any bill entered twice?"],
      operations: ["Which work is running late, and why?", "Write the steps for starting a new client.", "Make a checklist before we hand over work."],
      legal: ["What are the key points of this client contract?", "Which agreements end or renew soon?", "What did we promise this client?"],
      hr: ["Write a job post for our next hire.", "Compare these candidates with our criteria.", "Write a first-week plan for a new person."],
    },
  },
  coaching: {
    label: "Coaching or school",
    about: "A coaching class, tuition centre, training institute or school.",
    files: [
      file("Fee collection register", "Excel or CSV of fees due and received", "invoices"),
      BANK,
      file("Admission enquiry list", "Excel from your front desk or forms", "sales"),
      file("Courses, timings and fees", "A Word or PDF note you write once", "front_desk"),
      file("Advertising spend", "Excel of what you spent and where", "marketing"),
    ],
    departments: {
      invoices: ["Which fees are pending, and since when?", "Write a polite fee reminder for parents.", "Was any receipt entered twice?"],
      sales: ["How many enquiries became admissions?", "Which enquiries should we call back first?", "Write a follow-up message for an admission enquiry."],
      marketing: ["Which adverts brought admissions?", "Plan an offer for the new session.", "Draft three posts about our courses."],
      front_desk: ["Write a reply to a parent asking about fees and timings.", "What do parents ask us most?", "Draft a notice about a holiday."],
      finance: ["What did each course earn after teacher costs?", "Which expenses have grown?", "Will we have enough cash in the quiet months?"],
      hr: ["Write a job post for a teacher.", "Compare these candidates with our criteria.", "Make a simple leave record for our staff."],
    },
  },
  real_estate: {
    label: "Real estate",
    about: "A broker, builder's sales office or property manager.",
    files: [
      file("Enquiry and site visit list", "Excel or CSV from your CRM, portals or phone", "sales"),
      file("Property list", "Excel of properties, prices and status", "reports"),
      file("Agreements", "PDF or Word copies of sale, rent and brokerage agreements", "legal"),
      file("Payments and brokerage register", "Excel of amounts due and received", "invoices"),
      file("Advertising spend", "Excel of portal and advert bills", "marketing"),
    ],
    departments: {
      sales: ["Which enquiries should we call first?", "Where do our enquiries drop off after a site visit?", "Write a follow-up message after a site visit."],
      legal: ["What are the key dates in this agreement?", "Which rent agreements end soon?", "What did we promise this owner?"],
      invoices: ["Which brokerage payments are pending, and since when?", "Write a polite reminder for a pending payment.", "Was any amount entered twice?"],
      marketing: ["Which portal brings serious enquiries?", "Draft a property post with only true claims.", "Plan the next month's advertising."],
      reports: ["Make a one-page report of this month's site visits.", "Which properties have had no enquiry?", "Compare this month with last month."],
      finance: ["What did we earn after advert and staff costs?", "How much cash will we have next month?", "Where are we losing money?"],
    },
  },
  other: {
    label: "Other",
    about: "Any other business. These questions fit most.",
    files: [
      file("Sales record", "Excel or CSV export from whatever you bill with", "sales"),
      BANK,
      file("Expense list", "Excel of what you spend each month", "finance"),
      file("List of who owes you", "Excel from your books", "invoices"),
      file("Stock or supplies list", "Excel of items and quantities", "inventory"),
    ],
    departments: {
      finance: ["Where are we losing money?", "Give me this month's profit and loss.", "How much cash will we have next month?"],
      sales: ["What sells most, and to whom?", "Sales fell last month. Why, and what should I do?", "Which customers have stopped buying?"],
      invoices: ["Which payments are pending, and since when?", "Write a polite reminder for the oldest unpaid invoice.", "Was any bill entered twice?"],
      inventory: ["What should we reorder this week?", "Which items are not moving?", "Where does the count differ from the records?"],
      reports: ["Make a one-page report of the last quarter.", "Compare this month with last month.", "What are the five numbers I should watch?"],
    },
  },
};

export type KindId = keyof typeof BUSINESS_KINDS;

/** This kind's questions for a department, or nothing: then the department's general ones are shown. */
export const kindQuestions = (kind: string | null | undefined, department: string): readonly [string, string, string] | undefined =>
  kind && Object.hasOwn(BUSINESS_KINDS, kind) ? (Object.hasOwn(BUSINESS_KINDS[kind]!.departments, department) ? BUSINESS_KINDS[kind]!.departments[department] : undefined) : undefined;
