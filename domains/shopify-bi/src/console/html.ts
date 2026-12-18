// The generic helpers moved to the engine side (ADR-0033). The BI console's own nav stays here.
import { layout as shellLayout, type NavItem, type Safe } from "../../../../src/console/html.ts";
export { CSS, Safe, csrfField, esc, html, maskPhones, table, untrusted, type NavItem } from "../../../../src/console/html.ts";

export const NAV: readonly NavItem[] = [
  ["/", "Needs me"], ["/runs", "Runs"], ["/verifier", "Verifier"], ["/costs", "Costs"], ["/alerts", "Alerts"], ["/test-runs", "Test runs"], ["/import", "Import"], ["/clients", "Clients"], ["/improvements", "Improvements"],
];

/** The BI console's layout: its own pages first, then any pages other domains registered (ADR-0033). */
export function layout(title: string, body: Safe, opts: { csrf?: string; user?: string; refreshSeconds?: number; extraNav?: readonly NavItem[] } = {}): string {
  const { extraNav, ...rest } = opts;
  return shellLayout(title, body, { ...rest, nav: [...NAV, ...(extraNav ?? [])] });
}
