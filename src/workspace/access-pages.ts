/**
 * Asking for access (decision 52), and what stands under the sign-in form. Simple markup and few classes, so
 * that the public site's look can be laid over it. No script, no database here, nothing about any company.
 */
import { html, maskPhones, Safe } from "../console/html.ts";
import { maskSensitive } from "../ingest/sensitive.ts";
import type { FrontSettings } from "./front-pages.ts";
import { DEPARTMENT_NAMES } from "./owner-companies.ts";
import { sign } from "./ui.ts";

export type Ask = { company: string; name: string; email: string; departments: string[]; message: string };
const EMPTY: Ask = { company: "", name: "", email: "", departments: [], message: "" };
export const MAX_MESSAGE = 1000;

/** Characters nobody can see, or that turn the reading order. */
const UNSEEN = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
/** Account, card, ID and phone numbers are masked before anything is stored (never-break.md). */
const masked = (s: string) => maskPhones(maskSensitive(s));
const line = (s: string) => masked(s.replace(/\s+/g, " ").replace(UNSEEN, "").replace(/\p{Cc}/gu, "").trim());
const lines = (s: string) => masked(s.replace(/\r\n?/g, "\n").replace(UNSEEN, "").replace(/[^\P{Cc}\n]/gu, "").trim());

/** What the form holds, cleaned. On a problem `value` is what was typed, to fill the form again. */
export function readAsk(f: Map<string, string[]>): { ok: true; value: Ask } | { ok: false; problem: string; value: Ask } {
  const get = (k: string) => f.get(k)?.[0] ?? "";
  const known = new Set(DEPARTMENT_NAMES.map(([slug]) => slug));
  const departments = [...new Set((f.get("department") ?? []).filter((d) => known.has(d)))];
  const value: Ask = { company: line(get("company")), name: line(get("name")), email: get("email").trim().toLowerCase(), departments, message: lines(get("message")) };
  const length = (s: string) => [...s].length;
  const problem = !value.company || length(value.company) > 100 ? "Write your company's name, 100 characters at most."
    : !value.name || length(value.name) > 100 ? "Write your name, 100 characters at most."
    : value.email.length > 254 || !/^[^@\s\p{Cc}]+@[^@\s\p{Cc}]+\.[^@\s\p{Cc}]+$/u.test(value.email) ? "Check the email address."
    : length(value.message) > MAX_MESSAGE ? "The message may have 1,000 characters at most."
    : null;
  return problem ? { ok: false, problem, value } : { ok: true, value };
}

/** `website` is a field no person sees; a program that fills every field gives itself away. */
export function askForm(token: string, v: Ask = EMPTY, problem?: string): Safe {
  return html`${problem ? html`<p class="warn" role="alert">${problem}</p>` : ""}
    <p>Tell us about your company. A person reads this and writes to you. No account is made by sending it.</p>
    <form method="post" action="/ask-for-access"><input type="hidden" name="form_token" value="${token}">
      <label>Company name <input type="text" name="company" autocomplete="organization" required maxlength="100" value="${v.company}"></label>
      <label>Your name <input type="text" name="name" autocomplete="name" required maxlength="100" value="${v.name}"></label>
      <label>Work email <input type="email" name="email" autocomplete="email" required maxlength="254" value="${v.email}"></label>
      <fieldset class="wanted"><legend>Departments you want (optional)</legend>${DEPARTMENT_NAMES.map(([slug, name]) =>
        html`<label class="d-${slug}"><input type="checkbox" name="department" value="${slug}" ${v.departments.includes(slug) ? html`checked` : ""}>${sign(slug)}<span>${name.split("/").map((part, i) => (i ? html`/<wbr>${part}` : html`${part}`))}</span></label>`)}</fieldset>
      <label>Anything you would like to tell us (optional, up to 1,000 characters)
        <textarea name="message" rows="5" maxlength="1000">${v.message}</textarea></label>
      <p class="hp" aria-hidden="true"><label>Leave this empty <input type="text" name="website" tabindex="-1" autocomplete="off"></label></p>
      <p>Please do not send passwords or files. Account, card, ID and phone numbers are masked before saving. We keep your request for up to 90 days, then delete it. <a href="/privacy">Privacy</a></p>
      <button class="go">Send request</button></form>
    <p>Already have a link from us or your admin? Open it, or <a href="/login">sign in</a>.</p>`;
}

export const thanksPage = (): Safe => html`<p class="ok">Thank you. Your request has been received.</p>
  <p>A person reads it. If we add your company, your private link comes to your work email from that person. It works once and runs out after 7 days. This site sends no mail by itself.</p>
  <p><a href="/">Back to the start</a></p>`;

/** For either limit. It says nothing about any company or address. */
export const busyPage = (contact: string): Safe => html`<p class="warn">Too many requests just now, so this one was not saved. Try again tomorrow, or write to <a href="mailto:${contact}">${contact}</a>.</p>
  <p><a href="/">Back to the start</a></p>`;

/** Under the sign-in form, after a wrong password too: the same words whoever tried. */
export const signInDoorway = (s: FrontSettings): Safe =>
  html`<p>No link yet? <a href="/ask-for-access">Ask for access</a></p><p class="doorway"><a href="/">What is ${s.name}?</a>${s.ownerDoor ? html` <a class="owner" href="${s.ownerDoor}">I run this site</a>` : ""}</p>`;
