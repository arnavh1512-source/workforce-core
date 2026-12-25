/** Staying signed in on one's own device (ADR-0085): the device's name, the box, the list and the company's rule. */
import type { IncomingMessage, ServerResponse } from "node:http";
import { csrfField, html, Safe } from "../console/html.ts";
import { UUID_PATTERN } from "../console/body.ts";
import { table } from "./ui.ts";
import type { KeptDevices, WorkspaceStore } from "./store.ts";

/** How long the browser keeps the cookie. The database ends the session sooner when it must. */
export const KEPT_SECONDS = 30 * 24 * 3600;

/** A short name from the browser's description. Only our own words come out, never the browser's. */
export function deviceName(userAgent: string | undefined): string {
  const ua = String(userAgent ?? "").slice(0, 500);
  const first = (list: ReadonlyArray<readonly [RegExp, string]>) => list.find(([p]) => p.test(ua))?.[1];
  const browser = first([[/\bEdgi?A?\//, "Edge"], [/\bOPR\//, "Opera"], [/\b(Firefox|FxiOS)\//, "Firefox"], [/\b(Chrome|CriOS)\//, "Chrome"], [/\bSafari\//, "Safari"]]);
  const system = first([[/iPhone/, "iPhone"], [/iPad/, "iPad"], [/Android/, "Android"], [/Windows/, "Windows"], [/Mac OS X/, "Mac"], [/CrOS/, "ChromeOS"], [/Linux/, "Linux"]]);
  return browser ? (system ? `${browser} on ${system}` : browser) : "A browser";
}

export const keepBox: Safe = html`<label><input type="checkbox" name="keep" value="yes"> This is my own device: keep me signed in</label>
  <p class="help">Up to 30 days, and ends after 7 days without use. Not on a shared computer.</p>`;

export function keptSection(csrf: string, list: KeptDevices): Safe {
  return html`<h2 id="kept">Devices that stay signed in</h2>${!list.allowed
    ? html`<p>Your company does not allow staying signed in.</p>`
    : !list.devices.length
      ? html`<p>No device stays signed in. You choose it when you sign in, on your own computer or phone.</p>`
      : table(["Device", "Since", "Last used", "Signed out on", "End"], list.devices.map((d) => [html`<span><bdi>${d.device}</bdi>${d.current ? " (this one)" : ""}</span>`, d.since, d.lastUsed, d.until,
        html`<form class="inline" method="post" action="/account/kept/${d.id}/end">${csrfField(csrf)}<button>End</button></form>`]))}`;
}

export function keepRuleSection(csrf: string, allowed: boolean): Safe {
  return html`<h2>Staying signed in</h2>
    <p>${allowed ? "Your people may keep their own device signed in: 30 days at most, ended after 7 days without use." : "Nobody in your company can stay signed in: a session ends after 30 minutes without use."}
    Confirming big actions stays as it is either way.</p>
    <form method="post" action="/sign-in-rules/keep">${csrfField(csrf)}<input type="hidden" name="allow" value="${allowed ? "no" : "yes"}"><button>${allowed ? "Do not allow it" : "Allow it"}</button></form>
    ${allowed ? html`<p>Turning it off signs out the devices that stay signed in now.</p>` : ""}`;
}

type Ctx = { req: IncomingMessage; res: ServerResponse; session: string; params: string[] };
/** Ending one device, on My account. */
export function keptRoutes(site: { store: Pick<WorkspaceStore, "keptEnd">; on: (method: string, path: RegExp, handler: (c: Ctx) => Promise<void>) => void; redirect: (res: ServerResponse, to: string, headers?: Record<string, string>) => void; gone: () => string }): void {
  site.on("POST", new RegExp(`^\\/account\\/kept\\/(${UUID_PATTERN})\\/end$`), async (c) => {
    const here = await site.store.keptEnd(c.session, c.params[0]!);
    site.redirect(c.res, here ? "/login" : "/account#kept", here ? { "Set-Cookie": site.gone() } : {});
  });
}
