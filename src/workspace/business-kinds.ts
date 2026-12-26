/**
 * Ready questions and first files for kinds of business (ADR-0075, ADR-0090). Only words. An
 * admin chooses the kind; the department pages and "Try this" then show its questions, chosen by
 * number, so nothing typed by others gets into the box. A test holds every set to
 * DEPARTMENTS: its departments, what each never does, and no invented numbers.
 * The kinds are those of established companies (decision 57).
 */
export type FirstFile = { name: string; where: string; department: string };
export type BusinessKind = {
  label: string;
  about: string;
  files: readonly [FirstFile, FirstFile, FirstFile, FirstFile, FirstFile];
  departments: Readonly<Record<string, readonly [string, string, string]>>;
};

const file = (name: string, where: string, department: string): FirstFile => ({ name, where, department });
// Where the files are found in Tally Prime; other software has a report of the same name.
const RECEIVABLES = file("Outstanding receivables, party by party", "Excel from Tally: Display More Reports, Statements of Accounts, Outstandings, Receivables; or your ERP's customer ageing report", "invoices");
const SALES_REGISTER = file("Sales register", "Excel from Tally: Display More Reports, Account Books, Sales Register; or the sales register from your ERP", "sales");
const PURCHASES = file("Purchase register", "Excel from Tally: Display More Reports, Account Books, Purchase Register; or the purchase register from your ERP", "procurement");
const STOCK = file("Stock summary with values", "Excel from Tally: Stock Summary; or the stock valuation report from your ERP", "inventory");
const BANK = file("Bank statements", "CSV or Excel from your corporate net banking, every account you use", "finance");

export const BUSINESS_KINDS: Readonly<Record<string, BusinessKind>> = {
  manufacturing: {
    label: "Manufacturing",
    about: "You make products in your own plant or through job work, and sell them to dealers or other companies.",
    files: [
      RECEIVABLES, SALES_REGISTER, PURCHASES, STOCK,
      file("Production and dispatch log", "Excel from your plant or dispatch office: order, promised date and dispatch date", "operations"),
    ],
    departments: {
      finance: ["What is our margin by product line, after scheme and freight?", "How much money is stuck in receivables and stock, and is it growing?", "Where does our purchase register differ from the GST portal statement?"],
      sales: ["Which dealers are buying less than last quarter, and in which products?", "How does the open order book compare with what the plant can make?", "Which quotations are still open, and which should we follow up first?"],
      invoices: ["Show the debtor ageing by salesman.", "Which customers have crossed their credit days, and by how much?", "Which credit notes did we raise, and for what reasons?"],
      procurement: ["Which suppliers have raised prices or stretched lead times?", "Which material did we buy from only one supplier?", "Compare the latest supplier quotes by full landed cost."],
      inventory: ["What is the value of dead stock, and where is it lying?", "Which raw material will run short against open orders?", "Where does the physical count differ from the books?"],
      operations: ["Which orders are late for dispatch, and why?", "Which line or step holds up the most orders?", "Make a daily dispatch checklist for the plant."],
      hr: ["How does attrition compare by team and shift?", "Write a job post for a production supervisor.", "Write the first-week plan for a new plant operator."],
    },
  },
  distribution: {
    label: "Distribution and wholesale",
    about: "You buy in bulk from companies and supply dealers, retailers or institutions, mostly on credit.",
    files: [
      SALES_REGISTER, RECEIVABLES, STOCK, PURCHASES,
      file("Dispatch and delivery log", "Excel or CSV from your godown or transport desk, with dates", "operations"),
    ],
    departments: {
      finance: ["Which brands and products earn the best margin after all discounts?", "Which supplier schemes and rebates are still not credited to us?", "How much working capital is tied up, and where?"],
      invoices: ["Which parties are over their credit limit or credit days?", "Whom should the collection team call first this week, and why?", "Show the debtor ageing by salesman and area."],
      sales: ["Which parties have reduced their purchases, and in which brands?", "How is each salesman doing on sales and collections together?", "Draft a reply to a dealer who is asking for a better rate."],
      inventory: ["What is the value of stock that has not moved, by brand?", "What is close to expiry or becoming old stock?", "What should we reorder, from the sales pace and lead times?"],
      procurement: ["Where has a supplier's rate drifted up over the year?", "Which supplier delivers short or late most often?", "Which purchase bills do not match what we received?"],
      operations: ["Where do orders wait before dispatch?", "Which routes or transporters cause the most delays?", "Write the steps for checking a consignment before it leaves."],
      marketing: ["Plan a scheme for slow dealers, with what it would cost.", "Which earlier scheme brought repeat orders?", "Draft a note on new products for our sales team."],
    },
  },
  consumer_brand: {
    label: "Consumer brand",
    about: "You sell your own brand through your website, marketplaces and stores.",
    files: [
      file("Orders from your website and marketplaces", "CSV from your store's admin and each marketplace's seller panel", "sales"),
      file("Settlement reports", "CSV from each marketplace and payment gateway", "finance"),
      file("Advertising spend", "CSV from Meta, Google and marketplace ad accounts", "marketing"),
      STOCK,
      file("Returns and complaints", "Export from your helpdesk, or your returns sheet", "customer_support"),
    ],
    departments: {
      sales: ["Which products and channels grew, and which fell?", "How do our stores compare on sales by day and product?", "Which cities or regions should we push next?"],
      finance: ["What is left per order on each channel after commission, freight and returns?", "Which marketplace or gateway money has not reached our bank?", "Where have costs grown faster than sales?"],
      marketing: ["Which adverts paid for themselves, after returns?", "Plan the coming sale season, with stock and discount.", "Draft three posts about our best-selling range."],
      inventory: ["Which products will run out before the next supply arrives?", "What is the value of slow stock, by size and colour?", "Where does marketplace stock differ from our records?"],
      customer_support: ["What are the main reasons for returns, by product?", "Which complaints are rising this month?", "Draft a reply to a customer whose order is late."],
      operations: ["Where do orders get delayed between order and delivery?", "Which courier has the most failed deliveries?", "Write the steps for checking a return when it arrives."],
    },
  },
  export_import: {
    label: "Exports and imports",
    about: "You ship goods abroad or bring them in, with foreign buyers or suppliers, shipping documents and foreign currency.",
    files: [
      file("Export or import invoices and orders", "Excel from your ERP or accounting software, with currency and dates", "sales"),
      file("Shipment tracker", "Excel your team or your forwarder keeps: booking, sailing and arrival dates", "operations"),
      file("Foreign receivables and payments", "Bank realisation and remittance statements, or your own tracker", "finance"),
      PURCHASES,
      file("Buyer and supplier contracts", "PDF or Word copies of purchase orders, agreements and credit terms", "legal"),
    ],
    departments: {
      sales: ["Which buyers are ordering less, and for which products?", "What is the value of confirmed orders not yet shipped?", "Draft a reply to a buyer asking for a revised price."],
      finance: ["What did each shipment earn after freight, duty and exchange difference?", "Which export proceeds are still to be received, and how old are they?", "Which incentive or refund claims are pending in our records?"],
      invoices: ["Which foreign buyers are past their due date?", "Write a polite reminder to an overseas buyer for an unpaid invoice.", "Was any supplier invoice entered twice?"],
      procurement: ["Compare supplier offers by full landed cost.", "How have lead times and prices drifted by supplier?", "Which purchases depend on a single country or supplier?"],
      operations: ["Which shipments are late against the promised date?", "Which documents are most often missing before shipping?", "Make a checklist for a shipment before it leaves."],
      legal: ["What are the delivery terms and penalties in this buyer contract?", "Which agreements and credit terms end soon?", "What did we promise this buyer on quality and claims?"],
    },
  },
  it_services: {
    label: "IT and professional services",
    about: "You sell the work of your people: software, consulting, engineering, accounting or other professional services.",
    files: [
      file("Invoices raised and their status", "Excel from your accounting software, with client and due date", "invoices"),
      file("Timesheets or project tracker", "Excel or CSV export of hours or work by project and person", "operations"),
      file("Pipeline of proposals", "Excel or CSV from your CRM, with value and stage", "sales"),
      file("Client contracts and statements of work", "PDF or Word copies as signed", "legal"),
      file("Headcount and exits list", "Excel from your HR system, with team, joining and leaving dates", "hr"),
    ],
    departments: {
      sales: ["Which proposals are likely to close this quarter?", "Which proposals have had no reply, and who should follow up?", "Why did we lose the last few proposals?"],
      finance: ["What is the margin by client and by project?", "How much cash will we have after salaries in each of the next months?", "How much work is done but not yet billed?"],
      invoices: ["Which clients are overdue, and since when?", "Write a polite reminder to a client's accounts team.", "Which invoices are held for a missing purchase order or approval?"],
      operations: ["Which projects are running over their planned effort?", "Who is free in the coming weeks, and who is overloaded?", "Write the steps for starting a new client project."],
      legal: ["Which contracts renew or end soon, and what notice do they need?", "Which penalty or service level clauses apply to us?", "What did we promise this client on scope and response time?"],
      hr: ["What is attrition by team, and at what stage do people leave?", "Compare these candidates with our written criteria.", "Write the first-week plan for a new engineer."],
      it: ["Who still has access to client systems after leaving?", "Which laptops and licences are unused?", "Did the backups of our project files run?"],
    },
  },
  construction: {
    label: "Construction and real estate developer",
    about: "You build or develop projects, buy material and contract labour, and bill by stage or sell units.",
    files: [
      file("Project budget and actual cost", "Excel from your project or accounts team, by project and cost head", "finance"),
      file("Customer or client billing and collections", "Excel from your accounting software or CRM, by unit or running bill", "invoices"),
      PURCHASES,
      file("Site progress report", "The weekly Excel or Word report from each site", "operations"),
      file("Contracts and agreements", "PDF or Word copies of work orders, contractor and buyer agreements", "legal"),
    ],
    departments: {
      finance: ["Which projects are over budget, and on which cost heads?", "How much cash does each project need in the coming months?", "Which contractor bills do not agree with the work order?"],
      sales: ["Which enquiries and site visits should we follow up first?", "Which unsold units have had the least interest?", "Write a follow-up message after a site visit."],
      invoices: ["Which buyers or clients are late on stage payments?", "Write a polite reminder for a pending stage payment.", "How much retention money is still to be released to us?"],
      procurement: ["How have steel, cement and other material rates moved across suppliers?", "Which material deliveries delayed a site?", "Compare these contractor quotes on the same scope."],
      inventory: ["Where is site material lying unused?", "Which site is consuming more material than planned?", "Where does the site stock differ from the records?"],
      operations: ["Which activities are behind the planned programme?", "Make a daily site progress and safety checklist.", "Which approvals or drawings is each site waiting for?"],
      legal: ["Which agreements and work orders end or renew soon?", "What are the delay penalties in this contract?", "What did we promise buyers on possession and finish?"],
    },
  },
  logistics: {
    label: "Logistics and transport",
    about: "You move and store goods for others, with your own or hired vehicles and warehouses.",
    files: [
      file("Trip or consignment log", "Excel or CSV from your transport system: trip, route, dates and delivery status", "operations"),
      file("Customer billing and outstanding", "Excel from your accounting software or ERP", "invoices"),
      file("Vehicle cost sheet", "Excel of fuel, tolls, repairs and hire by vehicle", "finance"),
      file("Hired vehicle and vendor rates", "PDF or Excel of rate contracts with vendors", "procurement"),
      file("Customer complaints and damage claims", "Export of emails or your claims register", "customer_support"),
    ],
    departments: {
      operations: ["Which routes and drivers have the most late deliveries?", "Which vehicles stand idle most, and why?", "Make a checklist for a vehicle before it leaves."],
      finance: ["Which routes and customers make money after all trip costs?", "Where have fuel and repair costs grown?", "How much is billed but still not collected, and for how long?"],
      invoices: ["Which trips are delivered but not yet billed?", "Which customers hold payment for missing proof of delivery?", "Write a polite reminder to a customer for overdue freight."],
      customer_support: ["What do customers complain about most, by route?", "Which damage claims are open, and since when?", "Draft a reply to a customer about a delayed consignment."],
      procurement: ["Which vendor is cheaper on each lane, after delays?", "Which rate contracts end soon?", "What are we buying outside agreed rates?"],
      sales: ["Which customers are giving us fewer loads than before?", "Which lanes have room for more business?", "Write a first message to a likely new shipper."],
      hr: ["How does attrition compare between drivers, loaders and office staff?", "Write a job post for a branch manager.", "Which staff documents on our list are due to expire?"],
    },
  },
  pharma_supply: {
    label: "Pharma and healthcare supply",
    about: "You make or distribute pharma, devices or hospital supplies. These are business questions only, never about anyone's health.",
    files: [
      SALES_REGISTER, RECEIVABLES,
      file("Stock with batch and expiry", "Excel from your billing or ERP software: batch, expiry, quantity and value", "inventory"),
      PURCHASES,
      file("Order and dispatch log", "Excel or CSV of orders with promised and dispatch dates", "operations"),
    ],
    departments: {
      sales: ["Which stockists and institutions are buying less than before?", "Which products and territories are growing or slipping?", "Which tenders or rate contracts are due soon?"],
      inventory: ["What is the value of stock close to expiry, by product and batch?", "Which items are likely to be short against current orders?", "Which stock has not moved, and where is it?"],
      procurement: ["Where have supplier prices or lead times drifted?", "Which purchases depend on a single supplier?", "Which supplier bills do not match the goods received?"],
      invoices: ["Show the debtor ageing by territory and salesman.", "Which institutions are late, and what is holding each payment?", "What are the credit notes for expiry and damage, by stockist?"],
      finance: ["Which product lines give the best margin after schemes?", "How much money is locked in stock and receivables?", "Where does our purchase register differ from the GST portal statement?"],
      operations: ["Which orders missed their dispatch date, and why?", "Make a dispatch checklist for temperature-controlled goods.", "Where do returns pile up before they are settled?"],
    },
  },
  education: {
    label: "Education group",
    about: "You run schools, colleges or training centres, often more than one campus.",
    files: [
      file("Fee ledger, due and received", "Excel from your school or ERP software, by campus and class", "invoices"),
      file("Admission enquiries", "Excel or CSV from your front desk, website or CRM", "sales"),
      file("Budget and expense by campus", "Excel from your accounts team", "finance"),
      file("Staff list with joining and leaving dates", "Excel from your HR system, without private notes", "hr"),
      file("Purchases by campus", "Excel or PDF from your purchase or accounts team", "procurement"),
    ],
    departments: {
      invoices: ["Which fees are overdue, by campus and class?", "Write a polite fee reminder for parents.", "Which concessions were given, and on whose approval?"],
      sales: ["How many enquiries became admissions at each campus?", "Which enquiries should be called back first?", "Where do families drop off between enquiry and admission?"],
      marketing: ["Which adverts and events brought admissions?", "Plan the next admission season campaign.", "Draft three posts about our campuses and courses."],
      finance: ["What does each campus earn after salaries and running costs?", "Which expenses have grown faster than fee income?", "Will cash cover salaries in the months with few fee receipts?"],
      hr: ["What is staff attrition by campus and subject?", "Write a job post for a teacher or coordinator.", "Write the first-week plan for a new staff member."],
      front_desk: ["Write a reply to a parent asking about fees and admission.", "What do parents ask us most?", "Draft a notice about a holiday or a change in timings."],
      procurement: ["Which campus pays more for the same items?", "Which vendor contracts renew soon?", "What do we buy every term, and from whom?"],
    },
  },
  other: {
    label: "Other",
    about: "Any other established business. These questions fit most.",
    files: [
      RECEIVABLES, SALES_REGISTER, BANK,
      file("Expense report by head", "Excel from your accounting software, month by month", "finance"),
      PURCHASES,
    ],
    departments: {
      finance: ["Where are we losing money?", "Give me the profit and loss month by month.", "How much cash will we have over the next months?"],
      sales: ["Which customers and products bring most of our sales and margin?", "Sales fell last quarter. Why, and what should we do?", "Which customers have stopped buying?"],
      invoices: ["Show the debtor ageing and whom to follow up first.", "Which payments are pending, and since when?", "Was any bill entered twice?"],
      procurement: ["Where has a supplier's price drifted up?", "Which supplier is late most often?", "Which contracts renew soon, and on what terms?"],
      reports: ["Make a one-page report of the last quarter for management.", "Compare this quarter with the same quarter last year.", "What are the five numbers management should watch?"],
    },
  },
};

export type KindId = keyof typeof BUSINESS_KINDS;

/**
 * Kinds offered before decision 57. A company may still have one stored: it keeps its name,
 * is not offered again, and its departments show their general questions.
 */
export const RETIRED_KINDS: Readonly<Record<string, string>> = {
  online_shop: "Online shop", counter_shop: "Shop with a counter", clinic: "Clinic", restaurant: "Restaurant", workshop: "Factory or workshop",
  wholesaler: "Wholesaler or distributor", services: "Services or agency", coaching: "Coaching or school", real_estate: "Real estate",
};

/** This kind's questions for a department, or nothing: then the department's general ones are shown. */
export const kindQuestions = (kind: string | null | undefined, department: string): readonly [string, string, string] | undefined =>
  kind && Object.hasOwn(BUSINESS_KINDS, kind) ? (Object.hasOwn(BUSINESS_KINDS[kind]!.departments, department) ? BUSINESS_KINDS[kind]!.departments[department] : undefined) : undefined;
