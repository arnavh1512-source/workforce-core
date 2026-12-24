import { csrfField, html, Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { PASSKEY_SCRIPT_TAG } from "../passkeys/script.ts";
import { COMPANY_FRESH } from "../passkeys/fresh.ts";
import type { Me, MyPasskeys, SigninRules } from "./store.ts";

/** Passkeys on the company site (ADR-0054). No page shows a key, a credential id or a handle. */
export const PASSKEY_SCRIPT = new Safe(PASSKEY_SCRIPT_TAG);

/** A button the script shows; its answer goes into the hidden field and the form is sent. */
export const passkeyButton = (kind: "get" | "create", options: string, label: string, field = "response"): Safe =>
  html`<div data-passkey="${kind}" data-options="${options}" hidden><button type="button">${label}</button><input type="hidden" name="${field}"><p role="alert" class="warn-text"></p></div>
    <noscript><p>This needs JavaScript.</p></noscript>`;

const fromNewDevice = html`<p>No sensor on this computer? Choose your phone when the browser asks: it shows a code to scan with a phone that is near.
  Your fingerprint or face never leaves your device, and we never receive it: we keep only a public key.</p>`;

export function addPage(csrf: string, mine: MyPasskeys, problem?: string): Safe {
  return html`${problem ? html`<p class="warn">${problem}</p>` : ""}
    ${mine.shared
      ? html`<p class="warn">This is a shared computer, so no passkey is saved here. Sign in on your own computer or phone and add it there.</p>`
      : html`<p>Use your fingerprint, face or PIN to sign in from now on. It is quicker than a password and cannot be typed into a false page.</p>
        <form method="post" action="/devices/add">${csrfField(csrf)}<label>A name for this device <input type="text" name="name" required maxlength="60" value="${mine.devices.length ? "Second device" : "My device"}"></label>
        ${passkeyButton("create", "/devices/options", "Add this device")}</form>${fromNewDevice}`}
    ${PASSKEY_SCRIPT}`;
}

export function devicesPage(me: Me, mine: MyPasskeys, notice?: Safe): Safe {
  return html`${notice ?? ""}
    ${mine.devices.length === 1 ? html`<p class="note">Add a second device (your phone, or another computer). If you lose this one you are not locked out.</p>` : ""}
    ${table(["Device", "Added", "Last used", "Remove"], mine.devices.map((d) => [html`<bdi>${d.name}</bdi>`, d.added, d.lastUsed ?? "never",
      html`<form class="inline" method="post" action="/devices/${d.id}/remove">${csrfField(me.csrf)}<button>Remove</button></form>`]))}
    ${mine.shared
      ? html`<p>This is a shared computer: no passkey is saved here.</p>`
      : html`<form method="post" action="/devices/add-start">${csrfField(me.csrf)}<button>Add a device</button></form>`}
    <h2>Backup codes</h2><p>For when you have none of your devices. Each works once. ${mine.codesLeft} unused.</p>
    <form method="post" action="/devices/codes">${csrfField(me.csrf)}<button>Make ten new codes</button></form>
    ${me.isAdmin ? html`<h2>Company</h2><p><a href="/sign-in-rules">Sign-in rules</a></p>` : ""}`;
}

export function codesPage(codes: string[]): Safe {
  return html`<div class="ok"><p>Your backup codes, shown only this once. Write them down or print them and keep them somewhere safe, away from this computer. Earlier codes no longer work.</p>
    <pre>${codes.join("\n")}</pre></div><p><a href="/devices">Back to My devices</a></p>`;
}

export function codeLoginPage(token: string, notice?: Safe): Safe {
  return html`${notice ?? ""}<form method="post" action="/login/code"><input type="hidden" name="form_token" value="${token}">
    <label>Company id <input type="text" name="company" autocomplete="organization" required maxlength="41"></label>
    <label>Email <input type="text" name="email" autocomplete="username" required maxlength="254"></label>
    <label>Backup code <input type="text" name="code" autocomplete="one-time-code" required maxlength="40"></label>
    <label><input type="checkbox" name="shared" value="yes"> This is a shared computer</label><button>Sign in</button></form>
    <p>Lost your devices and your codes? A company admin can make you a password reset link.</p><p><a href="/login">Back to sign in</a></p>`;
}

/** "Confirm it is you". `keep`: what was submitted, sent again with the confirmation. */
export function confirmPage(me: Me, path: string, action: string, target: string, keep: Array<[string, string]>, byPasskey: boolean, problem?: string): Safe {
  return html`${problem ? html`<p class="warn">${problem}</p>` : ""}<p>Before you ${COMPANY_FRESH[action] ?? "do this"}, confirm it is you.</p>
    <form method="post" action="${path}">${csrfField(me.csrf)}<input type="hidden" name="fresh_action" value="${action}"><input type="hidden" name="fresh_target" value="${target}">
      ${keep.map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
      ${byPasskey
        ? html`${passkeyButton("get", "/devices/confirm/options", "Use your fingerprint, face or PIN", "fresh_response")}`
        : html`<label>Your password <input type="password" name="fresh_password" autocomplete="current-password" required></label><button>Confirm</button>`}
    </form><p><a href="/">Cancel</a></p>${byPasskey ? PASSKEY_SCRIPT : ""}`;
}

export function rulesPage(me: Me, r: SigninRules, notice?: Safe): Safe {
  const choice = (value: string, label: string, note: string) =>
    html`<label><input type="radio" name="rule" value="${value}" ${r.rule === value ? html`checked` : ""} required> <strong>${label}</strong>: ${note}</label>`;
  return html`${notice ?? ""}<form method="post" action="/sign-in-rules">${csrfField(me.csrf)}
    ${choice("either", "Passkey or password", "each person chooses.")}
    ${choice("admin_passkey", "Passkey only for admins", "admins cannot sign in with a password alone.")}
    ${choice("passkey_only", "Passkey only for everyone", "nobody signs in with a password alone.")}<button>Save</button></form>
    <p>Backup codes and reset links still work. Someone newly invited, or reset, signs in with the password once and must add a passkey before anything else.</p>
    ${r.adminsWithout.length ? html`<p class="warn">These admins have no passkey yet, so the rule cannot be made stricter: ${r.adminsWithout.join(", ")}.</p>` : ""}`;
}
