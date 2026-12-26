/**
 * What a file is, from its words (ADR-0048). Rules only: each kind of document
 * has a heading and a few signs with a score. The text decides; the name adds
 * very little and is never enough. Nothing in the text is an instruction: it is
 * only matched against these patterns. The text is already masked.
 */
type Sign = [re: RegExp, weight: number, say: string];
type Type = { id: string; label: string; department: string; heading: RegExp; signs: Sign[]; name?: RegExp; missing?: Array<[re: RegExp, say: string]> };

const SIGNATURE: [RegExp, string] = [/signature|signed by|signed for|in witness whereof|authori[sz]ed signatory|हस्ताक्षर|સહી/i, "a signature page"];
const QUOTE = /\bquotation\b|\bquote\b|\bestimate\b|कोटेशन|भाव पत्र|ભાવપત્રક|કોટેશન/i;
const VALID: Sign = [/\bvalid(ity)?\b/i, 1, "a validity date"];

const TYPES: Type[] = [
  { id: "gst_invoice", label: "GST invoice", department: "invoices", heading: /\b(tax |gst |proforma )?invoice\b|इनवॉइस|ઇન્વૉઇસ/i, name: /invoice|bill/i,
    signs: [[/invoice\s*(no\b|number|#)|bill\s*(no\b|number)|बिल नंबर|બિલ નંબર/i, 3, "a bill number"], [/\b(cgst|sgst|igst)\b/i, 3, "a tax line"], [/gstin|\bgst\s*(no\b|number)/i, 2, "a GST number"],
      [/(total|amount)\s*(due|payable)|grand total|कुल|કુલ/i, 2, "a total to pay"], [/bill(ed)?\s*to\b/i, 2, "who is billed"]],
    missing: [[/(gstin|gst\s*(no\b|number|reg)\w*)[\s.:#,-]*[0-9A-Z]{4,}/i, "a GST number"], [/invoice\s*(no\b|number|#)|bill\s*(no\b|number)|बिल नंबर|બિલ નંબર/i, "an invoice number"]] },
  { id: "purchase_order", label: "Purchase order", department: "procurement", heading: /purchase order|खरीद आदेश|क्रय आदेश|ખરીદી? ઓર્ડર/i, name: /\bpo\b|purchase/i,
    signs: [[/\bp\.?o\.?\s*(no\b|number|#)|order\s*(no\b|number)/i, 3, "an order number"], [/please (supply|deliver|dispatch)/i, 3, "a request to supply"],
      [/deliver(y)?\s*(date|by|to)|ship to/i, 3, "a delivery line"], [/\b(vendor|supplier)\b/i, 2, "a supplier"], [/\b(qty|quantity)\b/i, 1, "quantities"]],
    missing: [[/\bp\.?o\.?\s*(no\b|number|#)|order\s*(no\b|number)/i, "an order number"]] },
  { id: "quotation_out", label: "Quotation", department: "sales", heading: QUOTE, name: /quot/i,
    signs: [[/we are pleased to quote|our (best )?(price|quotation|offer)/i, 4, "our own offer"], [/your (enquiry|inquiry)|dear customer/i, 3, "a reply to a customer"], VALID] },
  { id: "quotation_in", label: "Supplier quotation", department: "procurement", heading: QUOTE,
    signs: [[/\b(vendor|supplier)s?\b/i, 3, "a supplier"], [/request for quotation|\brfq\b|quotation (received|comparison)/i, 4, "a request for quotations"], VALID] },
  { id: "bank_statement", label: "Bank statement", department: "finance", heading: /bank statement|statement of account|account statement|बैंक स्टेटमेंट|खाता विवरण|બેંક સ્ટેટમેન્ટ/i, name: /statement/i,
    signs: [[/opening balance/i, 3, "an opening balance"], [/closing balance/i, 3, "a closing balance"], [/\bifsc\b/i, 2, "a branch code"], [/\b(withdrawals?|deposits?|debit|credit)\b/i, 2, "money in and out"]] },
  { id: "expense_claim", label: "Expense claim", department: "finance", heading: /expense (claim|report)|reimbursement/i, name: /expense|claim/i,
    signs: [[/receipts?\b/i, 3, "receipts"], [/claimed by|employee/i, 2, "who claims"], [/travel|taxi|fuel/i, 2, "travel costs"], [/approv/i, 2, "an approval line"]] },
  { id: "payslip", label: "Payslip", department: "hr", heading: /pay\s?slip|salary slip|वेतन पर्ची|પગાર સ્લિપ|સેલરી સ્લિપ/i, name: /pay|salary/i,
    signs: [[/basic (pay|salary)/i, 3, "basic pay"], [/net (pay|salary)/i, 3, "net pay"], [/deductions?\b/i, 2, "deductions"], [/\b(pf|esi|provident fund)\b/i, 2, "fund deductions"]],
    missing: [[/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]*(19|20)\d\d\b|\b(19|20)\d\d-(0[1-9]|1[0-2])\b/i, "the month"]] },
  { id: "cv", label: "CV", department: "hr", heading: /^[ \t#]*(curriculum vitae|resume|cv|बायोडाटा|બાયોડેટા)(?![a-z])/im, name: /\bcv\b|resume/i,
    signs: [[/work experience/i, 3, "work experience"], [/career objective/i, 3, "a career aim"], [/\beducation\b/i, 2, "education"], [/\bskills\b/i, 2, "skills"]] },
  { id: "offer_letter", label: "Offer letter", department: "hr", heading: /offer letter|letter of offer|appointment letter|नियुक्ति पत्र|નિમણૂક પત્ર/i, name: /offer|appoint/i,
    signs: [[/pleased to offer|offer you the (position|post)/i, 4, "an offer of a post"], [/joining/i, 3, "a joining date"], [/\bctc\b|salary/i, 2, "pay"], [/probation/i, 2, "probation"]],
    missing: [[/(date of joining|joining date|join(ing)? (on|by))/i, "a joining date"]] },
  { id: "contract", label: "Contract", department: "legal", heading: /\bagreement\b|\bcontract\b|memorandum of understanding|अनुबंध|करार|કરાર/i, name: /agreement|contract|mou/i,
    signs: [[/\bpart(y|ies)\b/i, 2, "the parties"], [/terminat/i, 2, "how it ends"], [/governing law|jurisdiction|arbitration/i, 3, "which law applies"], [/hereinafter|whereas/i, 3, "contract wording"], [/\bbetween\b/i, 1, "who it is between"]],
    missing: [SIGNATURE] },
  { id: "hr_policy", label: "Staff policy", department: "hr", heading: /(leave|attendance|hr|holiday|dress) policy|code of conduct|छुट्टी नीति|રજા નીતિ/i,
    signs: [[/\b(leave|attendance|holiday)\b/i, 3, "leave or attendance"], [/employees?\b|\bstaff\b/i, 2, "staff"], [/\bpolicy\b|नीति|નીતિ/i, 1, "a policy"], [/effective from/i, 1, "a start date"]] },
  { id: "legal_policy", label: "Compliance policy", department: "legal", heading: /privacy policy|data protection|compliance policy|anti[- ]bribery/i,
    signs: [[/personal data|bribe/i, 3, "what it protects"], [/\bact\b|regulation|complian/i, 2, "the law"], [/consent/i, 2, "consent"]] },
  { id: "it_policy", label: "IT policy", department: "it", heading: /\b(it|information) (security )?policy|acceptable use/i,
    signs: [[/laptops?|devices?/i, 2, "devices"], [/software/i, 2, "software"], [/\bvpn\b|network/i, 2, "the network"]] },
  { id: "asset_list", label: "Device list", department: "it", heading: /asset (list|register)|device (list|register)|hardware list/i, name: /asset|device/i,
    signs: [[/serial\s*(no\b|number)/i, 3, "serial numbers"], [/laptop|printer|router|monitor/i, 3, "computer equipment"]] },
  { id: "price_list", label: "Price list", department: "sales", heading: /price list|rate card|मूल्य सूची|ભાવ યાદી/i, name: /price|rate/i,
    signs: [[/\bmrp\b|unit price|\brate\b/i, 3, "prices"], [/\b(item|product|sku)s?\b/i, 2, "products"]] },
  { id: "stock_count", label: "Stock count", department: "inventory", heading: /stock (count|take|register)|inventory count|स्टॉक गिनती|સ્ટોક ગણતરી/i, name: /stock|inventory/i,
    signs: [[/counted|physical/i, 3, "what was counted"], [/\bsystem\b/i, 2, "the system figure"], [/shelf|warehouse|\bbin\b/i, 2, "where it is kept"], [/variance|\bsku\b/i, 2, "differences"]] },
  { id: "support_tickets", label: "Support tickets", department: "customer_support", heading: /support tickets?|ticket (export|report)|help ?desk/i, name: /ticket/i,
    signs: [[/ticket\s*(id|no\b|number)/i, 3, "ticket numbers"], [/priority/i, 2, "priority"], [/\b(open|closed|resolved)\b/i, 2, "a status"], [/complaint|शिकायत|ફરિયાદ/i, 2, "a complaint"]] },
  { id: "marketing_plan", label: "Marketing plan", department: "marketing", heading: /marketing plan|campaign (plan|calendar)|विपणन योजना|માર્કેટિંગ પ્લાન/i, name: /marketing|campaign/i,
    signs: [[/target audience/i, 3, "who it is for"], [/social media|instagram|\bads?\b/i, 3, "adverts"], [/campaign/i, 1, "a campaign"], [/\bleads?\b|\breach\b|budget/i, 1, "aims"]] },
  { id: "report", label: "Report", department: "reports", heading: /(weekly|monthly|quarterly|annual|daily) (report|summary)|मासिक रिपोर्ट|માસિક રિપોર્ટ/i, name: /report|summary/i,
    signs: [[/highlights/i, 3, "highlights"], [/this (week|month|quarter|year)/i, 3, "a period"], [/\bsummary\b/i, 1, "a summary"], [/\bkpi\b|growth/i, 2, "figures"]] },
  { id: "visitor_log", label: "Visitor log", department: "front_desk", heading: /visitor (log|register)|आगंतुक|મુલાકાતી/i, name: /visitor/i,
    signs: [[/check[- ]?in|in time|out time/i, 3, "arrival times"], [/whom to meet|\bhost\b/i, 3, "who is visited"], [/purpose/i, 2, "the purpose"]] },
  { id: "ops_checklist", label: "Daily checklist", department: "operations", heading: /(opening|closing|daily) checklist|standard operating procedure/i, name: /checklist/i,
    signs: [[/\bshift\b/i, 3, "a shift"], [/cash|float/i, 2, "cash"], [/cleaning|lights/i, 2, "opening and closing jobs"]] },
];

export type Verdict = {
  /** The kind of document found most likely, or null when there is no sign of any. */
  label: string | null;
  /** The likeliest departments, best first, at most two. */
  places: string[];
  sure: boolean;
  missing: string[];
  why: string;
};

const HEAD = 300;

function score(t: Type, text: string, name: string) {
  const inHead = t.heading.test(text.slice(0, HEAD));
  const heading = inHead ? 6 : t.heading.test(text) ? 1 : 0;
  const hit = t.signs.filter(([re]) => re.test(text));
  const content = heading + hit.reduce((n, [, w]) => n + w, 0);
  // The name only breaks ties and helps to choose what to ask.
  return { t, inHead, hit, content, total: content + (t.name?.test(name) ? 2 : 0) };
}

export function classify(name: string, text: string): Verdict {
  const all = TYPES.map((t) => score(t, text, name)).filter((s) => s.total > 0).sort((a, b) => b.total - a.total || Number(b.inHead) - Number(a.inHead));
  const best = all[0];
  if (!best) return { label: null, places: [], sure: false, missing: [], why: "Nothing in it says what kind of file it is." };
  const other = all.find((s) => s.t.department !== best.t.department);
  // Sure: its heading is there, at least one more sign, and nothing else comes close.
  const sure = best.inHead && best.hit.length >= 1 && best.content >= 8 && best.total - (other?.total ?? 0) >= 4;
  const says = best.hit.slice(0, 3).map(([, , say]) => say);
  const why = `It ${best.inHead ? "is headed like" : "has signs of"} a ${best.t.label}${says.length ? `, with ${says.join(", ")}` : ""}.`;
  return {
    label: best.t.label,
    places: [...new Set([best.t.department, ...(other ? [other.t.department] : [])])],
    sure,
    missing: (best.t.missing ?? []).filter(([re]) => !re.test(text)).map(([, say]) => say),
    why,
  };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** The first date written in the text, as YYYY-MM-DD. */
function dateIn(text: string): string | null {
  const iso = /\b(20\d\d)-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/.exec(text);
  const word = /\b(0?[1-9]|[12]\d|3[01]) (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6} (20\d\d)\b/i.exec(text);
  if (iso && (!word || iso.index < word.index)) return iso[0];
  return word ? `${word[3]}-${String(MONTHS.indexOf(word[2]!.toLowerCase()) + 1).padStart(2, "0")}-${word[1]!.padStart(2, "0")}` : null;
}

/** A tidy name that keeps the ending: the kind, then the date in the file, or else the old name. */
export function tidyName(name: string, text: string, label: string | null): string {
  const ending = /\.[^.]*$/.exec(name)?.[0] ?? "";
  const stem = name.slice(0, name.length - ending.length).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069/\\]/g, " ").trim().slice(0, 80) || "file";
  if (!label) return `${stem}${ending}`;
  const rest = dateIn(text) ?? (stem.toLowerCase().startsWith(label.toLowerCase()) ? "" : stem);
  return `${rest ? `${label} - ${rest}` : stem}${ending}`;
}
