import type { IncomingMessage, ServerResponse } from "node:http";
import { BadRequest, first, readForm, UUID_PATTERN } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { checkAssertion, checkCreation, creationOptions, readAnswer, requestOptions, type Where } from "../passkeys/ceremony.ts";
import { codeHash, makeCodes } from "../passkeys/codes.ts";
import type { Passkeys } from "../passkeys/config.ts";
import { PASSKEY_SCRIPT } from "../passkeys/script.ts";
import { AttemptLimiter } from "./limits.ts";
import * as view from "./passkey-pages.ts";
import { deviceName, KEPT_SECONDS, keepRuleSection } from "./kept.ts";
import { newToken, tokenHash, type Me, type Passwords, type WorkspaceStore } from "./store.ts";

/**
 * Passkeys, backup codes and the fresh check on the company site (ADR-0054). The
 * database holds the rules (migration 0046); this checks signatures and asks.
 */
export type PasskeyCtx = { req: IncomingMessage; res: ServerResponse; url: URL; params: string[] };
export type SignedPasskeyCtx = PasskeyCtx & { me: Me; session: string; form: Map<string, string[]> };
export type PasskeySite = {
  store: WorkspaceStore;
  limiter: AttemptLimiter;
  passwords: Passwords;
  /** Known once the site listens. */
  passkeys: () => Passkeys;
  run: <T>(job: () => Promise<T>) => Promise<T>;
  open: (method: string, path: RegExp, handler: (c: PasskeyCtx) => Promise<void>) => void;
  signed: (method: string, path: RegExp, handler: (c: SignedPasskeyCtx) => Promise<void>, anySession?: boolean) => void;
  show: (c: SignedPasskeyCtx, title: string, body: Safe, status?: number) => Promise<void>;
  /** A page for a signed-in person who may not yet do anything but add a passkey. */
  bare: (c: SignedPasskeyCtx, title: string, body: Safe, status?: number) => void;
  formPage: (res: ServerResponse, status: number, title: string, body: (token: string) => Safe) => void;
  openForm: (c: PasskeyCtx) => Promise<Map<string, string[]> | null>;
  send: (res: ServerResponse, status: number, type: string, body: string, headers?: Record<string, string | string[]>) => void;
  redirect: (res: ServerResponse, to: string, headers?: Record<string, string | string[]>) => void;
  /** Where a sign-in ends (ADR-0083). */
  landing: () => string;
  plain: (res: ServerResponse, status: number, title: string, text: string, headers?: Record<string, string>) => void;
  cookie: (name: string, value: string, maxAge: number | null) => string;
  cookies: (req: IncomingMessage) => Map<string, string>;
  /** The sender's address as the limits count it. */
  address: (req: IncomingMessage) => string;
  /** A sign-in refused by the limit: logged, but not a row each. */
  refuse: (req: IncomingMessage, company: string) => Promise<void>;
  /** This account and address signed in. */
  known: (here: string) => void;
};

const ADDRESS_LIMIT = 20;
const KEY_LIMIT = 5;
/** Challenges asked for, per address; a success gives one back. A whole office can share an address. */
const CHALLENGE_LIMIT = 100;
const UUID = `(${UUID_PATTERN})`;
const NO = "That passkey was not accepted. Try another device, a backup code, or a password if your company allows it.";

/** An action and a thing from a form. "*" means any thing, which only the database may give (a backup-code sign-in). */
const named = (action: string, target: string) => /^[a-z_]{1,30}$/.test(action) && target.length <= 100 && target !== "*";

export function passkeyRoutes(site: PasskeySite): void {
  const { store } = site;
  const at = (): Where | null => {
    const p = site.passkeys();
    return p.on ? p : null;
  };
  const gone = (res: ServerResponse) => site.plain(res, 404, "Not found", "No such page.");
  const json = (res: ServerResponse, body: unknown, headers: Record<string, string> = {}) => site.send(res, 200, "application/json; charset=utf-8", JSON.stringify(body), headers);
  const tooMany = (res: ServerResponse) => site.plain(res, 429, "Too many attempts", "Too many failed sign-ins. Wait 15 minutes.", { "Retry-After": "900" });
  const signedInCookie = (session: string, shared: boolean, kept = false) => site.cookie("wfw_session", session, shared ? null : kept ? KEPT_SECONDS : 8 * 3600);

  site.open("GET", /^\/static\/passkey\.js$/, async ({ res }) => {
    site.send(res, 200, "text/javascript; charset=utf-8", PASSKEY_SCRIPT, { "Cache-Control": "max-age=300" });
  });

  // ---- signing in ----------------------------------------------------------------
  /** A passkey request must come from a page of ours at the configured address. */
  const ours = (req: IncomingMessage, where: Where) => req.headers.origin === where.origin;

  site.open("POST", /^\/login\/passkey\/options$/, async (c) => {
    const where = at();
    if (!where) return gone(c.res);
    if (!ours(c.req, where)) return site.plain(c.res, 403, "Forbidden", "Cross-origin request refused.");
    if (!site.limiter.take([[`passkey challenges ${site.address(c.req)}`, CHALLENGE_LIMIT]])) return tooMany(c.res);
    const challenge = newToken();
    // One value per browser, not per tab, so that two open tabs both work.
    const had = site.cookies(c.req).get("wfw_pk") ?? "";
    const browser = /^[A-Za-z0-9_-]{43}$/.test(had) ? had : newToken();
    await store.passkeyLoginStart(challenge, browser);
    json(c.res, await requestOptions(where, challenge), { "Set-Cookie": site.cookie("wfw_pk", browser, 600) });
  });

  site.open("POST", /^\/login\/passkey$/, async (c) => {
    const where = at();
    if (!where) return gone(c.res);
    const f = await readForm(c.req, 16 * 1024);
    if (!ours(c.req, where)) return site.plain(c.res, 403, "Forbidden", "Cross-origin request refused.");
    const answer = readAnswer(first(f, "response"));
    const browser = site.cookies(c.req).get("wfw_pk") ?? "";
    const addr = `address ${site.address(c.req)}`;
    const key = `passkey ${tokenHash(answer?.id ?? "")}`;
    const no = (text: string, status = 401) => site.plain(c.res, status, "Not signed in", text);
    if (!site.limiter.take([[addr, ADDRESS_LIMIT], [key, KEY_LIMIT]])) return tooMany(c.res);
    if (!answer || !browser) return no(NO);
    const shared = first(f, "shared") === "yes";
    const session = newToken();
    let outcome: "ok" | "clone" | "no";
    try {
      const stored = await store.passkeyLookup(answer.challenge, browser, answer.id);
      const counter = await checkAssertion(where, answer, stored, true);
      outcome = counter === null ? "no" : await store.passkeySessionCreate(answer.challenge, browser, answer.id, counter, session, newToken(), shared);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "WF240") return no("That took too long or was already used. Go back and try again.", 400);
      if (code !== "WF241") throw err;
      outcome = "no";
    }
    if (outcome !== "ok") return no(NO);
    site.limiter.forget(key);
    site.limiter.giveBack(addr);
    site.limiter.giveBack(`passkey challenges ${site.address(c.req)}`);
    const kept = !shared && first(f, "keep") === "yes" && (await store.sessionKeep(session, deviceName(c.req.headers["user-agent"])));
    site.redirect(c.res, site.landing(), { "Set-Cookie": signedInCookie(session, shared, kept) });
  });

  site.open("GET", /^\/login\/code$/, async (c) => site.formPage(c.res, 200, "Sign in with a backup code", (t) => view.codeLoginPage(t)));
  site.open("POST", /^\/login\/code$/, async (c) => {
    const f = await site.openForm(c);
    if (!f) return;
    const clean = (s: string) => s.replaceAll("\u0000", "");
    const company = clean((first(f, "company") ?? "").trim().toLowerCase().slice(0, 64));
    const email = clean((first(f, "email") ?? "").trim().toLowerCase().slice(0, 300));
    const addr = `address ${site.address(c.req)}`;
    const here = `account ${JSON.stringify([company, email])} from ${addr}`;
    // No cap over all addresses: a backup code cannot be guessed, and others' wrong passwords must not keep it out.
    if (!site.limiter.take([[addr, ADDRESS_LIMIT], [here, KEY_LIMIT]])) {
      await site.refuse(c.req, company);
      return tooMany(c.res);
    }
    const shared = first(f, "shared") === "yes";
    const session = newToken();
    if (!(await store.codeLogin(company, email, codeHash(first(f, "code") ?? ""), session, newToken(), shared))) {
      await store.loginFailed(company, "wrong");
      return site.formPage(c.res, 401, "Sign in with a backup code", (t) => view.codeLoginPage(t, html`<p class="warn">Wrong company, email or code.</p>`));
    }
    site.limiter.forget(here);
    site.known(here);
    site.limiter.giveBack(addr);
    site.redirect(c.res, at() ? "/devices?code=1" : site.landing(), { "Set-Cookie": signedInCookie(session, shared) });
  });

  // ---- my devices ----------------------------------------------------------------
  const NOTICES: Record<string, Safe> = {
    offer: html`<p class="note">Add this device now and next time sign in with your fingerprint, face or PIN.</p>`,
    code: html`<p class="warn">You signed in with a backup code. Add a new device now, and remove the one you lost. You have 5 minutes before you are asked to confirm it is you.</p>`,
    added: html`<p class="ok">The device was added.</p>`,
  };
  const need = (c: SignedPasskeyCtx, handler: (where: Where) => Promise<void>) => {
    const where = at();
    return where ? handler(where) : Promise.resolve(gone(c.res));
  };
  const devices = async (c: SignedPasskeyCtx, notice?: Safe, status = 200) => site.show(c, "My devices", view.devicesPage(c.me, await store.passkeyMine(c.session), notice), status);

  site.signed("GET", /^\/devices$/, (c) => need(c, async () => {
    const which = Object.keys(NOTICES).find((k) => c.url.searchParams.has(k));
    await devices(c, which ? NOTICES[which] : undefined);
  }));
  site.signed("POST", /^\/devices\/add-start$/, (c) => need(c, async () => {
    await store.passkeyMayAdd(c.session);
    await site.show(c, "Add a device", view.addPage(c.me.csrf, await store.passkeyMine(c.session)));
  }));
  site.signed("GET", /^\/devices\/first$/, (c) => need(c, async () => {
    const mine = await store.passkeyMine(c.session);
    if (!mine.enrolOnly) return site.redirect(c.res, "/devices");
    site.bare(c, "Add a passkey", html`<p>Your company signs you in with a passkey. Add one now; until then nothing else is open.</p>${view.addPage(mine.csrf, mine)}`);
  }), true);
  site.signed("POST", /^\/devices\/options$/, (c) => need(c, async (where) => {
    const challenge = newToken();
    await store.passkeyChallenge(c.session, "register", challenge);
    const mine = await store.passkeyMine(c.session);
    json(c.res, await creationOptions(where, { challenge, handle: mine.handle, userName: mine.email, displayName: mine.name, exclude: mine.exclude }));
  }), true);

  const ADD_REFUSED: Record<string, string> = {
    WF240: "That took too long or was already used. Try again.",
    WF242: "That device is already registered, or you have ten already.",
    WF247: "This is a shared computer: no passkey is saved here.",
    WF153: "Give the device a name of 1 to 60 characters.",
  };
  site.signed("POST", /^\/devices\/add$/, (c) => need(c, async (where) => {
    const mine = await store.passkeyMine(c.session);
    const refuse = (text: string) => site.bare(c, "Add a device", view.addPage(mine.csrf, mine, text), 400);
    const answer = readAnswer(first(c.form, "response"));
    if (!answer) return refuse("Nothing was added. Try again.");
    try {
      await store.passkeyTakeRegister(c.session, answer.challenge);
      const made = await checkCreation(where, answer);
      if (!made) return refuse("Nothing was added: the answer from the device was not accepted.");
      await store.passkeyAdd(c.session, answer.challenge, made.id, made.publicKey, made.counter, made.transports, first(c.form, "name") ?? "");
    } catch (err) {
      const why = ADD_REFUSED[(err as { code?: string }).code ?? ""];
      if (!why) throw err;
      return refuse(why);
    }
    site.redirect(c.res, mine.enrolOnly ? "/" : "/devices?added=1");
  }), true);

  site.signed("POST", new RegExp(`^\\/devices\\/${UUID}\\/remove$`), (c) => need(c, async () => {
    try {
      await store.passkeyRemove(c.session, c.params[0]!);
    } catch (err) {
      if ((err as { code?: string }).code !== "WF248") throw err;
      return devices(c, html`<p class="warn">That is your only device and your company requires a passkey. Add another first.</p>`, 409);
    }
    site.redirect(c.res, "/devices");
  }));
  site.signed("POST", /^\/devices\/codes$/, (c) => need(c, async () => {
    const codes = makeCodes();
    await store.codesMake(c.session, codes.map(codeHash));
    await site.show(c, "Backup codes", view.codesPage(codes));
  }));

  // ---- confirm it is me ----------------------------------------------------------
  site.signed("POST", /^\/devices\/confirm\/options$/, (c) => need(c, async (where) => {
    const action = first(c.form, "fresh_action") ?? "";
    const target = first(c.form, "fresh_target") ?? "";
    if (!named(action, target)) throw new BadRequest("which action?");
    const challenge = newToken();
    await store.passkeyChallenge(c.session, "fresh", challenge, action, target);
    json(c.res, await requestOptions(where, challenge, (await store.passkeyMine(c.session)).exclude));
  }));

  // ---- the company's rule --------------------------------------------------------
  // Where passkeys are off the page holds only the rule about staying signed in.
  const rules = async (c: SignedPasskeyCtx, notice?: Safe, status = 200) => {
    const allowed = await store.keepRule(c.session); // first: it says who may see the page
    const passkeys = at() ? view.rulesPage(c.me, await store.signinRules(c.session), notice) : "";
    await site.show(c, "Sign-in rules", html`${passkeys}${keepRuleSection(c.me.csrf, allowed)}`, status);
  };
  site.signed("GET", /^\/sign-in-rules$/, (c) => rules(c));
  site.signed("POST", /^\/sign-in-rules\/keep$/, async (c) => {
    const allow = first(c.form, "allow");
    if (allow !== "yes" && allow !== "no") throw new BadRequest("say yes or no");
    await store.setKeepRule(c.session, allow === "yes");
    site.redirect(c.res, "/sign-in-rules");
  });
  site.signed("POST", /^\/sign-in-rules$/, (c) => need(c, async () => {
    try {
      await store.setSigninRules(c.session, first(c.form, "rule") ?? "");
    } catch (err) {
      if ((err as { code?: string }).code !== "WF244") throw err;
      return rules(c, html`<p class="warn">Not changed: every admin needs a passkey before the rule can be made stricter.</p>`, 409);
    }
    site.redirect(c.res, "/sign-in-rules");
  }));
}

/**
 * The confirmation that came with a submitted form. true: recorded, carry on with the action.
 * The database takes it only for the action and thing it names.
 */
export async function confirmFresh(site: Pick<PasskeySite, "store" | "limiter" | "passwords" | "passkeys" | "run">, c: SignedPasskeyCtx): Promise<boolean> {
  const { store } = site;
  const action = first(c.form, "fresh_action") ?? "";
  const target = first(c.form, "fresh_target") ?? "";
  if (!named(action, target)) return false;
  const p = site.passkeys();
  const answerText = first(c.form, "fresh_response");
  try {
    if (answerText !== undefined) {
      const answer = readAnswer(answerText);
      if (!p.on || !answer) return false;
      const stored = await store.passkeyConfirmKey(c.session, answer.challenge, answer.id);
      const counter = await checkAssertion(p, answer, stored, false);
      return counter !== null && (await store.passkeyConfirmed(c.session, answer.challenge, answer.id, counter, action, target)) === "ok";
    }
    const key = `password ${c.me.userId}`;
    if (!site.limiter.take([[key, KEY_LIMIT]])) return false;
    const hash = await store.myPasswordHash(c.session);
    if (!(await site.run(() => site.passwords.verify((first(c.form, "fresh_password") ?? "").slice(0, 1024), hash)))) return false;
    await store.passwordConfirmed(c.session, hash, action, target, !p.on);
    site.limiter.forget(key);
    return true;
  } catch (err) {
    if (["WF240", "WF241", "WF246"].includes((err as { code?: string }).code ?? "")) return false;
    throw err;
  }
}
