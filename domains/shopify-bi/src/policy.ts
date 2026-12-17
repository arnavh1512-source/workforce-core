import type { ToolAdapter } from "../../../src/tools/types.ts";
import { DRAFT_TOOL_NAMES, SEND_TOOL_NAMES } from "./tools/actions.ts";

/**
 * The domain's tool policy (ADR-0023), checked over a tool list. Run it on
 * every registry the BI product builds; it throws on the first violation.
 *  - No tool may change the store: no refund, cancel, price, product edit,
 *    inventory or fulfilment tool may exist at all.
 *  - Only the listed send tools may act outside, and each needs approval and
 *    an idempotency class that makes a retry safe (native or reconcilable).
 *  - Draft tools write proposals inside the system only.
 *  - Every tool declares at least one permission and a positive timeout.
 */
const STORE_CHANGING = /(refund|cancel|price|edit_product|update_product|delete|inventory_set|adjust_inventory|fulfil|capture|void)/;

export function policyViolations(tools: readonly ToolAdapter[]): string[] {
  const problems: string[] = [];
  for (const t of tools) {
    if (STORE_CHANGING.test(t.name)) problems.push(`${t.name}: tools that change the store are not allowed (draft-only rule)`);
    if (t.requiredPermissions.length === 0) problems.push(`${t.name}: declares no permission`);
    if (!(t.timeoutMs > 0)) problems.push(`${t.name}: needs a positive timeout`);
    const outside = t.sideEffects === "external_write" || t.sideEffects === "irreversible";
    if (outside) {
      if (!(SEND_TOOL_NAMES as readonly string[]).includes(t.name)) problems.push(`${t.name}: acts outside but is not one of the approved send tools`);
      if (t.requiresApproval !== true) problems.push(`${t.name}: acts outside without requiring approval`);
      if (t.idempotency !== "native" && t.idempotency !== "reconcilable") problems.push(`${t.name}: acts outside without native or reconcilable idempotency`);
    }
    if ((DRAFT_TOOL_NAMES as readonly string[]).includes(t.name) && t.sideEffects !== "internal_write") problems.push(`${t.name}: a draft tool must only write inside the system`);
  }
  return problems;
}

export function assertPolicy(tools: readonly ToolAdapter[]): void {
  const p = policyViolations(tools);
  if (p.length) throw new Error(`tool policy violated:\n${p.join("\n")}`);
}
