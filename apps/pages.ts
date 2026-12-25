import type { Pool } from "pg";
import type { DomainPages } from "../src/console/pages.ts";
import { backupPages } from "../src/backup/console.ts";
import { ownerPages } from "../src/feedback/console.ts";
import { helpPages } from "../src/help/console.ts";
import { makerPages } from "../src/maker/console.ts";
import { accessPages } from "../src/workspace/access-console.ts";
import { companyPages } from "../src/workspace/operator.ts";
import { platform } from "node:os";
import { benchPages } from "./bench/pages.ts";
import { blockedTasks, maybeSent, pendingApprovals, problemReports } from "../domains/shopify-bi/src/console/db.ts";
import { companySight } from "../src/console/db.ts";
import { townPages } from "../src/console/town.ts";
import { ownerTownFiles } from "./owner-town-files.ts";

/** Where the workspace site listens unless configured otherwise (apps/workspace.ts). */
export const DEFAULT_WORKSPACE_URL = `http://${platform() === "linux" ? "127.78.0.1" : "127.0.0.1"}:4810`;

/**
 * Every domain's console pages, registered in the one console (ADR-0033). Only apps/ may import several domains.
 * workspaceUrl: where the company site is, for the invite links on the Companies pages (ADR-0042).
 */
export function domainPages(pool: Pool, opts: { workspaceUrl?: string; helpKeyFile?: string; backupDir?: string } = {}): DomainPages[] {
  const pages = [companyPages(pool, { workspaceUrl: opts.workspaceUrl ?? DEFAULT_WORKSPACE_URL }), accessPages(pool), ownerPages(pool), makerPages(pool), helpPages(pool, opts.helpKeyFile ? { keyFile: opts.helpKeyFile } : {}), backupPages(opts.backupDir ? { dir: opts.backupDir } : {}), benchPages()];
  // ADR-0084: the owner's town reads what these pages say waits, and what the simple page lists itself.
  // custom agents have left the product: nothing of the Agent Maker is in the town
  const needsMe = pages.flatMap((p) => (p.needsMe && p.domain !== "maker" ? [p.needsMe] : []));
  return [...pages, townPages(pool, { files: ownerTownFiles(), needsMe, own: () => ownWaiting(pool) })];
}

/** How many approvals, possible double sends, reported problems and escalations the simple page holds for the owner. */
async function ownWaiting(pool: Pool): Promise<number> {
  const [approvals, maybe, problems, blocked, sight] = await Promise.all([pendingApprovals(pool), maybeSent(pool), problemReports(pool), blockedTasks(pool), companySight(pool)]);
  return approvals.filter((a) => !sight.closed.has(a.client)).length + maybe.length + problems.length + blocked.filter((b) => b.reason === "escalated").length;
}
