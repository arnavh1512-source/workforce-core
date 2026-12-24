import { maskContacts, maskLink } from "./contact.ts";
import type { FetchedPage } from "./web.ts";

/**
 * The site audit (Sales batch 3): deterministic checks on the pages fetched
 * from a lead's own website. No model. Every result is passed, failed or
 * unknown, and every passed or failed result carries evidence: the page URL,
 * when it was fetched, and a short quote (contacts masked) or the signal it
 * was read from. "Unknown" is never counted as a failure.
 */
export type CheckId =
  | "https" | "mobile_viewport" | "page_title" | "meta_description" | "online_booking" | "whatsapp_link"
  | "hours_listed" | "prices_listed" | "contact_visible" | "copyright_current" | "structured_data" | "own_ordering";
export type Evidence = { url: string; fetchedAt: string; quote: string };
export type AuditCheck = { id: CheckId; result: "pass" | "fail" | "unknown"; evidence: Evidence[]; note: string };
export type SiteAudit = { pages: Array<{ url: string; fetchedAt: string }>; checks: AuditCheck[]; auditedAt: string; noSite: boolean };

export const CHECK_LABEL: Record<CheckId, string> = {
  https: "Secure (https) website",
  mobile_viewport: "Works on phones (mobile viewport)",
  page_title: "A clear page title",
  meta_description: "A search description",
  online_booking: "Online booking or enquiry form",
  whatsapp_link: "WhatsApp chat link",
  hours_listed: "Opening hours on the site",
  prices_listed: "Prices on the site",
  contact_visible: "Phone or email on the site",
  copyright_current: "Site looks maintained (recent year)",
  structured_data: "Business details for search engines (structured data)",
  own_ordering: "Orders or bookings on its own site, not only through marketplaces",
};

const QUOTE = 120;
function quoteAround(text: string, re: RegExp): string | null {
  const m = re.exec(text);
  if (!m) return null;
  const start = Math.max(0, m.index - 40), end = Math.min(text.length, m.index + m[0].length + 60);
  // A cut can fall inside a number or an email, which the mask would then not know: drop what the cut touches.
  let before = text.slice(start, m.index), after = text.slice(m.index + m[0].length, end);
  if (start > 0) before = before.replace(/^\S*/, "").replace(/^[\p{N}\s()+.-]+/u, "");
  if (end < text.length) after = after.replace(/(?<!\S)\S*$/, "").replace(/(?<![\p{N}\s()+.-])[\p{N}\s()+.-]+$/u, "");
  return maskContacts(`${before}${m[0]}${after}`.replace(/\s+/g, " ").trim()).slice(0, QUOTE);
}
const ev = (p: FetchedPage, quote: string): Evidence => ({ url: p.url, fetchedAt: p.fetchedAt, quote: maskContacts(quote).slice(0, QUOTE) });

const BOOKING_TEXT = /\b(book (an |your )?(appointment|table|now|online)|online booking|make a reservation|reserve (a|your) table|request (an )?appointment|enquiry form)\b/i;
const BOOKING_LINK = /(book|booking|appointment|reserv|enquir|contact-form|calendly|practo\.com|setmore|simplybook)/i;
const HOURS = /\b(open|timings?|hours)\b[^.\n]{0,60}?\b\d{1,2}(:\d{2})?\s*(am|pm)?\s*(-|to|–)\s*\d{1,2}(:\d{2})?\s*(am|pm)?/i;
const PRICE = /(₹|\brs\.?\s?|\binr\s?)\s?\d[\d,]*/i;
const CONTACT = /(\+?\d[\d ()-]{7,}\d|(?<![a-z0-9._%+-])[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+)/i;
const MARKETPLACE = /\b(zomato|swiggy|makemytrip|goibibo|booking\.com|oyo|practo|justdial)\b/i;
const YEAR = /(©|&copy;|copyright)\s*(\d{4})(\s*[-–]\s*(\d{4}))?/i;

/**
 * pages: the lead's own pages, home page first. now: for the "recent year"
 * check. A lead with no fetchable site gets one finding (noSite) and every
 * other check unknown.
 */
export function auditSite(pages: readonly FetchedPage[], now: Date): SiteAudit {
  const auditedAt = now.toISOString();
  const meta = pages.map((p) => ({ url: p.url, fetchedAt: p.fetchedAt }));
  const unknown = (id: CheckId, note: string): AuditCheck => ({ id, result: "unknown", evidence: [], note });
  if (!pages.length) {
    return { pages: [], auditedAt, noSite: true, checks: (Object.keys(CHECK_LABEL) as CheckId[]).map((id) => unknown(id, "no page of the business's own site could be read")) };
  }
  const home = pages[0]!;
  const checks: AuditCheck[] = [];
  const findIn = (re: RegExp): { page: FetchedPage; quote: string } | null => {
    for (const p of pages) {
      const q = quoteAround(p.text, re);
      if (q) return { page: p, quote: q };
    }
    return null;
  };
  const linkIn = (re: RegExp): { page: FetchedPage; link: string } | null => {
    for (const p of pages) {
      const l = p.links.find((x) => re.test(x));
      if (l) return { page: p, link: l };
    }
    return null;
  };

  checks.push({ id: "https", result: home.url.startsWith("https://") ? "pass" : "fail", evidence: [ev(home, `address: ${home.url}`)], note: "" });
  checks.push({ id: "mobile_viewport", result: home.meta.viewport ? "pass" : "fail", evidence: [ev(home, home.meta.viewport ? "meta viewport tag present" : "no meta viewport tag")], note: "" });
  const t = home.title.trim();
  checks.push({ id: "page_title", result: t.length >= 10 && t.length <= 70 ? "pass" : "fail", evidence: [ev(home, t ? `title: ${t}` : "no title")], note: t && (t.length < 10 || t.length > 70) ? "title shorter than 10 or longer than 70 characters" : "" });
  checks.push({ id: "meta_description", result: home.meta.description ? "pass" : "fail", evidence: [ev(home, home.meta.description ? `description: ${home.meta.description}` : "no meta description")], note: "" });

  // A negated phrase ("no online booking") is evidence against, never for.
  const bookText = findIn(new RegExp(`(?<!\\b(no|not|without)\\s)${BOOKING_TEXT.source}`, "i"));
  const bookLink = linkIn(BOOKING_LINK);
  const callOnly = findIn(/\b(call|phone|whatsapp)\b[^.\n]{0,30}\bto book\b|\bno online booking\b/i);
  if (bookText || bookLink) checks.push({ id: "online_booking", result: "pass", evidence: [bookText ? ev(bookText.page, bookText.quote) : ev(bookLink!.page, `link: ${maskLink(bookLink!.link)}`)], note: "" });
  else if (callOnly) checks.push({ id: "online_booking", result: "fail", evidence: [ev(callOnly.page, callOnly.quote)], note: "bookings by phone only" });
  else checks.push({ id: "online_booking", result: "fail", evidence: pages.map((p) => ev(p, "no booking link or form on this page")), note: "" });

  const wa = linkIn(/^(https?:\/\/)?(wa\.me|api\.whatsapp\.com|chat\.whatsapp\.com)\//i);
  checks.push(wa ? { id: "whatsapp_link", result: "pass", evidence: [ev(wa.page, `link: ${maskLink(wa.link)}`)], note: "" } : { id: "whatsapp_link", result: "fail", evidence: pages.map((p) => ev(p, "no WhatsApp link on this page")), note: "" });

  const hours = findIn(HOURS);
  checks.push(hours ? { id: "hours_listed", result: "pass", evidence: [ev(hours.page, hours.quote)], note: "" } : { id: "hours_listed", result: "fail", evidence: pages.map((p) => ev(p, "no opening hours found on this page")), note: "" });
  const price = findIn(PRICE);
  checks.push(price ? { id: "prices_listed", result: "pass", evidence: [ev(price.page, price.quote)], note: "" } : { id: "prices_listed", result: "fail", evidence: pages.map((p) => ev(p, "no prices found on this page")), note: "" });
  const contact = findIn(CONTACT);
  checks.push(contact ? { id: "contact_visible", result: "pass", evidence: [ev(contact.page, contact.quote)], note: "" } : { id: "contact_visible", result: "fail", evidence: pages.map((p) => ev(p, "no phone number or email found on this page")), note: "" });

  const year = findIn(YEAR);
  if (!year) checks.push(unknown("copyright_current", "no copyright year on the pages read"));
  else {
    const m = YEAR.exec(year.quote) ?? YEAR.exec(year.page.text)!;
    const y = Number(m[4] ?? m[2]);
    checks.push({ id: "copyright_current", result: y >= now.getUTCFullYear() - 1 ? "pass" : "fail", evidence: [ev(year.page, year.quote)], note: y < now.getUTCFullYear() - 1 ? `latest year shown is ${y}` : "" });
  }
  const sd = pages.flatMap((p) => p.meta.structuredData.map((x) => ({ p, x })));
  const business = sd.find(({ x }) => /LocalBusiness|Dentist|MedicalClinic|Restaurant|CafeOrCoffeeShop|Hotel|LodgingBusiness|Organization/.test(x));
  checks.push(business ? { id: "structured_data", result: "pass", evidence: [ev(business.p, `structured data type: ${business.x}`)], note: "" } : { id: "structured_data", result: "fail", evidence: [ev(home, "no business structured data")], note: "" });

  const market = findIn(MARKETPLACE);
  if (!market) checks.push(unknown("own_ordering", "no marketplace mentioned"));
  else checks.push({ id: "own_ordering", result: bookText || bookLink ? "pass" : "fail", evidence: [ev(market.page, market.quote)], note: bookText || bookLink ? "" : "orders or bookings only through a marketplace" });

  return { pages: meta, auditedAt, noSite: false, checks };
}
