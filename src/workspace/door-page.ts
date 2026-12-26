/**
 * The pages at the door (ADR-0086): sign-in, a backup code, the page behind a private link and asking for
 * access. They look like the public site: its header, its type, its colours, the town beside the form. The forms,
 * their fields and their words are made elsewhere and are not touched here.
 */
import { html, Safe } from "../console/html.ts";
import { pageFoot, pageHead, type FrontSettings } from "./front-pages.ts";

/** Where one is at work already: a house of the town is lit. */
const ASKING = new Set(["Ask for access", "Request received"]);

/** `files`: the site was given the public files, so there are typefaces, the public stylesheet and pictures. */
export function doorDocument(title: string, body: Safe, s: FrontSettings, files: boolean): string {
  const picture = !files ? "" : html`<img class="model" src="/front/img/${ASKING.has(title) ? "door" : "door-lit"}.webp" width="1200" height="1200" decoding="async" alt="">`;
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>${title} · ${s.name}</title>${files ? html`<link rel="stylesheet" href="/front/front.css">` : ""}<link rel="stylesheet" href="/static/front.css"></head>
<body class="public inner door ${ASKING.has(title) ? "band-coral" : "band-blue"}"><a class="skip" href="#main">Skip to the page</a>
${pageHead(s, title === "Sign in" ? "/login" : "")}
<main id="main" tabindex="-1"><div class="desk"><h1>${title}</h1>${body}</div>${picture}</main>
${pageFoot(s, "")}</body></html>`.value;
}
