import { CHECK_LABEL, type CheckId, type SiteAudit } from "./audit.ts";
import type { Category } from "./import.ts";

/**
 * The lead score (Sales batch 3): deterministic, 0 to 100, from the audit
 * and the lead's own fields. Two parts:
 *  - fit: is this the kind of business the owner sells to, in the city they serve?
 *  - need: each failed audit check the owner's service can fix adds points.
 * Every point comes with its reason and the evidence it rests on (a check id
 * with its page and quote, or a lead field). Unknown checks add nothing and
 * are listed, so a thin audit gives a low, honest score, never a guessed one.
 * The weights are the owner's settings, not facts about the business.
 */
export type ScoreConfig = {
  categories: Partial<Record<Category, number>>;
  cities: string[];
  cityPoints: number;
  noSitePoints: number;
  needPoints: Partial<Record<CheckId, number>>;
};

/** The owner's first settings: a freelance web and booking service in Ahmedabad. Change them in config, not code. */
export const DEFAULT_SCORE_CONFIG: ScoreConfig = {
  categories: { dental_clinic: 25, clinic: 20, cafe: 15, restaurant: 15, hotel: 15, other: 0 },
  cities: ["ahmedabad", "gandhinagar"],
  cityPoints: 10,
  noSitePoints: 30,
  needPoints: { online_booking: 15, mobile_viewport: 10, https: 8, whatsapp_link: 6, hours_listed: 5, prices_listed: 5, meta_description: 4, page_title: 3, structured_data: 4, copyright_current: 4, own_ordering: 6, contact_visible: 4 },
};

export type ScoreItem = { points: number; reason: string; basis: { check: CheckId } | { field: "category" | "city" | "no_site" } };
export type LeadScore = { score: number; fit: number; need: number; items: ScoreItem[]; unknown: CheckId[]; auditedAt: string | null; thin: boolean };

export function scoreLead(lead: { category: Category; city: string }, audit: SiteAudit | null, cfg: ScoreConfig = DEFAULT_SCORE_CONFIG): LeadScore {
  const items: ScoreItem[] = [];
  const cat = cfg.categories[lead.category] ?? 0;
  if (cat > 0) items.push({ points: cat, reason: `category ${lead.category.replace("_", " ")} is one you serve`, basis: { field: "category" } });
  if (cfg.cities.includes(lead.city.trim().toLowerCase())) items.push({ points: cfg.cityPoints, reason: `in ${lead.city}, a city you serve`, basis: { field: "city" } });
  const fit = items.reduce((s, i) => s + i.points, 0);
  const unknown: CheckId[] = [];
  if (audit?.noSite) items.push({ points: cfg.noSitePoints, reason: "no website of its own could be read", basis: { field: "no_site" } });
  else if (audit) {
    for (const c of audit.checks) {
      if (c.result === "unknown") unknown.push(c.id);
      else if (c.result === "fail" && cfg.needPoints[c.id]) items.push({ points: cfg.needPoints[c.id]!, reason: `missing: ${CHECK_LABEL[c.id]}`, basis: { check: c.id } });
    }
  }
  const need = items.reduce((s, i) => s + i.points, 0) - fit;
  const known = audit && !audit.noSite ? audit.checks.length - unknown.length : 0;
  return { score: Math.min(100, fit + need), fit, need, items, unknown, auditedAt: audit?.auditedAt ?? null, thin: !audit || (!audit.noSite && known < 6) };
}
