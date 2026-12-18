import type { Pool } from "pg";
import type { DomainPages } from "../src/console/pages.ts";
import { salesPages } from "../domains/sales/src/console/pages.ts";

/** Every domain's console pages, registered in the one console (ADR-0033). Only apps/ may import several domains. */
export function domainPages(pool: Pool): DomainPages[] {
  return [salesPages(pool)];
}
