import type { ToolAdapter } from "../../../src/tools/types.ts";
import { WORKSPACE_TOOLS } from "../../../src/tools/workspace.ts";
import { BiHost } from "./host.ts";
import { biTools } from "./runtime.ts";

/** The tools catalogue (docs/bi-tools-catalogue.md), generated from the tool definitions so it cannot drift. */
export function catalogueMarkdown(): string {
  const tools: ToolAdapter[] = [...biTools(new BiHost()), ...(WORKSPACE_TOOLS as unknown as ToolAdapter[])];
  const group = (t: ToolAdapter) =>
    t.name.startsWith("compute_") ? "2. Compute" : t.sideEffects === "none" && t.outputTrust === "untrusted" && t.intent === "read" ? "1. Read" : t.name.startsWith("draft_") || t.name.startsWith("send_approved") || t.name.startsWith("send_whatsapp") || t.name.startsWith("send_email") ? "4. Actions" : t.name.startsWith("artifact_") || t.name === "send_message" ? "0. Core workspace" : "3. Reports and storage";
  const rows = [...tools].sort((a, b) => group(a).localeCompare(group(b)) || a.name.localeCompare(b.name));
  const out = [
    "# Tools catalogue (Shopify BI)",
    "",
    "Generated from the tool definitions by `domains/shopify-bi/src/catalogue.ts`; a test fails if this file differs from the code.",
    "All tools are fakes-backed until M1: no real service calls. `trust` is the output trust (untrusted output taints the task; per-result trust can only lower it).",
    "",
  ];
  let current = "";
  for (const t of rows) {
    if (group(t) !== current) {
      current = group(t);
      out.push(`## ${current}`, "", "| Tool | Side effects | Approval | Idempotency | Trust | Permissions | Timeout |", "| --- | --- | --- | --- | --- | --- | --- |");
    }
    const approval = t.requiresApproval || t.sideEffects === "irreversible" ? "required" : "no";
    const trust = t.resultTrust ? `${t.outputTrust} (per result)` : t.outputTrust;
    out.push(`| \`${t.name}\` | ${t.sideEffects} | ${approval} | ${t.idempotency} | ${trust} | ${t.requiredPermissions.map((p) => `\`${p}\``).join(", ")} | ${t.timeoutMs / 1000} s |`);
    if (rows[rows.indexOf(t) + 1] === undefined || group(rows[rows.indexOf(t) + 1]!) !== current) out.push("");
  }
  out.push("## Descriptions", "");
  for (const t of rows) out.push(`- **${t.name}**: ${t.description}`);
  return out.join("\n") + "\n";
}
