import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

/** The owner's offer (Sales batch 4): the only source for what a draft may say about the owner's own work and prices. */
const CHECK_IDS = ["https", "mobile_viewport", "page_title", "meta_description", "online_booking", "whatsapp_link", "hours_listed", "prices_listed", "contact_visible", "copyright_current", "structured_data", "own_ordering"] as const;
export const Offer = z.strictObject({
  note: z.string(),
  sender: z.strictObject({ name: z.string().min(1).max(60), business: z.string().min(1).max(100), city: z.string().min(1).max(60) }),
  services: z.array(z.strictObject({ id: z.string().regex(/^[a-z0-9-]{1,40}$/), text: z.string().min(5).max(200), priceInr: z.number().int().positive().max(10_000_000), fixes: z.array(z.enum(CHECK_IDS)) })).min(1).max(20),
});
export type Offer = z.infer<typeof Offer>;
export const OFFER_PATH = join(import.meta.dirname, "../config/offer.json");
export const loadOffer = (path = OFFER_PATH): Offer => Offer.parse(JSON.parse(readFileSync(path, "utf8")));
