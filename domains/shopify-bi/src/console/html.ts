// The generic helpers moved to the engine side (ADR-0033). The BI console's own nav stays here.
import type { NavItem, Safe } from "../../../../src/console/html.ts";
import { layout as shellLayout, type LayoutOptions } from "../../../../src/console/frame.ts";
export { Safe, csrfField, esc, html, maskPhones, table, untrusted, type NavItem } from "../../../../src/console/html.ts";

export const NAV: readonly NavItem[] = [
  ["/", "Home"], ["/runs", "Runs"], ["/verifier", "Checks"], ["/costs", "Costs"], ["/alerts", "Alerts"], ["/test-runs", "Practice runs"], ["/import", "Import"], ["/clients", "Company settings"], ["/improvements", "Rule changes"],
];
/** The menu shows these, in this order; every other page is under "More". */
const MAIN = ["/", "/companies", "/help", "/maker", "/owner", "/costs", "/stop"];

/** The BI console's layout: its own pages and any pages other domains registered (ADR-0033). */
export function layout(title: string, body: Safe, opts: Omit<LayoutOptions, "nav" | "more"> & { extraNav?: readonly NavItem[] } = {}): string {
  const { extraNav, ...rest } = opts;
  const all = [...NAV, ...(extraNav ?? [])];
  return shellLayout(title, body, { ...rest, nav: MAIN.flatMap((href) => all.filter(([h]) => h === href)), more: all.filter(([h]) => !MAIN.includes(h)) });
}
