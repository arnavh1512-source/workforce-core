import { parseCsv } from "../../../src/ingest/csv.ts";
import { detectHeaderRow, mapRows, normHeader, suggestColumn, suggestMapping, type MappedRows } from "../../../src/ingest/mapping.ts";
import { normaliseDomain, normaliseEmail, normalisePhone } from "./contact.ts";

/**
 * The owner's own lead list as CSV (Sales batch 2). Uses the shared
 * forgiving importer (src/ingest, ADR-0035): the header row is found even
 * after title lines, columns are suggested and the operator's mapping
 * decides, every lead keeps its file and row, and a bad row is reported on
 * its own. Raw phone numbers and emails are turned into contact keys by the
 * caller and never stored.
 */
export const LEAD_FIELDS = ["name", "category", "city", "website", "phone", "email"] as const;
export type LeadField = (typeof LEAD_FIELDS)[number];
export const LEAD_ROW_CAP = 2_000;
export const CATEGORIES = ["dental_clinic", "clinic", "cafe", "restaurant", "hotel", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

const VARIANTS: Record<string, LeadField> = {
  name: "name", "business name": "name", business: "name", "clinic name": "name", "shop name": "name", company: "name", "firm name": "name",
  category: "category", type: "category", "business type": "category", industry: "category",
  city: "city", town: "city", location: "city",
  website: "website", site: "website", url: "website", web: "website", "web site": "website",
  phone: "phone", mobile: "phone", "phone number": "phone", "mobile number": "phone", contact: "phone", "contact number": "phone", whatsapp: "phone", "mobile no": "phone", "phone no": "phone",
  email: "email", "email id": "email", "e mail": "email", mail: "email", "email address": "email",
};
export const isLeadHeader = (h: string) => suggestColumn(h, { variants: VARIANTS }) !== null;

export function categoryOf(text: string): Category {
  const t = normHeader(text);
  if (/dent/.test(t)) return "dental_clinic";
  if (/clinic|hospital|doctor|physio|skin|eye/.test(t)) return "clinic";
  if (/cafe|coffee|tea|bakery/.test(t)) return "cafe";
  if (/restaurant|dhaba|kitchen|food|thali|biryani/.test(t)) return "restaurant";
  if (/hotel|resort|guest ?house|homestay|inn|lodge/.test(t)) return "hotel";
  return "other";
}

export type LeadRow = { name: string; category: Category; city: string; website: string | null; phone: string | null; email: string | null };
export type LeadPreview = { headerRow: number; headers: string[]; suggested: Array<LeadField | "ignore"> };

/** Step 1: find the header row and suggest a mapping. Nothing is imported. */
export function previewLeads(text: string): LeadPreview | { error: string } {
  const rows = parseCsv(text, { keepBlankRows: true });
  const h = detectHeaderRow(rows, isLeadHeader);
  if (h < 0) return { error: "no header row with at least two known columns (for example Name and Phone) in the first 15 lines" };
  return { headerRow: h, headers: rows[h]!, suggested: suggestMapping(rows[h]!, { variants: VARIANTS }) };
}

/** Step 2: with the operator's mapping, read the rows. defaultCity fills an empty or missing city. */
export function readLeads(text: string, fileName: string, mapping: ReadonlyArray<LeadField | "ignore">, opts: { defaultCity?: string; defaultCategory?: Category; rowCap?: number } = {}): MappedRows<LeadRow> {
  const rows = parseCsv(text, { keepBlankRows: true });
  const h = detectHeaderRow(rows, isLeadHeader);
  if (h < 0) throw new Error("no header row found");
  if (!mapping.includes("name")) throw new Error("a column must be mapped to the business name");
  return mapRows<LeadField, LeadRow>(rows, h, mapping, (c) => {
    const name = (c.name ?? "").replace(/\s+/g, " ").trim();
    if (!name) return { error: "the business name is empty", column: "name" };
    if (name.length > 200) return { error: "the business name is over 200 characters", column: "name" };
    const city = (c.city ?? "").trim() || opts.defaultCity || "";
    if (!city) return { error: "the city is empty", column: "city" };
    let phone: string | null = null;
    if (c.phone) {
      phone = normalisePhone(c.phone);
      if (!phone) return { error: "is not a phone number", column: "phone" };
    }
    let email: string | null = null;
    if (c.email) {
      email = normaliseEmail(c.email);
      if (!email) return { error: "is not an email address", column: "email" };
    }
    let website: string | null = null;
    if (c.website) {
      website = normaliseDomain(c.website);
      if (!website) return { error: "is not a website address", column: "website" };
    }
    const category = c.category ? categoryOf(c.category) : (opts.defaultCategory ?? "other");
    return { ok: { name, category, city: city.slice(0, 100), website, phone, email } };
  }, { file: fileName, rowCap: opts.rowCap ?? LEAD_ROW_CAP });
}
