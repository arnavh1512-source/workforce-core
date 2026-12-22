import type { Pool } from "pg";
import type { DomainPages } from "../src/console/pages.ts";
import { diagnosisPages, type DiagnosisPagesOptions } from "../domains/diagnosis/src/console/pages.ts";
import { salesPages } from "../domains/sales/src/console/pages.ts";

/**
 * Every domain's console pages, registered in the one console (ADR-0033). Only apps/ may import several domains.
 * clients: the ids of the console's clients. Without it, Diagnosis lists only clients that already have files.
 */
export function domainPages(pool: Pool, opts: DiagnosisPagesOptions = {}): DomainPages[] {
  return [salesPages(pool), diagnosisPages(pool, opts)];
}
