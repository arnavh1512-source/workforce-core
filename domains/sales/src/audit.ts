/** What a site audit looked like. The Sales engine is gone (kept in the pull request of old code); the protected draft check is still written against this. */
export type CheckId =
  | "https" | "mobile_viewport" | "page_title" | "meta_description" | "online_booking" | "whatsapp_link"
  | "hours_listed" | "prices_listed" | "contact_visible" | "copyright_current" | "structured_data" | "own_ordering";
export type Evidence = { url: string; fetchedAt: string; quote: string };
export type AuditCheck = { id: CheckId; result: "pass" | "fail" | "unknown"; evidence: Evidence[]; note: string };
export type SiteAudit = { pages: Array<{ url: string; fetchedAt: string }>; checks: AuditCheck[]; auditedAt: string; noSite: boolean };
