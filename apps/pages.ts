import type { Pool } from "pg";
import type { DomainPages } from "../src/console/pages.ts";
import { diagnosisPages, type DiagnosisPagesOptions } from "../domains/diagnosis/src/console/pages.ts";
import { salesPages } from "../domains/sales/src/console/pages.ts";
import { backupPages } from "../src/backup/console.ts";
import { ownerPages } from "../src/feedback/console.ts";
import { helpPages } from "../src/help/console.ts";
import { makerPages } from "../src/maker/console.ts";
import { companyPages } from "../src/workspace/operator.ts";
import { platform } from "node:os";
import { benchPages } from "./bench/pages.ts";

/** Where the workspace site listens unless configured otherwise (apps/workspace.ts). */
export const DEFAULT_WORKSPACE_URL = `http://${platform() === "linux" ? "127.78.0.1" : "127.0.0.1"}:4810`;

/**
 * Every domain's console pages, registered in the one console (ADR-0033). Only apps/ may import several domains.
 * workspaceUrl: where the company site is, for the invite links on the Companies pages (ADR-0042).
 * clients: the ids of the console's clients. Without it, Diagnosis lists only clients that already have files.
 */
export function domainPages(pool: Pool, opts: DiagnosisPagesOptions & { workspaceUrl?: string; helpKeyFile?: string; backupDir?: string } = {}): DomainPages[] {
  return [salesPages(pool), diagnosisPages(pool, opts), companyPages(pool, { workspaceUrl: opts.workspaceUrl ?? DEFAULT_WORKSPACE_URL }), ownerPages(pool), makerPages(pool), helpPages(pool, opts.helpKeyFile ? { keyFile: opts.helpKeyFile } : {}), backupPages(opts.backupDir ? { dir: opts.backupDir } : {}), benchPages()];
}
