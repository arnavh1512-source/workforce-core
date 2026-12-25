import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { checkAssertion, checkCreation, creationOptions, readAnswer, requestOptions, type StoredKey, type Where } from "../passkeys/ceremony.ts";
import { codeHash, makeCodes } from "../passkeys/codes.ts";
import type { Passkeys } from "../passkeys/config.ts";
import { OWNER_FRESH, OWNER_WORDS } from "../passkeys/fresh.ts";
import { PASSKEY_SCRIPT, PASSKEY_SCRIPT_TAG } from "../passkeys/script.ts";
import { AttemptLimiter } from "../workspace/limits.ts";
import { BadRequest, first, readForm, UUID_PATTERN } from "./body.ts";
import { clientAddress, limitKey } from "./client-address.ts";
import { cookieName } from "./cookies.ts";
import { humanAct, humanRead } from "./db.ts";
import { csrfField, html, Safe, table } from "./html.ts";
import { layout } from "./frame.ts";

/**
 * The owner's sign-in to the console with passkeys and backup codes, and the fresh
 * check before big actions (ADR-0054). The operator file stays as it was; once two
 * passkeys are registered its password alone no longer signs in. Running
 * `pnpm console:passwd` on the server (a new password) lets the password in again.
 */
export type SigninSession = { id: string; username: string; csrf: string };
export type SigninCtx = { req: IncomingMessage; res: ServerResponse; url: URL; session: SigninSession | null; params: string[] };
export type SigninSite = {
  pool: Pool;
  operator: { username: string; passwordHash: string };
  passkeys: () => Passkeys;
  secure: boolean;
  limiter: { blocked(key: string, unguessable?: boolean): boolean; fail(key: string, unguessable?: boolean): void; giveBack(key: string, unguessable?: boolean): void; succeed(key: string): void };
  /** A proxy on this computer stands in front, and says whose request it is. */
  trustProxy: boolean;
  verifyPassword: (password: string, stored: string) => Promise<boolean>;
  cookies: (req: IncomingMessage) => Map<string, string>;
  route: (method: string, path: RegExp, handler: (c: SigninCtx) => Promise<void>, auth: boolean) => void;
  page: (c: SigninCtx, title: string, body: Safe, status?: number) => void;
  send: (res: ServerResponse, status: number, body: string, headers?: Record<string, string | string[]>) => void;
  redirect: (res: ServerResponse, to: string, headers?: Record<string, string | string[]>) => void;
  /** The session's form, its token checked (the refusal is already sent when null). */
  form: (c: SigninCtx) => Promise<Map<string, string[]> | null>;
  /** A new session for the operator: `keep` it (and write the sign-in down) or `drop` it. */
  /** Ends the operator's other sessions: a removed device may still be signed in. */
  endOthers: (keepId: string) => void;
  begin: () => { cookie: string; sessionId: string; keep: (c: SigninCtx, how: string) => Promise<void>; drop: () => void };
};

type State = { handle: string | null; required: boolean; codesLeft: number; exclude: string[]; devices: Array<{ id: string; name: string; added: string; lastUsed: string | null }>; recent: Array<{ at: string; what: string }> };

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const SCRIPT = new Safe(PASSKEY_SCRIPT_TAG);
const UUID = `(${UUID_PATTERN})`;
const RECENT: Record<string, string> = { owner_passkey_added: "A device was added", owner_passkey_removed: "A device was removed", owner_code_used: "A backup code was used to sign in", owner_codes_made: "New backup codes were made" };

/** An action and a thing from a form. "*" means any thing, which only the database may give (a backup-code sign-in). */
const named = (action: string, target: string) => /^[a-z_]{1,30}$/.test(action) && target.length <= 100 && target !== "*";

const button = (kind: "get" | "create", options: string, label: string, field = "response"): Safe =>
  html`<div data-passkey="${kind}" data-options="${options}" hidden><button type="button">${label}</button><input type="hidden" name="${field}"><p role="alert"></p></div><noscript><p>Passkeys need JavaScript.</p></noscript>`;

export class OwnerSignin {
  private readonly site: SigninSite;
  private readonly challenges = new AttemptLimiter();
  constructor(site: SigninSite) {
    this.site = site;
    this.routes();
  }

  private get operator(): string {
    return this.site.operator.username;
  }
  private get mark(): string {
    return sha(this.site.operator.passwordHash);
  }
  private where(): Where | null {
    const p = this.site.passkeys();
    return p.on ? p : null;
  }
  private async one<T>(act: boolean, fn: string, args: unknown[]): Promise<T> {
    const run = act ? humanAct : humanRead;
    return run(this.site.pool, async (c) => (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) AS v`, args)).rows[0]!.v as T);
  }
  private state = () => this.one<State>(false, "ws_owner_passkey_state", [this.operator, this.mark]);
  private cookie(name: string, value: string): string {
    return `${cookieName(name, this.site.secure)}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=600${this.site.secure ? "; Secure" : ""}`;
  }

  /** Is the password no longer enough to sign in? Never while passkeys cannot work at this address. */
  async passkeyRequired(): Promise<boolean> {
    return this.where() !== null && (await this.state()).required;
  }

  /** What the sign-in page offers beside the password. */
  loginExtras(): { before: Safe; after: Safe } {
    const code = html`<p><a href="/login/code">Sign in with a backup code</a></p>`;
    if (!this.where()) return { before: html``, after: code };
    return { before: html`<form method="post" action="/login/passkey">${button("get", "/login/passkey/options", "Use your fingerprint, face or PIN")}</form>`, after: html`${code}${SCRIPT}` };
  }

  // ---- the fresh check -----------------------------------------------------------
  /**
   * Called for every submitted console form, after its token. false: the answer (a
   * "confirm it is you" page) is already sent, and the action must not happen.
   */
  async fresh(c: SigninCtx, form: Map<string, string[]>): Promise<boolean> {
    const need = OWNER_FRESH.find((f) => f.path.test(c.url.pathname) && (!f.when || f.when(form)));
    if (!need) return true;
    const binding = sha(c.session!.id);
    if (first(form, "fresh_response") || form.has("fresh_password")) {
      if (!(await this.confirm(c, form))) {
        await this.confirmPage(c, form, need.action, c.url.pathname, "That did not confirm it is you. Try again.");
        return false;
      }
    }
    if (await this.one<boolean>(true, "ws_owner_fresh_take", [this.operator, binding, need.action, c.url.pathname])) return true;
    await this.confirmPage(c, form, need.action, c.url.pathname);
    return false;
  }

  private async confirmPage(c: SigninCtx, form: Map<string, string[]>, action: string, target: string, problem?: string): Promise<void> {
    const state = await this.state();
    const byPasskey = this.where() !== null && state.exclude.length > 0;
    const keep = [...form].filter(([k]) => k !== "_csrf" && !k.startsWith("fresh_")).flatMap(([k, vs]) => vs.map((v) => [k, v] as const));
    this.site.page(c, "Confirm it is you", html`${problem ? html`<p class="warn">${problem}</p>` : ""}<p>Before you ${OWNER_WORDS[action] ?? "do this"}, confirm it is you.</p>
      <form method="post" action="${c.url.pathname}">${csrfField(c.session!.csrf)}<input type="hidden" name="fresh_action" value="${action}"><input type="hidden" name="fresh_target" value="${target}">
        ${keep.map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
        ${byPasskey ? button("get", "/devices/confirm/options", "Use your fingerprint, face or PIN", "fresh_response") : ""}
        ${byPasskey && state.required ? "" : html`<label>Your password <input type="password" name="fresh_password" autocomplete="current-password"></label><button>Confirm</button>`}
      </form><p><a href="/">Cancel</a></p>${byPasskey ? SCRIPT : ""}`, 403);
  }

  /** Records the confirmation that came with a form. */
  private async confirm(c: SigninCtx, form: Map<string, string[]>): Promise<boolean> {
    const action = first(form, "fresh_action") ?? "";
    const target = first(form, "fresh_target") ?? "";
    if (!named(action, target)) return false;
    const binding = sha(c.session!.id);
    const where = this.where();
    const answerText = first(form, "fresh_response");
    try {
      if (answerText) {
        const answer = readAnswer(answerText);
        if (!where || !answer) return false;
        const stored = await this.one<StoredKey | null>(true, "ws_owner_passkey_key", [this.operator, "fresh", sha(answer.challenge), binding, answer.id]);
        const counter = await checkAssertion(where, answer, stored, false);
        return counter !== null && (await this.one<string>(true, "ws_owner_passkey_used", [this.operator, "fresh", sha(answer.challenge), binding, answer.id, counter, action, target])) === "ok";
      }
      const key = `confirm ${this.address(c)}`;
      if (this.site.limiter.blocked(key)) return false;
      this.site.limiter.fail(key); // counted before the check, so that requests sent together cannot all pass
      if (!(await this.site.verifyPassword((first(form, "fresh_password") ?? "").slice(0, 1024), this.site.operator.passwordHash))) return false;
      this.site.limiter.giveBack(key);
      await this.one(true, "ws_owner_password_confirmed", [this.operator, binding, action, target, !where, this.mark]);
      this.site.limiter.succeed(key);
      return true;
    } catch (err) {
      if (["WF240", "WF241", "WF246"].includes((err as { code?: string }).code ?? "")) return false;
      throw err;
    }
  }

  /** What the limits count this request's sender under. */
  private address(c: SigninCtx): string {
    return limitKey(clientAddress(c.req, this.site.trustProxy));
  }

  // ---- routes --------------------------------------------------------------------
  private routes(): void {
    const { site } = this;
    const json = (res: ServerResponse, body: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...headers });
      res.end(JSON.stringify(body));
    };
    const plain = (res: ServerResponse, status: number, title: string, text: string) => site.send(res, status, layout(title, html`<p class="warn">${text}</p><p><a href="/login">Back to sign in</a></p>`));
    const gone = (c: SigninCtx) => site.send(c.res, 404, layout("Not found", html`<p>No such page.</p>`));

    site.route("GET", /^\/static\/passkey\.js$/, async (c) => {
      c.res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "max-age=300", "X-Content-Type-Options": "nosniff" });
      c.res.end(PASSKEY_SCRIPT);
    }, false);

    site.route("POST", /^\/login\/passkey\/options$/, async (c) => {
      const where = this.where();
      if (!where) return gone(c);
      if (c.req.headers.origin !== where.origin) return plain(c.res, 403, "Forbidden", "Cross-origin request refused.");
      if (!this.challenges.take([[this.address(c), 100]])) return plain(c.res, 429, "Too many attempts", "Too many sign-ins were started. Wait 15 minutes.");
      const challenge = token();
      const had = site.cookies(c.req).get("wfc_pk") ?? "";
      const browser = /^[A-Za-z0-9_-]{43}$/.test(had) ? had : token();
      await this.one(true, "ws_owner_challenge", ["login", sha(challenge), sha(browser), "", ""]);
      json(c.res, await requestOptions(where, challenge), { "Set-Cookie": this.cookie("wfc_pk", browser) });
    }, false);

    site.route("POST", /^\/login\/passkey$/, async (c) => {
      const where = this.where();
      if (!where) return gone(c);
      const f = await readForm(c.req, 16 * 1024);
      if (c.req.headers.origin !== where.origin) return plain(c.res, 403, "Forbidden", "Cross-origin request refused.");
      // A count of its own: wrong passwords, from anywhere, do not hold up a passkey.
      const key = `passkey ${this.address(c)}`;
      if (site.limiter.blocked(key, true)) return plain(c.res, 429, "Too many attempts", "Too many failed logins. Wait 15 minutes.");
      site.limiter.fail(key, true); // counted before the check; a success gives it back
      const answer = readAnswer(first(f, "response"));
      const browser = site.cookies(c.req).get("wfc_pk") ?? "";
      let ok = false;
      if (answer && browser) {
        try {
          const stored = await this.one<StoredKey | null>(true, "ws_owner_passkey_key", [this.operator, "login", sha(answer.challenge), sha(browser), answer.id]);
          const counter = await checkAssertion(where, answer, stored, true);
          ok = counter !== null && (await this.one<string>(true, "ws_owner_passkey_used", [this.operator, "login", sha(answer.challenge), sha(browser), answer.id, counter, "", ""])) === "ok";
        } catch (err) {
          if (!["WF240", "WF241"].includes((err as { code?: string }).code ?? "")) throw err;
        }
      }
      if (!ok) return plain(c.res, 401, "Not signed in", "That passkey was not accepted. Go back and try again.");
      site.limiter.succeed(key);
      const s = site.begin();
      await s.keep(c, "passkey");
      site.redirect(c.res, "/", { "Set-Cookie": s.cookie });
    }, false);

    site.route("GET", /^\/login\/code$/, async (c) => {
      const t = token();
      site.send(c.res, 200, layout("Sign in with a backup code", html`<form method="post" action="/login/code"><input type="hidden" name="login_token" value="${t}">
        <label>Username <input type="text" name="username" autocomplete="username" required></label>
        <label>Backup code <input type="text" name="code" autocomplete="one-time-code" required maxlength="40"></label><button>Log in</button></form><p><a href="/login">Back</a></p>`),
        { "Set-Cookie": this.cookie("wfc_code", t) });
    }, false);
    site.route("POST", /^\/login\/code$/, async (c) => {
      const f = await readForm(c.req, 8 * 1024);
      const had = site.cookies(c.req).get("wfc_code") ?? "";
      const origin = c.req.headers.origin;
      if (!had || first(f, "login_token") !== had || (origin !== undefined && origin !== `${site.secure ? "https" : "http"}://${c.req.headers.host}`)) {
        return plain(c.res, 403, "Forbidden", "The form expired. Try again.");
      }
      const key = `code ${this.address(c)}`;
      if (site.limiter.blocked(key, true)) return plain(c.res, 429, "Too many attempts", "Too many failed logins. Wait 15 minutes.");
      site.limiter.fail(key, true);
      // The session is made first so that the code's "replace a device" confirmation belongs to it.
      const s = site.begin();
      const ok = first(f, "username") === this.operator && (await this.one<boolean>(true, "ws_owner_code_use", [this.operator, codeHash(first(f, "code") ?? ""), sha(s.sessionId)]));
      if (!ok) {
        s.drop();
        return plain(c.res, 401, "Not signed in", "Wrong username or code.");
      }
      site.limiter.succeed(key);
      await s.keep(c, "backup code");
      site.redirect(c.res, "/devices?code=1", { "Set-Cookie": s.cookie });
    }, false);

    // ---- the owner's devices ----
    const devices = async (c: SigninCtx, notice?: Safe, status = 200) => {
      const p = site.passkeys();
      if (!p.on) return site.page(c, "Sign-in devices", html`<p class="warn">Passkeys are off. ${p.why}</p><p>Set WF_CONSOLE_URL to the address you use, for example http://localhost:4800, and start the console again.</p>`, status);
      const s = await this.state();
      const csrf = csrfField(c.session!.csrf);
      site.page(c, "Sign-in devices", html`${notice ?? ""}
        <p>${s.required ? "A passkey is required to sign in: the password alone no longer works." : "The password still signs in. Once two devices are registered, a passkey is required."}</p>
        ${s.devices.length === 1 ? html`<p class="warn">Add a second device, so that losing one does not lock you out.</p>` : ""}
        ${table(["Device", "Added", "Last used", "Remove"], s.devices.map((d) => [d.name, d.added, d.lastUsed ?? "never", html`<form method="post" action="/devices/${d.id}/remove">${csrf}<button>Remove</button></form>`]))}
        <form method="post" action="/devices/add-start">${csrf}<button>Add a device</button></form>
        <h2>Backup codes</h2><p>Each works once. ${s.codesLeft} unused.</p><form method="post" action="/devices/codes">${csrf}<button>Make ten new codes</button></form>
        <h2>Recent changes</h2>${table(["When", "What"], s.recent.map((r) => [r.at, RECENT[r.what] ?? r.what]))}`, status);
    };
    const signed = (method: string, path: RegExp, handler: (c: SigninCtx, f: Map<string, string[]>) => Promise<unknown>) =>
      site.route(method, path, async (c) => {
        const f = method === "POST" ? await site.form(c) : new Map<string, string[]>();
        if (!f) return;
        if (!this.where()) return path.test("/devices") && method === "GET" ? devices(c) : gone(c);
        await handler(c, f);
      }, true);
    /** A device action refused for want of a confirmation is answered with the confirm page. */
    const act = async (c: SigninCtx, f: Map<string, string[]>, work: () => Promise<void>) => {
      if ((first(f, "fresh_response") || f.has("fresh_password")) && !(await this.confirm(c, f))) {
        return this.confirmPage(c, f, first(f, "fresh_action") ?? "", first(f, "fresh_target") ?? "", "That did not confirm it is you. Try again.");
      }
      try {
        await work();
      } catch (err) {
        const e = err as { code?: string; detail?: string };
        if (e.code !== "WF245") throw err;
        const [action = "", target = ""] = (e.detail ?? "").split(" ");
        await this.confirmPage(c, f, action, target);
      }
    };
    const addPage = async (c: SigninCtx, problem?: string) => {
      const s = await this.state();
      site.page(c, "Add a device", html`${problem ? html`<p class="warn">${problem}</p>` : ""}<p>Use your fingerprint, face or PIN, on this computer or (by the code your browser shows) a phone that is near.</p>
        <form method="post" action="/devices/add">${csrfField(c.session!.csrf)}<label>A name for this device <input type="text" name="name" required maxlength="60" value="${s.devices.length ? "Second device" : "My device"}"></label>
        ${button("create", "/devices/options", "Add this device")}</form>${SCRIPT}`, problem ? 400 : 200);
    };
    const notFresh = () => Object.assign(new Error("confirm"), { code: "WF245", detail: "device_add " });

    signed("GET", /^\/devices$/, (c) => devices(c, c.url.searchParams.has("code") ? html`<p class="warn">You signed in with a backup code. Add a new device now and remove the lost one.</p>` : undefined));
    signed("POST", /^\/devices\/add-start$/, (c, f) => act(c, f, async () => {
      // Looked at, not used: adding takes the confirmation.
      const s = await this.state();
      if (s.devices.length && !(await this.has(c, "device_add"))) throw notFresh();
      await addPage(c);
    }));
    signed("POST", /^\/devices\/options$/, async (c) => {
      const where = this.where()!;
      const s = await this.state();
      if (s.devices.length && !(await this.has(c, "device_add"))) return plain(c.res, 403, "Confirm it is you", "Start again from Sign-in devices.");
      const challenge = token();
      await this.one(true, "ws_owner_challenge", ["register", sha(challenge), sha(c.session!.id), "", ""]);
      const handle = await this.one<string>(true, "ws_owner_passkey_handle", [this.operator]);
      json(c.res, await creationOptions(where, { challenge, handle, userName: this.operator, displayName: "Owner", exclude: s.exclude }));
    });
    signed("POST", /^\/devices\/add$/, async (c, f) => {
      const where = this.where()!;
      const answer = readAnswer(first(f, "response"));
      const made = answer ? await checkCreation(where, answer) : null;
      if (!answer || !made) return addPage(c, "Nothing was added: the answer from the device was not accepted.");
      const binding = sha(c.session!.id);
      try {
        // Takes the challenge (single use); the key comes back empty for a new one.
        await this.one(true, "ws_owner_passkey_key", [this.operator, "register", sha(answer.challenge), binding, made.id]);
        await this.one(true, "ws_owner_passkey_add", [this.operator, sha(answer.challenge), binding, made.id, made.publicKey, made.counter, made.transports, first(f, "name") ?? "", this.mark]);
      } catch (err) {
        const code = (err as { code?: string }).code ?? "";
        const why: Record<string, string> = { WF240: "That took too long or was already used. Try again.", WF242: "That device is already registered, or you have ten already.", WF245: "Confirm it is you again, from Sign-in devices.", WF153: "Give the device a name of 1 to 60 characters." };
        if (!why[code]) throw err;
        return addPage(c, why[code]);
      }
      site.redirect(c.res, "/devices");
    });
    signed("POST", new RegExp(`^\\/devices\\/${UUID}\\/remove$`), (c, f) => act(c, f, async () => {
      await this.one(true, "ws_owner_passkey_remove", [this.operator, sha(c.session!.id), c.params[0]!]);
      site.endOthers(c.session!.id);
      site.redirect(c.res, "/devices");
    }));
    signed("POST", /^\/devices\/codes$/, (c, f) => act(c, f, async () => {
      const codes = makeCodes();
      await this.one(true, "ws_owner_codes_make", [this.operator, sha(c.session!.id), codes.map(codeHash)]);
      site.page(c, "Backup codes", html`<div class="ok"><p>Shown only this once. Keep them away from this computer. Earlier codes no longer work.</p><pre>${codes.join("\n")}</pre></div><p><a href="/devices">Back</a></p>`);
    }));
    signed("POST", /^\/devices\/confirm\/options$/, async (c, f) => {
      const action = first(f, "fresh_action") ?? "";
      const target = first(f, "fresh_target") ?? "";
      if (!named(action, target)) throw new BadRequest("which action?");
      const challenge = token();
      await this.one(true, "ws_owner_challenge", ["fresh", sha(challenge), sha(c.session!.id), action, target]);
      json(c.res, await requestOptions(this.where()!, challenge, (await this.state()).exclude));
    });
  }

  private has(c: SigninCtx, action: string): Promise<boolean> {
    return this.one<boolean>(false, "ws_owner_fresh_has", [this.operator, sha(c.session!.id), action]);
  }
}
