/** Pieces the public pages share. */
import { html, Safe } from "../console/html.ts";

/** Where "Ask for access" leads: the form (access-routes.ts). */
export const ASK = "/ask-for-access";
export const askButton = html`<a class="button solid" href="${ASK}">Ask for access</a>`;
export const list = (items: readonly string[]) => html`<ul>${items.map((x) => html`<li>${x}</li>`)}</ul>`;
export const detail = (files: boolean, name: string, cls = "detail") =>
  files ? html`<img class="${cls}" src="/front/img/d-${name}.webp" width="1600" height="900" loading="${cls === "band" ? "eager" : "lazy"}" decoding="async" alt="">` : "";
export const opening = (title: string, lead: string, extra: Safe | string = "", picture: Safe | string = "") => html`<div class="panel"><div class="opening"><h1>${title}</h1><div class="under"><p class="lead">${lead}</p>${extra}</div></div>${picture}</div>`;
