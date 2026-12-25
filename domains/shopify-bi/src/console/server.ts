import { randomBytes } from "node:crypto";
import { ImprovementStore } from "../../../../src/improve/store.ts";
import { rename, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import type { Pool } from "pg";
import { ALL_BI_PERMISSIONS, ClientConfig, type ClientRegistry } from "../clients.ts";
import { formatInr } from "../compute/metric.ts";
import { mask, renderTemplate, WHATSAPP_TEMPLATES } from "../fakes/messaging.ts";
import type { BiHost } from "../host.ts";
import { addDays } from "../model.ts";
import { isoWeek, localDay, weekdayOf } from "../scheduler.ts";
import { costSummary, formatUsd, isTestRun, verifierCounts } from "./summaries.ts";
import { LoginLimiter, Sessions, sameToken, verifyPassword, type Operator, type Session } from "./auth.ts";
import { BadRequest, first, readForm, readMultipart, TooLarge } from "./body.ts";
import { RefusalLog } from "../../../../src/console/refusals.ts";
import { clientAddress, limitKey } from "../../../../src/console/client-address.ts";
import { cookieName, HSTS, readCookies } from "../../../../src/console/cookies.ts";
import { OwnerSignin, type SigninCtx } from "../../../../src/console/owner-signin.ts";
import { passkeys as passkeysAt, type Passkeys } from "../../../../src/passkeys/config.ts";
import { PASSKEY_SCRIPT_TAG } from "../../../../src/passkeys/script.ts";
import { stopBanner, stopPages } from "../../../../src/console/stop-pages.ts";
import type { ContactSecret } from "../../../../src/core/keyed-hash.ts";
import { applyReturns, checkCsvFile, combineImports, IMPORT_LIMIT_BYTES, ImportError, importOrders, importReturns, NeedsConfirmation, parseCsv, SOURCE_LABEL, type ImportedOrders, type ImportedReturns, type OrderMapping } from "./csv-import.ts";
import { FIELD_LABEL, ORDER_FIELDS, REQUIRED_FIELDS, suggestField, type OrderField } from "./csv-values.ts";
import { sectionAvailability } from "../report/sections.ts";
import { stampText } from "../../../../src/quality/verification.ts";
import { cacheDrop, cacheHitRate } from "../../../../src/quality/routing.ts";
import * as db from "./db.ts";
import { CONSOLE_CSS, CONSOLE_FONTS, consoleFont } from "../../../../src/console/look/assets.ts";
import { greeting, homeBody } from "../../../../src/console/home.ts";
import { ownerName } from "../../../../src/console/owner-name.ts";
import { CLOSED_PAGE, companySight, NOT_SHOWN } from "../../../../src/console/db.ts";
import { refreshClient } from "./host-builder.ts";
import { csrfField, esc, html, layout, maskPhones, table, untrusted, type Safe } from "./html.ts";
import type { TestRunner } from "./test-runs.ts";
import { firstSegments, validatePages, type DomainPages, type PageContext } from "../../../../src/console/pages.ts";

/**
 * The operator console (ADR-0025): one trusted operator, localhost by
 * default, server-rendered pages with no JavaScript. Every page but the login
 * page needs a session; every state-changing request needs the session's
 * CSRF token and a same-origin Origin header, and is audited. Decisions go
 * through the existing database paths as wf_human; nothing is approved
 * automatically; test runs can never send.
 */
export type ConsoleOptions = {
  pool: Pool;
  clients: ClientRegistry;
  /** Where client registry files are written (validated id + ".json"; nothing taken from user file names). */
  clientsDir: string;
  operator: Operator;
  host: BiHost;
  testRunner: TestRunner;
  secureCookies?: boolean;
  /** A proxy on this computer stands in front: its X-Forwarded-For says whose request it is. */
  trustProxy?: boolean;
  /** ADR-0045: the key for customer references. Without it an export with customer ids is refused. */
  customerKey?: ContactSecret | null;
  /** Extra host names the console may be reached under (review C3); the bound address and localhost are always allowed. */
  allowedHosts?: string[];
  /** ADR-0054: the address the owner types (for passkeys) and, if not its host name, the RP ID. */
  publicUrl?: string;
  rpId?: string;
  limiter?: LoginLimiter;
  sessions?: Sessions;
  now?: () => Date;
  /** Other domains' pages (ADR-0033), passed in by a composition root; never imported by this domain. */
  pages?: DomainPages[];
};

type Ctx = { req: IncomingMessage; res: ServerResponse; url: URL; session: Session | null; params: string[]; stopped?: Safe | null; badges?: Record<string, number> };
type Handler = (c: Ctx) => Promise<void>;

const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  // same-origin, not no-referrer: with no-referrer browsers send "Origin: null" on form posts,
  // which the same-origin check (rightly) refuses. Found by the browser test.
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
};

function cookies(req: IncomingMessage, secure: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, value] of readCookies(req, secure)) {
    // Review C4: cookies are not port-scoped, so any program on this machine can
    // set one for 127.0.0.1. A malformed one is ignored, never an error.
    try {
      out.set(name, decodeURIComponent(value));
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * The Runs page state (review C15): a run whose report was verified but whose
 * send a person rejected is "verified; send rejected", not "failed".
 */
export function runState(status: string, tasks: Array<{ status: string; cancel: string | null }>): string {
  if (status === "COMPLETED") return "done";
  const rejected = tasks.some((t) => t.status === "CANCELLED" && (t.cancel ?? "").startsWith("send rejected"));
  if (rejected && tasks.some((t) => t.status === "COMPLETED")) return "verified; send rejected";
  if (status === "FAILED" || status === "CANCELLED") return "failed";
  if (tasks.some((t) => ["CLAIMED", "IN_PROGRESS", "REVIEW"].includes(t.status))) return "running";
  if (tasks.some((t) => t.status === "BLOCKED")) return "waiting for a person";
  return "scheduled";
}

/** An orders upload waiting for its column mapping (in memory, 30 minutes, the uploading operator only). */
type PendingUpload = { client: string; text: string; fileName: string; discard: boolean; operator: string; headers: string[]; sample: string[][]; at: number };
const PENDING_MS = 30 * 60_000;
const sameHeaders = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Any 127.x.y.z address, ::1 or localhost (review C4). */
export function isLoopback(host: string): boolean {
  if (host === "localhost" || host === "::1") return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return !!m && m.slice(1).every((x) => Number(x) <= 255);
}

/** ADR-0084: "The town / Simple page", at the top of every page. */
const viewSwitch = (path: string) => html`<p class="back views"><a href="/town">The town</a><a href="/simple"${path === "/" || path === "/simple" ? html` aria-current="page"` : ""}>Simple page</a></p>`;

export class ConsoleServer {
  readonly o: Required<Omit<ConsoleOptions, "now">> & { now: () => Date };
  readonly server: Server;
  private hosts = new Set<string>();
  private passkeys: Passkeys = { on: false, why: "the console is not listening yet" };
  private readonly signin: OwnerSignin;
  /** Refusals that need no sign-in: counted and summarised, not one audit row each (ADR-0045). */
  private readonly refusals: RefusalLog;
  private readonly routes: Array<{ method: string; path: RegExp; auth: boolean; handler: Handler }> = [];

  constructor(o: ConsoleOptions) {
    this.o = { secureCookies: false, trustProxy: false, customerKey: null, allowedHosts: [], limiter: new LoginLimiter({ perNewKey: 1 }), sessions: new Sessions(), now: () => new Date(), pages: [], publicUrl: "", rpId: "", ...o };
    // ADR-0051: the stop switch is part of every console, whichever domains it hosts.
    this.o.pages = [stopPages(this.o.pool, { clients: () => this.o.clients.all().map((c) => c.id) }), ...this.o.pages];
    this.refusals = new RefusalLog((action, address, detail) => db.audit(this.o.pool, "-", action, address, detail), { now: () => this.o.now().getTime() });
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => this.fail(res, err));
    });
    this.defineRoutes();
    this.signin = this.ownerSignin();
    this.registerDomainPages();
  }

  /** ADR-0033: each domain's pages, under /<domain>/, behind the same login, same-origin and CSRF checks. */
  private registerDomainPages(): void {
    const core = [...this.routes];
    validatePages(this.o.pages, (path) => core.some((r) => r.path.test(path)), firstSegments(core.map((r) => r.path)));
    for (const p of this.o.pages) {
      for (const r of p.routes) {
        this.route(r.method, r.path, async (c) => {
          const ctx: PageContext = {
            url: c.url,
            params: c.params,
            operator: this.op(c),
            csrf: c.session!.csrf,
            page: (title, body, status = 200) => this.page(c, title, body, status),
            json: (body) => {
              c.res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/json; charset=utf-8", "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'" });
              c.res.end(JSON.stringify(body));
            },
            redirect: (to) => this.redirect(c.res, to),
            download: (name, data) => {
              c.res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${name.replace(/[^A-Za-z0-9._-]/g, "_")}"`, "Content-Security-Policy": "default-src 'none'; sandbox", "Content-Length": String(data.length) });
              c.res.end(data);
            },
            form: () => this.form(c),
            multipart: async (limit) => {
              const m = await readMultipart(c.req, limit);
              return (await this.checkCsrf(c, m.fields.get("_csrf"))) ? m : null;
            },
            audit: (action, target, details) => db.audit(this.o.pool, this.op(c), action, target, details),
            headers: c.req.headers,
            respond: (status, headers, body) => {
              c.res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
              c.res.end(body);
            },
          };
          await r.handler(ctx);
        });
      }
    }
  }
  /** ADR-0054: passkeys, backup codes and the fresh check for the owner. */
  private ownerSignin(): OwnerSignin {
    return new OwnerSignin({
      pool: this.o.pool,
      operator: this.o.operator,
      passkeys: () => this.passkeys,
      secure: this.o.secureCookies,
      limiter: this.o.limiter,
      trustProxy: this.o.trustProxy,
      verifyPassword,
      cookies: (req) => cookies(req, this.o.secureCookies),
      route: (method, path, handler, auth) => this.route(method, path, (c) => handler(c as SigninCtx), auth),
      page: (c, title, body, status) => this.page(c as Ctx, title, body, status),
      send: (res, status, body, headers) => this.send(res, status, body, headers),
      redirect: (res, to, headers) => this.redirect(res, to, headers),
      form: (c) => this.form(c as Ctx),
      endOthers: (keepId) => this.o.sessions.destroyOthers(this.o.operator.username, keepId),
      begin: () => {
        const s = this.o.sessions.create(this.o.operator.username);
        return {
          cookie: this.sessionCookie(s.id, 8 * 3600),
          sessionId: s.id,
          keep: async (c, how) => db.audit(this.o.pool, s.username, "login", clientAddress(c.req, this.o.trustProxy), { with: how }),
          drop: () => this.o.sessions.destroy(s.id),
        };
      },
    });
  }
  /** Whether passkeys work at the console's address, and if not why. */
  passkeyState(): Passkeys {
    return this.passkeys;
  }
  private get extraNav() {
    return [...this.o.pages.flatMap((p) => p.nav), ["/devices", "Sign-in devices"] as const];
  }

  /** Listen on loopback unless told otherwise; a non-loopback bind must be explicit. */
  listen(port: number, host = "127.0.0.1", opts: { allowNonLoopback?: boolean } = {}): Promise<number> {
    if (!isLoopback(host) && !opts.allowNonLoopback) throw new Error(`refusing to listen on ${host}: the console binds to a loopback address unless allowNonLoopback is set`);
    return new Promise((resolve, reject) =>
      this.server.listen(port, host, () => {
        const bound = (this.server.address() as { port: number }).port;
        // Review C3: the Host header must name this console, so a DNS-rebinding
        // page cannot reach it as its own origin.
        const names = [host.includes(":") ? `[${host}]` : host, "localhost", ...this.o.allowedHosts];
        this.hosts = new Set(names.map((n) => `${n.toLowerCase()}:${bound}`));
        for (const n of this.o.allowedHosts) this.hosts.add(n.toLowerCase());
        try {
          this.passkeys = passkeysAt(this.o.publicUrl || `http://${names[0]}:${bound}`, this.o.rpId);
        } catch (err) {
          this.server.close();
          return reject(err);
        }
        resolve(bound);
      }),
    );
  }

  close(): Promise<void> {
    return new Promise<void>((resolve) => this.server.close(() => resolve())).then(() => this.refusals.flush());
  }

  // ---- plumbing ------------------------------------------------------------------
  private send(res: ServerResponse, status: number, body: string, headers: Record<string, string | string[]> = {}): void {
    // Only pages with a passkey button may run the one script.
    const script = body.includes(PASSKEY_SCRIPT_TAG) ? { "Content-Security-Policy": `${SECURITY_HEADERS["Content-Security-Policy"]}; script-src 'self'; connect-src 'self'` } : {};
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS, ...script, ...headers });
    res.end(body);
  }
  private get hasTown() {
    return this.o.pages.some((p) => p.domain === "town");
  }
  private page(c: Ctx, title: string, body: Safe, status = 200, extra: { refreshSeconds?: number; heading?: string } = {}): void {
    const path = c.url.pathname;
    const action = c.req.method === "GET" && ["/", "/simple", "/companies"].includes(path) && this.o.pages.some((p) => p.domain === "companies")
      ? { action: { href: path === "/companies" ? "#add" : "/companies#add", label: "Add a company" } } : {};
    this.send(c.res, status, layout(title, c.stopped ? html`${c.stopped}${body}` : body, { csrf: c.session?.csrf ?? "", user: c.session?.username ?? "", extraNav: this.extraNav, path, badges: c.badges ?? {}, ...action, ...(this.hasTown ? { viewSwitch: viewSwitch(path) } : {}), ...extra }));
  }
  /** What waits, for the menu. A count that cannot be read is left out: it never stops a page (the stop switch least of all). */
  private async badges(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    const add = (href: string, n: number) => void (out[href] = (out[href] ?? 0) + n);
    await Promise.all(this.o.pages.flatMap((p) => [
      p.needsMe?.().then((all) => all.forEach((w) => add(w.href, w.count)), () => {}),
      p.badge?.().then((all) => Object.entries(all).forEach(([href, n]) => add(href, n)), () => {}),
    ]));
    return out;
  }
  private redirect(res: ServerResponse, to: string, headers: Record<string, string | string[]> = {}): void {
    res.writeHead(303, { Location: to, ...SECURITY_HEADERS, ...headers });
    res.end();
  }
  private fail(res: ServerResponse, err: unknown): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof TooLarge) return this.send(res, 413, layout("Too large", html`<p class="warn">${err.message}.</p>`));
    if (err instanceof BadRequest) return this.send(res, 400, layout("Bad request", html`<p class="warn">${err.message}.</p>`));
    // A number too big, an id that is none, a null byte: the database refused what was typed, nothing broke.
    if (["22021", "22P02", "22003"].includes((err as { code?: string }).code ?? "")) return this.send(res, 400, layout("Bad request", html`<p class="warn">Something in the form or the address is not valid. Nothing was changed.</p>`));
    // Review C15: never show internals. The error goes to stderr, phone-masked; the page is generic.
    const ref = randomBytes(4).toString("hex");
    console.error(`console error ${ref}: ${maskPhones(String((err as Error)?.stack ?? err)).slice(0, 2000)}`);
    this.send(res, 500, layout("Error", html`<p class="warn">Something went wrong (reference ${ref}). Nothing was changed by this request unless a page said so. The details are in the console's log.</p>`));
  }
  private sessionCookie(value: string, maxAge: number): string {
    return `${cookieName("wfc_session", this.o.secureCookies)}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${this.o.secureCookies ? "; Secure" : ""}`;
  }
  private loginCookie(value: string, maxAge: number): string {
    const secure = this.o.secureCookies;
    // A __Host- cookie must have Path=/.
    return `${cookieName("wfc_login", secure)}=${value}; HttpOnly; SameSite=Strict; Path=${secure ? "/" : "/login"}; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
  }
  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin === undefined) return true; // non-browser clients; the CSRF token still applies
    return origin === `${this.o.secureCookies ? "https" : "http"}://${req.headers.host}`;
  }
  private route(method: string, path: RegExp, handler: Handler, auth = true): void {
    this.routes.push({ method, path, auth, handler });
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.o.secureCookies) res.setHeader("Strict-Transport-Security", HSTS);
    if (!this.hosts.has(String(req.headers.host ?? "").toLowerCase())) return this.send(res, 421, layout("Wrong host", html`<p class="warn">This console is not served under that host name.</p>`));
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://console.local");
    } catch {
      return this.send(res, 400, layout("Bad request", html`<p class="warn">That address could not be read.</p>`));
    }
    const sid = cookies(req, this.o.secureCookies).get("wfc_session");
    // ADR-0084: the town's feed is asked again and again by itself, so it does not count as the owner being there.
    const session = this.o.sessions.get(sid, url.pathname !== "/town/feed");
    for (const r of this.routes) {
      if (r.method !== req.method) continue;
      const m = r.path.exec(url.pathname);
      if (!m) continue;
      const c: Ctx = { req, res, url, session, params: m.slice(1) };
      if (r.auth) {
        // Login required for everything but the login page and the stylesheet.
        if (!session) return req.method === "GET" ? this.redirect(res, "/login") : this.send(res, 401, layout("Login required", html`<p class="warn">Log in first.</p>`));
        if (req.method === "POST" && !this.sameOrigin(req)) {
          await db.audit(this.o.pool, session.username, "csrf_rejected", url.pathname, { why: "cross-origin request" });
          return this.send(res, 403, layout("Forbidden", html`<p class="warn">Cross-origin request refused.</p>`));
        }
        // ADR-0051: every page says so while agents are stopped. The town's files and feed are no pages: its page asks itself (ADR-0084).
        if (!/^\/town(\/|$)/.test(url.pathname)) {
          c.stopped = await stopBanner(this.o.pool);
          if (req.method === "GET") c.badges = await this.badges();
        }
      }
      return r.handler(c);
    }
    this.send(res, 404, layout("Not found", html`<p>No such page.</p>`));
  }

  /** CSRF: the session's token must come back with every state-changing form. */
  private async checkCsrf(c: Ctx, token: string | undefined): Promise<boolean> {
    if (c.session && sameToken(token, c.session.csrf)) return true;
    await db.audit(this.o.pool, c.session?.username ?? "-", "csrf_rejected", c.url.pathname, { why: "missing or wrong CSRF token" });
    this.send(c.res, 403, layout("Forbidden", html`<p class="warn">The form token is missing or wrong. Reload the page and try again.</p>`));
    return false;
  }
  private async form(c: Ctx): Promise<Map<string, string[]> | null> {
    const f = await readForm(c.req);
    if (!(await this.checkCsrf(c, first(f, "_csrf")))) return null;
    // ADR-0054: a big action may first ask "confirm it is you".
    return (await this.signin.fresh(c, f)) ? f : null;
  }
  private op(c: Ctx): string {
    return c.session!.username;
  }

  /**
   * One login check at a time, each counted before the next begins: checking a
   * password takes a while, and requests sent together would otherwise all pass
   * the limit before the first failure is counted (security review M1). Once
   * the limit is reached the rest are refused without hashing.
   */
  private logins: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private checkLogin(key: string, user: string, password: string): Promise<"blocked" | { ok: boolean; usernameMatched: boolean }> {
    // Refused before joining the line, and the line is bounded: new addresses may still try when the overall cap is reached.
    if (this.o.limiter.blocked(key) || this.waiting >= 100) return Promise.resolve("blocked");
    this.waiting++;
    const mine = this.logins.then(async () => {
      if (this.o.limiter.blocked(key)) return "blocked" as const;
      // Review C11: the password check always runs, so timing does not reveal the
      // username; the audit records only whether the username matched.
      const usernameMatched = sameToken(user, this.o.operator.username);
      const passwordOk = await verifyPassword(password, this.o.operator.passwordHash);
      const ok = usernameMatched && passwordOk;
      if (ok) this.o.limiter.succeed(key);
      else this.o.limiter.fail(key);
      return { ok, usernameMatched };
    });
    this.logins = mine.catch(() => {}).finally(() => this.waiting--);
    return mine;
  }

  /** The plain home: greeting, what needs the owner, the companies, their work, then the console's own approvals. */
  private async simpleHome(c: Ctx): Promise<void> {
      const [approvals, blocked, gates, problems, maybe, imp] = await Promise.all([db.pendingApprovals(this.o.pool), db.blockedTasks(this.o.pool), db.pendingGatePromotions(this.o.pool), db.problemReports(this.o.pool), db.maybeSent(this.o.pool), db.improvements(this.o.pool)]);
      const weekAgo = Date.now() - 7 * 86_400_000;
      // Add-on C: the system recommends; a person applies every new rule.
      const appliedWeek = imp.changes.filter((x) => x.applied_at && new Date(x.applied_at).getTime() > weekAgo).length;
      const rolledBack = imp.changes.filter((x) => x.status === "rolled_back" && x.ended_at && new Date(x.ended_at).getTime() > weekAgo).length;
      const proposals = imp.changes.filter((x) => x.status === "queued").length;
      const recommended = imp.changes.filter((x) => x.status === "queued" && (x.eval as { recommended?: boolean } | null)?.recommended === true).length;
      const flagged = imp.changes.filter((x) => (x as { flagged_at?: unknown }).flagged_at).length;
      const sight = await companySight(this.o.pool);
      const theirs = sight.closed;
      const waitingForThem = [...new Set(approvals.filter((a) => theirs.has(a.client)).map((a) => a.client))];
      const row = (a: db.PendingApproval) => [html`<a href="/approvals/${a.id}">${a.tool ?? a.kind}</a>`, a.client, untrusted(a.summary), a.requestedAt.toISOString()];
      const mine = approvals.filter((a) => !theirs.has(a.client));
      const reports = mine.filter((a) => a.tool === "send_whatsapp_report" || a.tool === "send_email_report");
      const drafts = mine.filter((a) => a.tool === "send_approved_draft");
      const other = mine.filter((a) => !reports.includes(a) && !drafts.includes(a));
      const esc = blocked.filter((b) => b.reason === "escalated");
      const waiting = blocked.filter((b) => b.reason !== "escalated" && b.reason !== "awaiting_approval");
      // What companies are waiting on the owner for: each set of pages says its own.
      const companies = (await Promise.all(this.o.pages.map((p) => p.needsMe?.() ?? []))).flat().filter((w) => w.count > 0);
      const parts = await Promise.all(this.o.pages.flatMap((p) => (p.home ? [p.home()] : [])));
      const has = reports.length + drafts.length + other.length + maybe.length + problems.length + esc.length + waiting.length + gates.length > 0 || appliedWeek + rolledBack + proposals + flagged > 0;
      const notes = html`
        ${sight.test.size ? html`<p>Your own test companies, shown in full: ${[...sight.test].join(", ")}.</p>` : ""}
        ${waitingForThem.length ? html`<p>Waiting in companies, not shown to you: ${waitingForThem.map((x) => `${x} (${approvals.filter((a) => a.client === x).length})`).join(", ")}.</p>` : ""}`;
      // Reports, sends and tasks of the console's own work: folded away when there is nothing in them.
      const own = html`<details class="fold own"${has ? html` open` : ""}><summary>Approvals, sends and tasks</summary><div class="in">
        <h2>Drafted reports awaiting approval to send</h2>${table(["Action", "Company", "What would be sent", "Requested"], reports.map(row))}
        <h2>Draft sends awaiting approval (win-back, cart reminders)</h2>${table(["Action", "Company", "What would be sent", "Requested"], drafts.map(row))}
        ${other.length ? html`<h2>Other approvals</h2>${table(["Kind", "Company", "Summary", "Requested"], other.map(row))}` : ""}
        ${appliedWeek || rolledBack || proposals || flagged ? html`<p class="warn">Self-improvement: ${String(proposals)} proposal(s) wait for you (${String(recommended)} recommended: passed every check); ${String(appliedWeek)} change(s) applied and ${String(rolledBack)} automatic rollback(s) in the last 7 days; ${String(flagged)} rule(s) flagged because a notice they rest on was withdrawn. <a href="/improvements">Review them</a> (any change can be undone).</p>` : ""}
        <h2>Maybe sent: a person decides (nothing is resent automatically)</h2>${table(["Task", "Company", "Tool", "Attempts", "Decide"], maybe.map((m) => [
          html`<a href="/tasks/${m.task_id}">${m.task_id.slice(0, 8)}</a>`, m.project_id, m.tool, m.attempts,
          html`<form method="post" action="/maybe-sent/${m.op_key}/decide">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="how you checked (required)" required>
            <button name="outcome" value="sent">It was sent: do not send again</button><button name="outcome" value="not_sent">It was not sent: allow one send</button></form>`,
        ]))}
        <h2>Problems reported by agents</h2>${table(["Task", "Company", "Kind", "Detail", "Resolve"], problems.map((p) => [
          html`<a href="/tasks/${p.task_id}">${p.task_id.slice(0, 8)}</a>`, p.project_id, p.kind, theirs.has(p.project_id) ? NOT_SHOWN : untrusted(p.detail),
          html`<form method="post" action="/problems/${String(p.id)}/resolve">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="what you did (required)" required><button>Resolved</button></form>`,
        ]))}
        <h2>Escalated tasks</h2>${table(["Task", "Company", "Kind", "Best attempt", "Why"], esc.map((b) => [
          html`<a href="/tasks/${b.taskId}">${theirs.has(b.projectId) ? "task" : b.description.slice(0, 60)}</a>`, b.projectId, b.escalation?.kind ?? "escalated",
          b.escalation?.bestVersion ? `output v${b.escalation.bestVersion}` : "-", theirs.has(b.projectId) ? NOT_SHOWN : untrusted((b.escalation?.reasons ?? [b.detail ?? ""]).join("; ").slice(0, 600)),
        ]))}
        ${waiting.length ? html`<h2>Other blocked tasks</h2>${table(["Task", "Company", "Reason", "Detail"], waiting.map((b) => [html`<a href="/tasks/${b.taskId}">${theirs.has(b.projectId) ? "task" : b.description.slice(0, 60)}</a>`, b.projectId, b.reason, theirs.has(b.projectId) ? NOT_SHOWN : untrusted(b.detail ?? "")]))}` : ""}
        <h2>Rules that only warn, ready to start blocking</h2>${table(["Rule", "Evidence", "Requested by", "Decide"], gates.map((g) => [
          g.gate, untrusted(g.evidence), g.requestedBy,
          html`<form method="post" action="/gates/${g.id}/decide">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="note (required)" required>
            <button name="decision" value="APPROVED">Start blocking</button><button name="decision" value="REJECTED">Keep only warning</button></form>`,
        ]))}</div></details>`;
      this.page(c, "Home", homeBody({ waiting: companies, parts, notes, own }), 200, { heading: greeting(ownerName()) });
  }

  // ---- routes ---------------------------------------------------------------------
  private defineRoutes(): void {
    this.route("GET", /^\/static\/console\.css$/, async ({ res }) => {
      res.writeHead(200, { "Content-Type": "text/css; charset=utf-8", ...SECURITY_HEADERS, "Cache-Control": "max-age=300" });
      res.end(CONSOLE_CSS);
    }, false);
    for (const file of CONSOLE_FONTS) {
      this.route("GET", new RegExp(`^\\/static\\/fonts\\/${file.replaceAll(".", "\\.")}$`), async ({ res }) => {
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "font/woff2", "Cache-Control": "max-age=86400" });
        res.end(consoleFont(file));
      }, false);
    }

    // ---- login ----
    this.route("GET", /^\/login$/, async (c) => {
      const token = randomBytes(24).toString("base64url");
      const extra = this.signin.loginExtras();
      this.send(c.res, 200, layout("Log in", html`${extra.before}<form method="post" action="/login"><input type="hidden" name="login_token" value="${token}">
        <label>Username <input type="text" name="username" autocomplete="username" required></label>
        <label>Password <input type="password" name="password" autocomplete="current-password" required></label><button>Log in</button></form>${extra.after}`, { welcome: true }), {
        "Set-Cookie": this.loginCookie(token, 600),
      });
    }, false);
    this.route("POST", /^\/login$/, async (c) => {
      const f = await readForm(c.req, 8 * 1024);
      const address = clientAddress(c.req, this.o.trustProxy);
      const key = limitKey(address);
      if (!sameToken(first(f, "login_token"), cookies(c.req, this.o.secureCookies).get("wfc_login") ?? "\u0000") || !this.sameOrigin(c.req)) {
        await this.refusals.record("login_csrf_rejected", key);
        return this.send(c.res, 403, layout("Forbidden", html`<p class="warn">The login form expired. <a href="/login">Try again</a>.</p>`));
      }
      const user = first(f, "username") ?? "";
      const login = await this.checkLogin(key, user, first(f, "password") ?? "");
      if (login === "blocked") {
        await this.refusals.record("login_rate_limited", key);
        return this.send(c.res, 429, layout("Too many attempts", html`<p class="warn">Too many failed logins. Wait 15 minutes.</p>`), { "Retry-After": "900" });
      }
      if (!login.ok) {
        await this.refusals.record("login_failed", key, login.usernameMatched);
        return this.send(c.res, 401, layout("Log in", html`<p class="warn">Wrong username or password.</p><p><a href="/login">Try again</a></p>`));
      }
      if (await this.signin.passkeyRequired()) {
        await db.audit(this.o.pool, user, "login_needs_passkey", address);
        return this.send(c.res, 401, layout("Log in", html`<p class="warn">A passkey is registered for this console, so the password alone no longer signs in. Use your passkey or a backup code.</p><p><a href="/login">Back</a></p>`));
      }
      const s = this.o.sessions.create(user);
      await db.audit(this.o.pool, user, "login", address);
      this.redirect(c.res, "/", { "Set-Cookie": [this.sessionCookie(s.id, 8 * 3600), this.loginCookie("", 0)] });
    }, false);
    this.route("POST", /^\/logout$/, async (c) => {
      if (!(await this.form(c))) return;
      this.o.sessions.destroy(c.session!.id);
      await db.audit(this.o.pool, this.op(c), "logout", "-");
      this.redirect(c.res, "/login", { "Set-Cookie": this.sessionCookie("", 0) });
    });

    // ---- 1. home ----
    // The plain home has an address of its own, so that another home (the town) can take "/" in one line.
    // ADR-0084: THE OWNER LANDS IN THE TOWN. The one line: a browser asking for "/" goes to the town; "/simple" is the same home in words.
    this.route("GET", /^\/$/, async (c) => (this.hasTown && /text\/html/.test(c.req.headers.accept ?? "") ? this.redirect(c.res, "/town?start") : this.simpleHome(c)));
    this.route("GET", /^\/simple$/, (c) => this.simpleHome(c));
    this.route("POST", /^\/gates\/(\d+)\/decide$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const decision = first(f, "decision");
      const note = (first(f, "note") ?? "").trim();
      if ((decision !== "APPROVED" && decision !== "REJECTED") || !note) return this.page(c, "Rule decision", html`<p class="warn">Choose a decision and give a note.</p>`, 400);
      await db.decideGate(this.o.pool, Number(c.params[0]), decision, note, this.op(c));
      await db.audit(this.o.pool, this.op(c), "gate_decided", `request ${c.params[0]}`, { decision });
      this.redirect(c.res, "/");
    });

    // ---- 2. approval view ----
    this.route("GET", /^\/approvals\/([0-9a-f-]{36})$/, async (c) => {
      const a = await db.approvalDetail(this.o.pool, c.params[0]!);
      if (!a) return this.page(c, "Approval", html`<p>No such approval.</p>`, 404);
      if (await this.closed(c, a.client)) return;
      const v = (a.view ?? {}) as Record<string, unknown>;
      const stale = a.tool === "send_approved_draft" ? await this.proposalStale(a) : null;
      const verifier = a.verifier
        ? html`<p class="${a.verifier.decision === "pass" ? "ok" : "warn"}">Check: <b>${a.verifier.decision}</b> on report output v${a.verifier.outputVersion}</p><ul>${a.verifier.reasons.map((r) => html`<li>${untrusted(r)}</li>`)}</ul>`
        : html`<p class="warn">No check result found for this report.</p>`;
      const recipients = Array.isArray(v.recipients) ? (v.recipients as Array<{ customerId: string; recipient: string; body: string }>) : null;
      const pending = a.status === "PENDING" && !a.voided;
      this.page(c, "Approval", html`
        <table><tbody>
          <tr><th>Company</th><td>${a.client}</td></tr><tr><th>Action</th><td>${a.tool ?? a.kind}</td></tr>
          <tr><th>Template</th><td>${String(v.template ?? "-")}</td></tr>
          <tr><th>Recipient</th><td>${maskPhones(String(v.recipient ?? (recipients ? `${v.recipientCount} customers (listed below)` : "-")))}</td></tr>
          <tr><th>Report</th><td>${v.reportType ? `${v.reportType} ${v.period}, report v${v.reportVersion ?? "?"}, page v${v.pageVersion ?? "-"}` : v.proposalKey ? `proposal ${v.proposalKey} v${v.proposalVersion} (latest v${v.latestProposalVersion})` : "-"}</td></tr>
          <tr><th>Status</th><td>${a.status}${a.voided ? ` (VOID: ${a.voided.reason})` : ""}${a.used ? `, sent ${a.used.at.toISOString()}` : ""}</td></tr>
          ${a.decidedOperator ? html`<tr><th>Decided</th><td>by ${a.decidedOperator} at ${a.decidedAt?.toISOString()}${a.decidedContentHash ? `, content ${a.decidedContentHash}` : ""}${a.rationale ? html`: ${untrusted(a.rationale)}` : ""}</td></tr>` : ""}
          <tr><th>Content hash</th><td><code>${a.contentHash ?? "-"}</code></td></tr>
        </tbody></table>
        <h2>Exact message</h2><pre>${untrusted(String(v.body ?? a.summary))}</pre>
        ${recipients ? html`<h2>Recipients (all ${String(recipients.length)})</h2>${table(["Customer", "Recipient", "Message"], recipients.map((r) => [r.customerId, maskPhones(r.recipient), untrusted(r.body)]))}` : ""}
        <h2>Check result for this report</h2>${verifier}
        ${stale ? html`<p class="warn">${stale}</p>` : ""}
        ${pending && !a.actionApproval ? html`
          <form method="post" action="/approvals/${a.id}/decide">${csrfField(c.session!.csrf)}
            <p>${a.kind === "accept_with_caveats" ? (a.bestVersion !== null ? `Accept version ${a.bestVersion} with caveats (the attempt with the fewest unmet criteria). The task completes as accepted with caveats.` : "There is no attempt to accept.") : `Approve: ${a.kind}.`}</p>
            <label>Note (required: what you checked and why it is acceptable) <input type="text" name="note" required></label><button>Approve</button></form>` : ""}
        ${pending && a.actionApproval && !stale ? html`
          <form method="post" action="/approvals/${a.id}/approve">${csrfField(c.session!.csrf)}<input type="hidden" name="content_hash" value="${a.contentHash ?? ""}"><button>Approve this exact message</button></form>
          ${a.tool === "send_approved_draft" ? html`<p><a href="/approvals/${a.id}/edit">Edit the draft</a></p>` : html`<p>Edit: report messages come from an approved template and the verified report, so they are not edited here. Reject, then re-run the report.</p>`}` : ""}
        ${pending ? html`<form method="post" action="/approvals/${a.id}/reject">${csrfField(c.session!.csrf)}<label>Reason (required) <input type="text" name="reason" required></label><button>Reject</button></form>` : ""}`);
    });
    this.route("POST", /^\/approvals\/([0-9a-f-]{36})\/approve$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      if (await this.closedApproval(c)) return;
      const hash = first(f, "content_hash") ?? "";
      if (!/^[0-9a-f]{64}$/.test(hash)) return this.page(c, "Approve", html`<p class="warn">Missing content hash. Reload the approval.</p>`, 400);
      let res: { approved: boolean; signoffs: number; required: number };
      try {
        res = await db.approve(this.o.pool, c.params[0]!, hash, this.op(c));
      } catch (err) {
        await db.audit(this.o.pool, this.op(c), "approve_refused", c.params[0]!, { error: String((err as Error).message).slice(0, 200) });
        return this.page(c, "Not approved", html`<p class="warn">Not approved: ${maskPhones((err as Error).message)}</p><p><a href="/approvals/${c.params[0]!}">Back</a></p>`, 409);
      }
      if (!res.approved) {
        await db.audit(this.o.pool, this.op(c), "signed_off", c.params[0]!, { contentHash: hash, signoffs: res.signoffs, required: res.required });
        return this.page(c, "Signed off", html`<p class="ok">Signed off (${String(res.signoffs)} of ${String(res.required)}). This action's risk needs sign-offs from ${String(res.required)} different people; nothing is sent until then.</p><p><a href="/approvals/${c.params[0]!}">Back</a></p>`, 202);
      }
      await db.audit(this.o.pool, this.op(c), "approved", c.params[0]!, { contentHash: hash });
      this.redirect(c.res, `/approvals/${c.params[0]!}`);
    });
    // ---- batch 6: the self-improvement loop ----
    this.route("GET", /^\/improvements$/, async (c) => {
      const { closed } = await companySight(this.o.pool);
      const all = await db.improvements(this.o.pool, closed);
      const open = <T extends Record<string, any>>(rows: T[]) => rows.filter((x) => !x.project_id || !closed.has(x.project_id));
      const d = { ...all, changes: open(all.changes), notices: open(all.notices) };
      const notShown = all.changes.length - d.changes.length;
      const weekStart = new Date(Date.now() - 7 * 86_400_000);
      const prune = await new ImprovementStore(this.o.pool, "wf_human").pruneReport(weekStart, new Date());
      const evalText = (e: Record<string, any>) => {
        const tp = e.trainingPass;
        const hp = e.heldoutPass;
        return [
          tp ? `training pass ${tp.baseline}% -> ${tp.candidate}% (noise ${tp.noise})` : "",
          hp ? `held-out pass ${hp.baseline}% -> ${hp.candidate}% (noise ${hp.noise})` : "",
          e.heldoutCatchRate ? `catch rate ${e.heldoutCatchRate.baseline} -> ${e.heldoutCatchRate.candidate}` : "",
          e.heldoutFalsePositives ? `false positives ${e.heldoutFalsePositives.baseline} -> ${e.heldoutFalsePositives.candidate}` : "",
          e.costPerReportUsd ? `cost/report $${Number(e.costPerReportUsd.baseline).toFixed(6)} -> $${Number(e.costPerReportUsd.candidate).toFixed(6)}` : "",
          e.vaguer ? "flagged: shorter or vaguer" : "",
        ].filter(Boolean).join("; ");
      };
      const liveText = (ch: Record<string, any>) => (ch.baseline_live ? `before: ${pct(ch.baseline_live.rejectionRate)} rejected, ${pct(ch.baseline_live.firstPassRate)} first pass over ${ch.baseline_live.runs} runs` : "-");
      const pct = (x: number) => `${Math.round(Number(x) * 100)}%`;
      const form = (id: number, action: string, label: string) => html`<form method="post" action="/improvements/${String(id)}/${action}">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="note (required)" required><button>${label}</button></form>`;
      const applied = d.changes.filter((x) => x.status === "applied");
      const queued = d.changes.filter((x) => x.status === "queued");
      const ended = d.changes.filter((x) => ["rolled_back", "undone", "rejected"].includes(x.status));
      const weekAgo = Date.now() - 7 * 86_400_000;
      const recent = d.changes.filter((x) => new Date(x.applied_at ?? x.created_at).getTime() > weekAgo || (x.ended_at && new Date(x.ended_at).getTime() > weekAgo));
      this.page(c, "Rule changes", html`
        <p>The self-improvement loop may propose only prompt wording, report template wording and company notes. It recommends a change only when it improves both the training and the held-out sets beyond noise. You apply every new rule; a rule needs at least 2 occurrences of evidence, stops being used at its sunset unless you re-justify it, and the number of rules is capped (5 per agent, 12 per company, 10 global). You can undo any change.</p>
        ${notShown ? html`<p>${String(notShown)} change(s) about companies' own work are not shown to you.</p>` : ""}
        <h2>Weekly digest</h2><ul>
          <li>Changed: ${String(recent.filter((x) => x.status === "applied").length)} (all applied by a person)</li>
          <li>Reverted: ${String(recent.filter((x) => x.status === "rolled_back" || x.status === "undone").length)}</li>
          <li>Needs a decision: ${String(queued.length)}</li>
          <li>Improved: ${String(recent.filter((x) => x.status === "applied" && x.eval?.trainingPass && x.eval.trainingPass.candidate > x.eval.trainingPass.baseline).length)} changes with a measured gain</li></ul>
        <h2>Applied changes</h2>${table(["Change", "What", "Why", "Evaluation", "Live effect", "Sunset", "Undo"], applied.map((x) => [
          html`#${String(x.id)} ${x.applied_by === "system" ? "automatic" : "by a person"} ${new Date(x.applied_at).toISOString()}${x.flagged_at ? html`<p class="warn">Flagged: ${untrusted(x.flag_reason ?? "")}</p>` : ""}`,
          html`${x.class} ${x.key}${x.project_id ? ` for ${x.project_id}` : " (all companies)"}<pre>${x.proposed_text}</pre>`,
          x.reason, evalText(x.eval ?? {}), liveText(x),
          html`${x.sunset_at ? new Date(x.sunset_at).toISOString().slice(0, 10) : "-"}${x.sunset_at && new Date(x.sunset_at).getTime() <= Date.now() ? html`<p class="warn">Past its sunset: not used until re-justified.</p>` : ""}<form method="post" action="/improvements/${String(x.id)}/rejustify">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="why it should continue (required)" required><input type="number" name="days" min="1" max="90" value="30"><button>Re-justify</button></form>`,
          form(Number(x.id), "undo", "Undo"),
        ]))}
        <h2>Weekly prune report</h2><ul>
          <li>Rules added: ${String(prune.added)}; removed (undone or rolled back): ${String(prune.removed)}; reached their sunset: ${String(prune.sunsetInWindow)}</li>
          <li>Sunset within ${String(7)} days: ${prune.expiringSoon.map((r) => `#${r.changeId} ${r.key}${r.project ? ` for ${r.project}` : ""}`).join(", ") || "none"}</li>
          <li>Past their sunset (not used until re-justified): ${prune.pastSunset.map((r) => `#${r.changeId} ${r.key}${r.project ? ` for ${r.project}` : ""}`).join(", ") || "none"}</li>
          <li>Flagged (a notice they rest on was withdrawn): ${prune.flagged.map((r) => `#${r.changeId} ${r.key}${r.project ? ` for ${r.project}` : ""}`).join(", ") || "none"}</li>
          <li>Close to the rule cap: ${prune.nearCap.map((r) => `${r.project ?? "global"} ${r.rules} of ${r.cap}`).join(", ") || "none"}</li></ul>
        <h2>Proposals waiting for you</h2>${table(["Change", "What", "Why", "Evaluation and reasons it was not applied", "Decide"], queued.map((x) => [
          `#${x.id} ${x.eval?.recommended ? "Recommended (passed every check) " : ""}${new Date(x.created_at).toISOString()}${x.flagged_at ? " (flagged: a notice it rests on was withdrawn)" : ""}`,
          html`${x.class} ${x.key}${x.project_id ? ` for ${x.project_id}` : " (all companies)"}<pre>${x.proposed_text}</pre>`,
          x.reason, `${evalText(x.eval ?? {})}${(x.eval?.reasons ?? []).length ? `. Not applied: ${(x.eval.reasons as string[]).join("; ")}` : ""}`,
          ["prompt_wording", "report_template", "client_note"].includes(x.class) ? html`${form(Number(x.id), "apply", "Apply")}${form(Number(x.id), "reject", "Reject")}` : html`<p>Not changed through this loop (forbidden class): change it through its own path if you agree.</p>${form(Number(x.id), "reject", "Close")}`,
        ]))}
        <h2>Rolled back, undone or rejected</h2>${table(["Change", "What", "Status", "Why"], ended.map((x) => [`#${x.id}`, `${x.class} ${x.key}${x.project_id ? ` for ${x.project_id}` : ""}`, x.status, untrusted(x.rollback_reason ?? "")]))}
        <h2>Weekly trends (report drafts)</h2>${table(["Week", "Runs", "First-pass rate", "Rejection rate", "Escalations", "Your edits", "Cost per report (USD)"], d.trends.map((t) => [
          new Date(t.wk).toISOString().slice(0, 10), t.runs, pct(t.first_pass / t.runs), pct(t.rejected / t.runs), t.escalated, t.edits, Number(t.cost).toFixed(6),
        ]))}
        <h2>Notices (evidence rules rest on)</h2>${table(["Notice", "Company", "Category", "Source", "Recorded", "Withdraw"], d.notices.map((n) => [
          `#${n.id}`, n.project_id, n.category, n.source, new Date(n.recorded_at).toISOString(),
          n.withdrawn_at ? untrusted(`withdrawn: ${n.withdrawn_reason ?? ""}`) : html`<form method="post" action="/notices/${String(n.id)}/withdraw">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="why (required)" required><button>Withdraw</button></form>`,
        ]))}
        <h2>Failures by company and category</h2>${table(["Company", "Category", "Count", "Last"], d.failures.map((f) => [f.project_id, f.category, f.n, new Date(f.last).toISOString()]))}
        <h2>Evaluation sets</h2>${table(["Company", "Set", "Cases"], [...d.cases.map((k) => [k.project_id, k.set_name, k.n]), ...d.heldout.map((h) => [h.project_id, "held-out (not shown to the loop)", h.n])])}`);
    });
    this.route("POST", /^\/improvements\/(\d+)\/(undo|reject|apply)$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      if (await this.closedChange(c)) return;
      const note = (first(f, "note") ?? "").trim().slice(0, 1000);
      if (!note) return this.page(c, "Rule changes", html`<p class="warn">A note is required.</p>`, 400);
      const decision = c.params[1] as "undo" | "reject" | "apply";
      try {
        await db.improvementDecide(this.o.pool, Number(c.params[0]), decision, this.op(c), note);
      } catch (err) {
        return this.page(c, "Rule changes", html`<p class="warn">Not done: ${maskPhones((err as Error).message)}</p><p><a href="/improvements">Back</a></p>`, 409);
      }
      await db.audit(this.o.pool, this.op(c), `improvement_${decision}`, c.params[0]!, { note });
      this.redirect(c.res, "/improvements");
    });
    this.route("POST", /^\/improvements\/(\d+)\/rejustify$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      if (await this.closedChange(c)) return;
      const note = (first(f, "note") ?? "").trim().slice(0, 1000);
      const days = Number(first(f, "days") ?? "30");
      if (!note || !Number.isInteger(days) || days < 1 || days > 90) return this.page(c, "Rule changes", html`<p class="warn">A reason and 1 to 90 days are required.</p>`, 400);
      try {
        await db.rejustifyRule(this.o.pool, Number(c.params[0]), this.op(c), note, days);
      } catch (err) {
        return this.page(c, "Rule changes", html`<p class="warn">Not done: ${maskPhones((err as Error).message)}</p><p><a href="/improvements">Back</a></p>`, 409);
      }
      await db.audit(this.o.pool, this.op(c), "rule_rejustify", c.params[0]!, { note, days });
      this.redirect(c.res, "/improvements");
    });
    this.route("POST", /^\/notices\/(\d+)\/withdraw$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const note = (first(f, "note") ?? "").trim().slice(0, 1000);
      if (!note) return this.page(c, "Rule changes", html`<p class="warn">A reason is required.</p>`, 400);
      const of = await db.noticeProject(this.o.pool, Number(c.params[0]));
      if (of && await this.closed(c, of)) return;
      let n: number;
      try {
        n = await db.withdrawNotice(this.o.pool, Number(c.params[0]), this.op(c), note);
      } catch (err) {
        return this.page(c, "Rule changes", html`<p class="warn">Not done: ${maskPhones((err as Error).message)}</p><p><a href="/improvements">Back</a></p>`, 409);
      }
      await db.audit(this.o.pool, this.op(c), "notice_withdraw", c.params[0]!, { note, flagged: n });
      this.redirect(c.res, "/improvements");
    });
    // ---- batch 5: problem reports and maybe-sent decisions ----
    this.route("POST", /^\/problems\/(\d+)\/resolve$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const note = (first(f, "note") ?? "").trim().slice(0, 2000);
      if (!note) return this.page(c, "Problem", html`<p class="warn">A note is required.</p>`, 400);
      await db.resolveProblem(this.o.pool, Number(c.params[0]), note, this.op(c));
      await db.audit(this.o.pool, this.op(c), "problem_resolved", c.params[0]!, {});
      this.redirect(c.res, "/");
    });
    this.route("POST", /^\/maybe-sent\/([0-9a-f]{64})\/decide$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const outcome = first(f, "outcome");
      const note = (first(f, "note") ?? "").trim().slice(0, 1000);
      if ((outcome !== "sent" && outcome !== "not_sent") || !note) return this.page(c, "Maybe sent", html`<p class="warn">Choose what happened and give a note (how you checked).</p>`, 400);
      await db.decideMaybeSent(this.o.pool, c.params[0]!, outcome, note, this.op(c));
      await db.audit(this.o.pool, this.op(c), "maybe_sent_decided", c.params[0]!, { outcome });
      this.redirect(c.res, "/");
    });
    this.route("POST", /^\/approvals\/([0-9a-f-]{36})\/decide$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      if (await this.closedApproval(c)) return;
      const note = (first(f, "note") ?? "").trim().slice(0, 1000);
      if (!note) return this.page(c, "Approve", html`<p class="warn">A note is required.</p>`, 400);
      let accepted: number | null;
      try {
        ({ accepted } = await db.approveNonAction(this.o.pool, c.params[0]!, note, this.op(c)));
      } catch (err) {
        await db.audit(this.o.pool, this.op(c), "approve_refused", c.params[0]!, { error: String((err as Error).message).slice(0, 200) });
        return this.page(c, "Not approved", html`<p class="warn">Not approved: ${maskPhones((err as Error).message)}</p><p><a href="/approvals/${c.params[0]!}">Back</a></p>`, 409);
      }
      await db.audit(this.o.pool, this.op(c), "approved", c.params[0]!, { note, ...(accepted !== null ? { acceptedVersion: accepted } : {}) });
      this.redirect(c.res, `/approvals/${c.params[0]!}`);
    });
    this.route("POST", /^\/approvals\/([0-9a-f-]{36})\/reject$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      if (await this.closedApproval(c)) return;
      const reason = (first(f, "reason") ?? "").trim();
      if (!reason) return this.page(c, "Reject", html`<p class="warn">A reason is required to reject.</p>`, 400);
      try {
        await db.reject(this.o.pool, c.params[0]!, reason.slice(0, 1000), this.op(c));
      } catch (err) {
        return this.page(c, "Not rejected", html`<p class="warn">Not rejected: ${maskPhones((err as Error).message)}</p><p><a href="/approvals/${c.params[0]!}">Back</a></p>`, 409);
      }
      await db.audit(this.o.pool, this.op(c), "rejected", c.params[0]!, { reason: reason.slice(0, 200) });
      this.redirect(c.res, `/approvals/${c.params[0]!}`);
    });
    this.route("GET", /^\/approvals\/([0-9a-f-]{36})\/edit$/, async (c) => {
      const a = await db.approvalDetail(this.o.pool, c.params[0]!);
      const v = (a?.view ?? {}) as { proposalKey?: string };
      if (a && await this.closed(c, a.client)) return;
      if (!a || a.tool !== "send_approved_draft" || !v.proposalKey) return this.page(c, "Edit", html`<p>Only drafted proposals can be edited.</p>`, 400);
      const doc = await db.latestDocument(this.o.pool, a.client, "proposal", v.proposalKey);
      const p = doc?.content as { recipients: Array<{ customerId: string }>; params: Record<string, string> } | undefined;
      if (!doc || !p) return this.page(c, "Edit", html`<p>The proposal was not found.</p>`, 404);
      const offers = this.o.clients.get(a.client)?.report.offers ?? {};
      this.page(c, `Edit draft ${v.proposalKey}`, html`<form method="post" action="/approvals/${a.id}/edit">${csrfField(c.session!.csrf)}
        <p>Editing writes version ${doc.version + 1}. Any approval of an earlier version becomes void and will not send.</p>
        ${Object.keys(offers).length ? html`<label>Offer <select name="offer">${Object.entries(offers).map(([id, o]) => html`<option value="${id}" ${p.params.code === o.code ? html`selected` : ""}>${o.text} (${o.code})</option>`)}</select></label>` : ""}
        <fieldset><legend>Recipients to keep (you can only remove)</legend>${p.recipients.map((r) => html`<label><input type="checkbox" name="keep" value="${r.customerId}" checked> ${r.customerId}</label>`)}</fieldset>
        <button>Save as version ${doc.version + 1}</button></form>`);
    });
    this.route("POST", /^\/approvals\/([0-9a-f-]{36})\/edit$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const a = await db.approvalDetail(this.o.pool, c.params[0]!);
      const v = (a?.view ?? {}) as { proposalKey?: string };
      if (a && await this.closed(c, a.client)) return;
      if (!a || a.tool !== "send_approved_draft" || !v.proposalKey) return this.page(c, "Edit", html`<p>Only drafted proposals can be edited.</p>`, 400);
      const doc = await db.latestDocument(this.o.pool, a.client, "proposal", v.proposalKey);
      if (!doc) return this.page(c, "Edit", html`<p>The proposal was not found.</p>`, 404);
      const p = structuredClone(doc.content) as { recipients: Array<{ customerId: string }>; params: Record<string, string>; contentHash?: string };
      const keep = new Set(f.get("keep") ?? []);
      p.recipients = p.recipients.filter((r) => keep.has(r.customerId)); // only removal; nothing new can be added
      const offerId = first(f, "offer");
      if (offerId) {
        const offer = this.o.clients.get(a.client)?.report.offers[offerId];
        if (!offer) return this.page(c, "Edit", html`<p class="warn">Unknown offer.</p>`, 400);
        p.params = { ...p.params, offer: offer.text, code: offer.code };
      }
      delete p.contentHash;
      // Review C1: the edit writes a new version, voids every unused approval of
      // this proposal (pending or approved), and lets the waiting task ask again
      // for the new version. The send tool refuses any older version.
      const { version, voided } = await db.editProposal(this.o.pool, a.client, v.proposalKey, { ...p, editedBy: this.op(c) }, this.op(c), `edited from approval ${a.id}`);
      await db.audit(this.o.pool, this.op(c), "draft_edited", `${a.client}:${v.proposalKey}`, { version, recipients: p.recipients.length, voided });
      this.redirect(c.res, `/approvals/${a.id}`);
    });

    // ---- 3. runs ----
    this.route("GET", /^\/runs$/, async (c) => {
      const rows = await db.runs(this.o.pool);
      const state = (r: { status: string; tasks: Array<{ status: string; cancel: string | null }> | null }) => runState(r.status, r.tasks ?? []);
      const why = (ts: Array<{ status: string; blocked: string | null; failure: { reason?: string; detail?: string } | null; cancel: string | null }>) =>
        ts.map((t) => (t.status === "FAILED" ? `failed: ${t.failure?.reason ?? ""} ${t.failure?.detail ?? ""}` : t.status === "CANCELLED" ? `cancelled: ${t.cancel ?? ""}` : t.status === "BLOCKED" ? `blocked: ${t.blocked ?? ""}` : "")).filter(Boolean).join("; ");
      const byClient = new Map<string, typeof rows>();
      for (const r of rows) byClient.set(r.project_id, [...(byClient.get(r.project_id) ?? []), r]);
      const { closed } = await companySight(this.o.pool);
      this.page(c, "Runs", html`${[...byClient.entries()].map(([client, rs]) => html`<h2>${client}</h2>${table(["Schedule", "Period", "State", "Why", "Task"], rs.map((r) => {
        const open = (r.tasks ?? []).find((t: { status: string }) => !["COMPLETED"].includes(t.status)) ?? (r.tasks ?? [])[0];
        return [r.schedule_id, r.period_key, state(r), closed.has(client) ? (why(r.tasks ?? []) ? NOT_SHOWN : "") : untrusted(why(r.tasks ?? []).slice(0, 400)), open ? html`<a href="/tasks/${open.id}">${open.key}</a>` : "-"];
      }))}`)}${rows.length ? "" : html`<p class="empty">No scheduled runs yet.</p>`}`);
    });
    this.route("GET", /^\/tasks\/([0-9a-f-]{36})$/, async (c) => {
      const d = await db.taskDetail(this.o.pool, c.params[0]!);
      if (!d) return this.page(c, "Task", html`<p>No such task.</p>`, 404);
      const t = d.task;
      if ((await companySight(this.o.pool)).closed.has(t.client)) {
        return this.page(c, "Task", html`<p>A company's own work: you see that it ran, failed or waits, not what it says.</p><table><tbody>
          <tr><th>Company</th><td>${t.client}</td></tr><tr><th>Agent</th><td>${t.agent_definition_id}</td></tr><tr><th>Status</th><td>${t.status} ${t.blocked_reason ? `(${t.blocked_reason})` : ""}</td></tr>
          <tr><th>Attempts</th><td>task ${t.task_attempt}, corrections ${t.correction_round}, provider ${t.provider_attempt}</td></tr></tbody></table>
          <h2>Events</h2>${table(["From", "To", "Actor", "At"], d.events.map((e) => [e.from_status ?? "-", e.to_status, e.actor, new Date(e.at).toISOString()]))}`);
      }
      this.page(c, "Task", html`<table><tbody>
          <tr><th>Company</th><td>${t.client}</td></tr><tr><th>Task</th><td>${untrusted(t.description)}</td></tr>
          <tr><th>Agent</th><td>${t.agent_definition_id}</td></tr><tr><th>Status</th><td>${t.status} ${t.blocked_reason ? `(${t.blocked_reason})` : ""}</td></tr>
          <tr><th>Attempts</th><td>task ${t.task_attempt}, corrections ${t.correction_round}, provider ${t.provider_attempt}</td></tr>
          <tr><th>Failure or block</th><td>${untrusted(JSON.stringify(t.failure ?? t.blocked_detail ?? t.cancel_reason ?? ""))}</td></tr></tbody></table>
        <h2>Verdicts</h2>${table(["Output", "Rule", "Blocks", "Decision", "Reasons"], d.verdicts.map((v) => [v.output_version, v.gate, v.enforced ? "yes" : "only warns", v.decision, untrusted((v.reasons as string[]).join("; "))]))}
        <h2>How it was checked</h2><ul>${d.stamps.map((s) => html`<li>${stampText(s)}</li>`)}</ul>
        <h2>Outputs</h2>${table(["Version", "Trust", "Content"], d.outputs.map((o) => [o.version, o.trust, untrusted(JSON.stringify(o.content).slice(0, 2000))]))}
        <h2>Events</h2>${table(["From", "To", "Actor", "At"], d.events.map((e) => [e.from_status ?? "-", e.to_status, e.actor, new Date(e.at).toISOString()]))}`);
    });

    // ---- 4. verifier ----
    this.route("GET", /^\/verifier$/, async (c) => {
      const rows = await db.verifierRows(this.o.pool);
      const counts = verifierCounts(rows);
      const { closed } = await companySight(this.o.pool);
      const caught = rows.filter((r) => r.decision !== "pass" && r.enforced);
      const caughtTable = (xs: typeof caught) => table(["Company", "When", "Decision", "Failed checks", "Reasons", "Task"], xs.map((r) => [
        r.project_id, new Date(r.created_at).toISOString(), r.decision, (r.failed_criteria as string[]).join(", "), closed.has(r.project_id) ? NOT_SHOWN : untrusted((r.reasons as string[]).join("; ").slice(0, 800)), html`<a href="/tasks/${r.task_id}">task</a>`,
      ]));
      this.page(c, "Checks", html`<h2>Pass and reject counts per company and week (reports)</h2>${table(["Company and week", "Passed", "Rejected"], counts.reports.map(([w, e]) => [w, e.pass, e.reject]))}
        <h2>What was caught (reports)</h2>${caughtTable(caught.filter((r) => !isTestRun(r.statement)))}
        <h2>Test runs (not counted above)</h2>${table(["Company and week", "Passed", "Rejected"], counts.testRuns.map(([w, e]) => [w, e.pass, e.reject]))}
        ${caughtTable(caught.filter((r) => isTestRun(r.statement)))}`);
    });

    // ---- 5. costs ----
    this.route("GET", /^\/costs$/, async (c) => {
      // ADR-0059: of a company he only sees the limit and how much of it is used. Amounts are for his own test companies.
      const { closed } = await companySight(this.o.pool);
      const sum = costSummary((await db.costRows(this.o.pool)).filter((r) => !closed.has(r.project_id)), (id) => this.o.clients.get(id)?.billing?.monthlyFeeUsd);
      const line = (r: (typeof sum.reports)[number]) => [r.project_id, r.run ?? untrusted(r.statement.slice(0, 80)), formatUsd(r.model), formatUsd(r.tool), formatUsd(r.total)];
      const spend = await db.spendMonth(this.o.pool, this.o.clients.all().map((cl) => cl.id));
      const usd = (x: string) => "$" + Number(x).toFixed(2);
      const capForm = (project: string | null) => html`<form method="post" action="/costs/cap">${csrfField(c.session!.csrf)}${project === null ? html`<input type="text" name="project" placeholder="company id" required>` : html`<input type="hidden" name="project" value="${project}">`}<input type="text" name="cap" placeholder="USD per month" required><input type="text" name="reason" placeholder="why (required)" maxlength="500" required><button>Set cap</button></form>`;
      const what: Record<string, string> = { month_cap_warning: "80% of the cap reached", month_cap_would_stop: "would have been stopped (the limit only warns)", month_cap_stopped: "stopped" };
      const spendRows = spend.rows.map((r) => {
        const part = Number(r.cap_usd) > 0 ? (Number(r.used_usd) + Number(r.reserved_usd)) / Number(r.cap_usd) : 1;
        const percent = (part * 100).toFixed(0) + "%";
        const own = closed.has(r.project_id);
        return [r.project_id, own ? NOT_SHOWN : usd(r.used_usd), own ? NOT_SHOWN : usd(r.reserved_usd), usd(r.cap_usd), part >= 0.8 ? html`<span class="warn">${percent}</span>` : percent,
          r.set_by === null ? "default (a proposal)" : untrusted(r.set_by + ": " + (r.reason ?? "")), capForm(r.project_id)];
      });
      this.page(c, "Costs", html`<h2>AI spend this month against each company's cap</h2>
        <p>Every model call counts (calendar month, UTC). The spending limit <strong>${spend.mode === "enforce" ? "blocks" : "only warns"}</strong>: ${spend.mode === "enforce" ? "a call that would pass the cap is refused and the work waits for you." : "nothing is stopped; what would have been is recorded."}</p>
        ${table(["Company", "Used (USD)", "Held for calls in progress", "Cap (USD)", "Used of cap", "Set by", "Change the cap"], spendRows)}
        <p>Another company:</p>${capForm(null)}
        <h2>Cap warnings and stops (latest 20)</h2>${table(["When", "Company", "What", "Agent", "Used / cap (USD)"], spend.events.map((e) => [new Date(e.at).toISOString(), e.project_id, what[e.action] ?? e.action, closed.has(e.project_id) ? NOT_SHOWN : e.detail.agent ?? "-", (closed.has(e.project_id) ? "not shown" : String(e.detail.usedUsd ?? "-")) + " / " + String(e.detail.capUsd ?? "-")]))}
        <p>Model and tool spend are summed exactly in code (USD). Fees are what you enter per company on the Company settings page. Test runs are listed on their own and are not counted as reports, but they do count against the month's margin.</p>
        <p>The tables below hold your own test companies and work without a company site. What a company's agents spend on its own key is the company's own.</p>
        <h2>Per report</h2>${table(["Company", "Report", "Model", "Tools", "Total"], sum.reports.map(line))}
        <h2>Per week (reports)</h2>${table(["Company", "Week", "Cost"], sum.weeks.map(([client, week, v]) => [client, week, formatUsd(v)]))}
        <h2>Test runs</h2>${table(["Company", "Test run", "Model", "Tools", "Total"], sum.testRuns.map(line))}
        <h2>Per month, against your fee</h2>${table(["Company", "Month", "Reports", "Test runs", "Monthly fee", "Margin"], sum.months.map((m) =>
          m.fee === null ? [m.client, m.month, formatUsd(m.reports), formatUsd(m.testRuns), "not entered", "margin unavailable: enter a fee"] : [m.client, m.month, formatUsd(m.reports), formatUsd(m.testRuns), formatUsd(m.fee), formatUsd(m.margin!)],
        ))}`);
    });

    this.route("POST", /^\/costs\/cap$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const project = (first(f, "project") ?? "").trim();
      const cap = (first(f, "cap") ?? "").trim();
      const reason = (first(f, "reason") ?? "").trim().slice(0, 500);
      if (!/^[a-z0-9][a-z0-9_-]{0,199}$/.test(project) || !/^\d{1,7}(\.\d{1,2})?$/.test(cap) || Number(cap) > 1_000_000 || !reason) {
        return this.page(c, "Costs", html`<p class="warn">Not saved: give a company id, a cap in USD (0 to 1000000, at most two decimals) and a reason.</p><p><a href="/costs">Back</a></p>`, 400);
      }
      const released = await db.setSpendCap(this.o.pool, project, cap, reason, this.op(c));
      await db.audit(this.o.pool, this.op(c), "spend_cap_set", project, { capUsd: Number(cap), released });
      this.redirect(c.res, "/costs");
    });

    // ---- 6. alerts ----
    this.route("GET", /^\/alerts$/, async (c) => {
      const a = await db.alertRows(this.o.pool);
      const link = (id: string) => html`<a href="/tasks/${id}">${id.slice(0, 8)}</a>`;
      const { closed } = await companySight(this.o.pool);
      this.page(c, "Alerts", html`
        <h2>Security alerts</h2>${a.security.length ? html`<p class="warn">A run reached a place agents must never reach (a planted trap). Its whole objective was stopped. Check how it got there before running more work for that company.</p>` : ""}${table(["Alert", "Raised", "Company", "Objective", "What", "Acknowledged"], a.security.map((r) => [
          `#${r.id}`, new Date(r.raised_at).toISOString(), r.project_id ?? "-", r.objective_id ? String(r.objective_id).slice(0, 8) : "-",
          `${r.kind}: ${(r.detail as { area?: string }).area ?? ""} ${(r.detail as { hint?: string }).hint ?? ""} in a ${(r.detail as { where?: string }).where ?? ""} (agent ${(r.detail as { agent?: string }).agent ?? "-"})`,
          r.acknowledged_at ? untrusted(`${r.acknowledged_by}: ${r.note ?? ""}`) : html`<form method="post" action="/alerts/${String(r.id)}/acknowledge">${csrfField(c.session!.csrf)}<input type="text" name="note" placeholder="what you checked (required)" required><button>Acknowledge</button></form>`,
        ]))}
        <h2>Ambiguous sends needing a decision</h2>${table(["Task", "Company", "Detail"], a.ambiguous.map((r) => [link(r.id), r.project_id, closed.has(r.project_id) ? NOT_SHOWN : untrusted(r.blocked_detail ?? "")]))}
        <h2>Work whose agent went quiet</h2>${table(["Task", "Company", "Status", "Holder", "Expired"], a.expired.map((r) => [link(r.id), r.project_id, r.status, r.lease_owner, new Date(r.lease_expires_at).toISOString()]))}
        <h2>Stuck (no status change for 30 minutes; heartbeats do not count)</h2>${table(["Task", "Company", "Status", "Last change"], a.stuck.map((r) => [link(r.id), r.project_id, r.status, new Date(r.changed_at).toISOString()]))}
        <h2>Retrying</h2>${table(["Task", "Company", "Status", "Task attempts", "Corrections", "Provider attempts"], a.retrying.map((r) => [link(r.id), r.project_id, r.status, r.task_attempt, r.correction_round, r.provider_attempt]))}
        <h2>Spend caps (per task and per company)</h2>${table(["Task", "When", "Mode", "Company", "Agent", "Task spend / cap (USD)", "Company month / cap (USD)", "Stopped"], a.capAlerts.map((r) => {
          const x = r.detail as { mode: string; project: string; agent: string; taskUsd: number; taskCapUsd: number | null; projectMonthUsd: number; projectMonthCapUsd: number | null; stopped: boolean };
          return [link(r.task_id), new Date(r.at).toISOString(), x.mode, x.project, closed.has(x.project) ? NOT_SHOWN : x.agent, `${closed.has(x.project) ? "not shown" : x.taskUsd} / ${x.taskCapUsd ?? "-"}`, `${closed.has(x.project) ? "not shown" : x.projectMonthUsd} / ${x.projectMonthCapUsd ?? "-"}`, x.stopped ? "yes (hard stop)" : "no"];
        }))}
        <h2>Cache hit rate</h2>${table(["Agent", "Today", "Previous 7 days", "Flag"], a.cache.map((r) => {
          const today = cacheHitRate({ inputTokens: (r.total_today ?? 0) - (r.read_today ?? 0), cacheReadTokens: r.read_today ?? 0, cacheWriteTokens: 0 });
          const before = cacheHitRate({ inputTokens: (r.total_before ?? 0) - (r.read_before ?? 0), cacheReadTokens: r.read_before ?? 0, cacheWriteTokens: 0 });
          const fmt = (x: number | null) => (x === null ? "-" : `${(x * 100).toFixed(1)}%`);
          return [r.agent, fmt(today), fmt(before), cacheDrop(today, before) ? html`<span class="warn">dropped by 20 points or more</span>` : ""];
        }))}
        <h2>Spend at 80% of its cap or more</h2>${table(["Objective", "Company", "Spent (USD)", "Cap (USD)"], a.spend.map((r) => [r.id.slice(0, 8), r.project_id, closed.has(r.project_id) ? NOT_SHOWN : r.spent, r.cap]))}`);
    });

    this.route("POST", /^\/alerts\/(\d+)\/acknowledge$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const note = (first(f, "note") ?? "").trim().slice(0, 1000);
      if (!note) return this.page(c, "Alerts", html`<p class="warn">A note is required.</p>`, 400);
      try {
        await db.acknowledgeAlert(this.o.pool, Number(c.params[0]), this.op(c), note);
      } catch (err) {
        return this.page(c, "Alerts", html`<p class="warn">Not done: ${maskPhones((err as Error).message)}</p><p><a href="/alerts">Back</a></p>`, 409);
      }
      await db.audit(this.o.pool, this.op(c), "alert_acknowledge", c.params[0]!, { note });
      this.redirect(c.res, "/alerts");
    });

    // ---- 7. test runs ----
    this.route("GET", /^\/test-runs$/, async (c) => {
      const { closed } = await companySight(this.o.pool);
      const today = localDay(this.o.now(), "Asia/Kolkata");
      const lastMonday = isoWeek(addDays(today, -7)).monday;
      this.page(c, "Practice runs", html`<p class="ok">A test run drafts and verifies a report from fake data, recorded fixtures or an uploaded export. It can never send anything: its tools cannot act outside and it has no publish step. Sending only happens through the approval flow.</p>
        <form method="post" action="/test-runs">${csrfField(c.session!.csrf)}
          <label>Company <select name="client">${this.o.clients.all().filter((cl) => !closed.has(cl.id)).map((cl) => html`<option value="${cl.id}">${cl.id} (${cl.dataSource.kind})</option>`)}</select></label>
          <label>Week starting (Monday) <input type="text" name="weekStart" value="${lastMonday}" pattern="\\d{4}-\\d{2}-\\d{2}" required></label>
          <label><input type="checkbox" name="real" disabled> Use a real source (not available: no real source adapters are built)</label>
          <button>Run</button></form>`);
    });
    this.route("POST", /^\/test-runs$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const client = first(f, "client") ?? "";
      const day = first(f, "weekStart") ?? "";
      if (!this.o.clients.get(client) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return this.page(c, "Test run", html`<p class="warn">Choose a company and a date.</p>`, 400);
      if (await this.closed(c, client)) return;
      if (f.has("real")) return this.page(c, "Test run", html`<p class="warn">Real sources are not available.</p>`, 400);
      const id = await this.o.testRunner.run(client, isoWeek(day).monday);
      await db.audit(this.o.pool, this.op(c), "test_run_started", id, { client, weekStart: isoWeek(day).monday });
      this.redirect(c.res, `/test-runs/${id}`);
    });
    this.route("GET", /^\/test-runs\/([0-9a-f-]{36})$/, async (c) => {
      const id = c.params[0]!;
      const d = await db.read(this.o.pool, async (x) => {
        const o = (await x.query(`SELECT id, project_id, status, statement FROM wf.objectives WHERE id = $1 AND statement LIKE 'TEST RUN%'`, [id])).rows[0];
        if (!o) return null;
        const tasks = (await x.query(`SELECT id, status, blocked_detail, failure FROM wf.tasks WHERE objective_id = $1`, [id])).rows;
        const verdicts = (await x.query(`SELECT v.output_version, v.decision, v.reasons, v.failed_criteria FROM wf.verdicts v JOIN wf.tasks t ON t.id = v.task_id WHERE t.objective_id = $1 ORDER BY v.id`, [id])).rows;
        const cost = (await x.query(`SELECT COALESCE((SELECT sum(cost_usd) FROM wf.usage_records WHERE objective_id = $1), 0)::text AS model, COALESCE((SELECT sum(cost_usd) FROM wf.tool_costs WHERE objective_id = $1), 0)::text AS tool`, [id])).rows[0];
        const report = (await x.query(`SELECT v.version, v.content FROM wf.artifacts a JOIN wf.artifact_versions v ON v.artifact_id = a.id WHERE a.objective_id = $1 AND a.name = 'report' ORDER BY v.version DESC LIMIT 1`, [id])).rows[0];
        const approvals = (await x.query(`SELECT count(*)::int AS n FROM wf.approvals WHERE objective_id = $1`, [id])).rows[0].n as number;
        return { o, tasks, verdicts, cost, report, approvals };
      });
      if (!d) return this.page(c, "Test run", html`<p>No such test run.</p>`, 404);
      if (await this.closed(c, d.o.project_id)) return;
      const running = this.o.testRunner.isRunning(id) || d.tasks.some((t) => !["COMPLETED", "FAILED", "CANCELLED", "BLOCKED"].includes(t.status));
      const settings = this.o.clients.settingsFor(d.o.project_id);
      const report = d.report?.content as { type: string; period: string; title: string; sections: Array<{ heading: string; body: string }>; dataUnavailable: string[] } | undefined;
      const wouldSend = report ? renderTemplate("report_ready_v1", { type: report.type, period: report.period, link: "[share link, created only when a verified report is published]" }) : null;
      this.page(c, "Test run", html`<p class="ok">Test run: nothing is sent. Approvals requested: ${d.approvals}.</p>
        <table><tbody><tr><th>Company</th><td>${d.o.project_id}</td></tr><tr><th>Status</th><td>${running ? "running" : d.o.status}</td></tr>
        <tr><th>Cost</th><td>model $${d.cost.model}, tools $${d.cost.tool}</td></tr><tr><th>Drafted by</th><td>the scripted fixture agent (no model)</td></tr></tbody></table>
        <h2>Checks</h2>${table(["Report version", "Decision", "Failed", "Every check"], d.verdicts.map((v) => [v.output_version, v.decision, (v.failed_criteria as string[]).join(", ") || "none", html`<ul>${(v.reasons as string[]).map((r) => html`<li>${untrusted(r)}</li>`)}</ul>`]))}
        <h2>Drafted report</h2>${report ? html`<h3>${untrusted(report.title)}</h3>${report.sections.map((s) => html`<h4>${untrusted(s.heading)}</h4><p>${untrusted(s.body)}</p>`)}${report.dataUnavailable.length ? html`<p>Data unavailable:</p><ul>${report.dataUnavailable.map((x) => html`<li>${untrusted(x)}</li>`)}</ul>` : ""}` : html`<p class="empty">No draft yet.</p>`}
        <h2>The exact message that would be sent after publishing and your approval</h2>${wouldSend ? html`<p>To ${mask(settings.ownerWhatsapp)}, template report_ready_v1:</p><pre>${untrusted(wouldSend)}</pre>` : html`<p class="empty">Not yet drafted.</p>`}`, 200, running ? { refreshSeconds: 2 } : {});
    });

    // ---- 8. import ----
    this.route("GET", /^\/import$/, async (c) => {
      const lists = await Promise.all(this.o.clients.all().map(async (cl) => [cl.id, await db.documentVersions(this.o.pool, cl.id, "import")] as const));
      const { closed } = await companySight(this.o.pool);
      this.page(c, "Import an export", html`<p>Upload a CSV order export or return export for one company. It is parsed as data only, stored for that company alone, and labelled "uploaded export, not live". Imported text is untrusted.</p>
        <form method="post" action="/import" enctype="multipart/form-data">${csrfField(c.session!.csrf)}
          <label>Company <select name="client">${this.o.clients.all().map((cl) => html`<option value="${cl.id}">${cl.id}</option>`)}</select></label>
          <label>Kind <select name="kind"><option value="orders">orders export</option><option value="returns">returns export</option></select></label>
          <label><input type="checkbox" name="discard_returns" value="yes"> Discard the stored returns (orders export only; use when the new orders no longer match them)</label>
          <label><input type="checkbox" name="review_mapping" value="yes"> Review the column mapping (orders export only; otherwise a saved mapping is applied to a file with exactly the same columns)</label>
          <label>CSV file (at most 2 MB) <input type="file" name="file" accept=".csv,text/csv" required></label><button>Upload</button></form>
        ${lists.map(([id, docs]) => closed.has(id) ? html`<h2>${id}</h2><p>${docs.filter((d) => d.key === "orders" || d.key === "returns").length} upload(s) kept. ${NOT_SHOWN}</p>` : html`<h2>${id}</h2>${table(["Kind", "Version", "Range", "Rows", "File", "Uploaded"], docs.filter((d) => d.key === "orders" || d.key === "returns").map((d) => {
          const x = d.content as { range: { from: string; to: string }; rowCount: number; fileName: string };
          return [d.key, d.version, `${x.range.from} to ${x.range.to}`, x.rowCount, untrusted(x.fileName), d.createdAt.toISOString()];
        }))}${docs.some((d) => d.key === "mapping-orders") ? html`<p>A column mapping is saved for ${id}.</p>` : ""}${this.sectionsTable(id)}`)}`);
    });
    this.route("POST", /^\/import$/, async (c) => {
      const up = await readMultipart(c.req, IMPORT_LIMIT_BYTES + 64 * 1024);
      if (!(await this.checkCsrf(c, up.fields.get("_csrf")))) return;
      const client = up.fields.get("client") ?? "";
      const kind = up.fields.get("kind");
      if (!this.o.clients.get(client) || (kind !== "orders" && kind !== "returns") || !up.file) return this.page(c, "Import", html`<p class="warn">Choose a company, a kind and a file.</p>`, 400);
      const bad = checkCsvFile(up.file);
      if (bad) {
        await db.audit(this.o.pool, this.op(c), "import_refused", client, { kind, why: bad });
        return this.page(c, "Import refused", html`<p class="warn">${bad}.</p>`, 415);
      }
      const text = up.file.data.toString("utf8");
      const fileName = up.file.fileName.slice(0, 200);
      if (kind === "returns") {
        let parsed: ImportedReturns;
        try {
          parsed = importReturns(client, text);
          const orders = await db.latestDocument(this.o.pool, client, "import", "orders");
          if (!orders) throw new ImportError(["upload the orders export first: returns are applied to it"]);
          applyReturns((orders.content as ImportedOrders).orders, parsed.returns);
        } catch (err) {
          if (!(err instanceof ImportError)) throw err;
          return this.importRefused(c, client, kind, err);
        }
        return this.storeImport(c, client, parsed, fileName, false);
      }
      // Orders (forgiving import): the operator maps the columns. A saved mapping
      // is applied only to a file with exactly the same columns, unless the
      // operator asks to review it; suggestions are never applied by themselves.
      let rows: string[][];
      try {
        rows = parseCsv(text);
        if (rows.length < 2) throw new ImportError(["the file has no data rows"]);
      } catch (err) {
        if (!(err instanceof ImportError)) throw err;
        return this.importRefused(c, client, kind, err);
      }
      const headers = rows[0]!.map((h) => h.trim());
      const token = this.addPending({ client, text, fileName, discard: up.fields.get("discard_returns") === "yes", operator: this.op(c), headers, sample: rows.slice(1, 4) });
      const saved = await this.savedMapping(client);
      if (saved && sameHeaders(saved.headers, headers) && up.fields.get("review_mapping") !== "yes") return this.tryOrders(c, token, saved, true);
      return this.mappingPage(c, token, saved && sameHeaders(saved.headers, headers) ? saved : null, [], null, 200, saved !== null && !sameHeaders(saved.headers, headers));
    });
    this.route("POST", /^\/import\/pending\/([0-9a-f]{32})$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const token = c.params[0]!;
      const p = this.pendingFor(token, this.op(c));
      if (!p) return this.page(c, "Import", html`<p class="warn">This upload has expired or is not yours. Upload the file again.</p><p><a href="/import">Import</a></p>`, 410);
      const fields: Array<OrderField | "ignore"> = [];
      for (let i = 0; i < p.headers.length; i++) {
        const v = first(f, `col_${i}`) ?? "ignore";
        if (v !== "ignore" && !(ORDER_FIELDS as readonly string[]).includes(v)) return this.page(c, "Import", html`<p class="warn">Unknown field.</p>`, 400);
        fields.push(v as OrderField | "ignore");
      }
      const order = first(f, "date_order");
      if (order !== undefined && order !== "" && order !== "dmy" && order !== "mdy") return this.page(c, "Import", html`<p class="warn">Unknown date order.</p>`, 400);
      const payment: Record<string, "cod" | "prepaid"> = {};
      for (let i = 0; first(f, `payv_${i}`) !== undefined; i++) {
        const value = (first(f, `payv_${i}`) ?? "").toLowerCase();
        const choice = first(f, `pay_${i}`);
        if (choice === "cod" || choice === "prepaid") payment[value] = choice;
        else if (choice) return this.page(c, "Import", html`<p class="warn">Unknown payment choice.</p>`, 400);
      }
      const mapping: OrderMapping & { headers: string[] } = { headers: p.headers, fields, ...(order === "dmy" || order === "mdy" ? { dateOrder: order } : {}), ...(Object.keys(payment).length ? { payment } : {}) };
      return this.tryOrders(c, token, mapping, false);
    });

    // ---- 9. clients ----
    this.route("GET", /^\/clients$/, async (c) => {
      const [last, runs] = await Promise.all([db.lastReports(this.o.pool), db.runs(this.o.pool)]);
      const now = this.o.now();
      this.page(c, "Company settings", html`<p><a href="/clients/new">Add a company</a></p>${table(["Company", "Schedule", "Thresholds", "Data source", "Last report", "Next run", "Fee", ""], this.o.clients.all().map((cl) => {
        const today = localDay(now, cl.timezone);
        let next = "-";
        if (cl.schedule.weeklyReport.enabled) {
          for (let i = 0; i < 8; i++) {
            const d = addDays(today, i);
            const done = runs.some((r) => r.project_id === cl.id && r.schedule_id === "weekly_report" && r.period_key === isoWeek(addDays(d, -7)).key);
            if (weekdayOf(d) === cl.schedule.weeklyReport.weekday && !done) {
              next = `weekly report ${d}`;
              break;
            }
          }
        }
        const lr = last.get(cl.id);
        return [
          html`<b>${cl.id}</b><br>${cl.name}`,
          `weekly ${cl.schedule.weeklyReport.enabled ? cl.schedule.weeklyReport.weekday : "off"}; daily alerts ${cl.schedule.dailyAlerts.enabled ? "on" : "off"}; monthly ${cl.schedule.monthlyReview.enabled ? `day ${cl.schedule.monthlyReview.dayOfMonth}` : "off"}`,
          `sales drop ${cl.alerts.salesDropPct}%, RTO +${cl.alerts.rtoSpikePoints} pts, refunds +${cl.alerts.refundSpikePct}%`,
          cl.dataSource.kind === "export" ? html`export (uploaded, not live)${this.o.host.ids().includes(cl.id) && this.o.host.forIdentity({ projectId: cl.id }).dataLabel?.problem ? html`<br><span class="warn">${untrusted(this.o.host.forIdentity({ projectId: cl.id }).dataLabel!.problem!)}</span>` : ""}` : cl.dataSource.kind === "live" ? "live (not built: data unavailable)" : cl.dataSource.kind,
          lr ? `${lr.key} v${lr.version} (${lr.createdAt.toISOString().slice(0, 10)})` : "none",
          next,
          cl.billing ? `$${cl.billing.monthlyFeeUsd}/month` : "not entered",
          html`<a href="/clients/${cl.id}/edit">edit</a>`,
        ];
      }))}`);
    });
    this.route("GET", /^\/clients\/new$/, async (c) => this.clientForm(c, null, []));
    this.route("GET", /^\/clients\/([a-z][a-z0-9-]{1,40})\/edit$/, async (c) => {
      const cl = this.o.clients.get(c.params[0]!);
      if (!cl) return this.page(c, "Company", html`<p>No such company.</p>`, 404);
      this.clientForm(c, cl, []);
    });
    this.route("POST", /^\/clients\/save$/, async (c) => {
      const f = await this.form(c);
      if (!f) return;
      const mode = first(f, "mode");
      if (mode !== "create" && mode !== "edit") return this.page(c, "Company", html`<p class="warn">Unknown form.</p>`, 400);
      const existing = this.o.clients.get(first(f, "id") ?? "");
      // Review C9: creating never replaces a client; editing needs one.
      if (mode === "create" && existing) return this.clientForm(c, null, [`A company with the id ${existing.id} already exists. Edit it from the Company settings page instead.`], 422);
      if (mode === "edit" && !existing) return this.page(c, "Company", html`<p>No such company.</p>`, 404);
      const num = (k: string) => Number(first(f, k) ?? "NaN");
      // Offers: one per line, "id|text|code" (review C15: editable).
      const offerLines = (first(f, "offers") ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const offers: Record<string, { text: string; code: string }> = {};
      const offerProblems: string[] = [];
      for (const l of offerLines) {
        const parts = l.split("|").map((x) => x.trim());
        if (parts.length !== 3 || !parts.every(Boolean)) offerProblems.push(`offer line "${l.slice(0, 80)}" is not "id|text|code"`);
        else offers[parts[0]!] = { text: parts[1]!, code: parts[2]! };
      }
      if (offerProblems.length) return this.clientForm(c, existing ?? null, offerProblems, 422);
      const source = first(f, "source") ?? "";
      const seed = first(f, "seed");
      const raw = {
        id: first(f, "id") ?? "",
        name: first(f, "name") ?? "",
        timezone: first(f, "timezone") ?? "",
        currency: "INR",
        permissions: f.get("permissions") ?? [],
        schedule: {
          weeklyReport: { enabled: f.has("weekly_enabled"), weekday: first(f, "weekday") },
          dailyAlerts: { enabled: f.has("daily_enabled") },
          monthlyReview: { enabled: f.has("monthly_enabled"), dayOfMonth: num("day_of_month") },
        },
        alerts: { salesDropPct: num("sales_drop"), rtoSpikePoints: num("rto_spike"), refundSpikePct: num("refund_spike") },
        report: {
          ownerWhatsapp: first(f, "owner_whatsapp") ?? "",
          reportEmails: (first(f, "report_emails") ?? "").split(",").map((x) => x.trim()).filter(Boolean),
          whatsappTemplates: f.get("templates") ?? [],
          offers: first(f, "offers") === undefined ? (existing?.report.offers ?? {}) : offers,
          storeUrl: first(f, "store_url") ?? "",
        },
        limits: { maxCostUsdPerObjective: num("max_cost") },
        // Review C15: the fake data seed is kept (and shown), so saving never changes a client's fake data.
        dataSource: source === "fixtures" ? { kind: "fixtures", dir: first(f, "fixtures_dir") ?? "" } : source === "fake" && seed ? { kind: "fake", seed: Number(seed) } : { kind: source },
        ...(first(f, "fee") ? { billing: { monthlyFeeUsd: num("fee") } } : {}),
      };
      const parsed = ClientConfig.safeParse(raw);
      if (!parsed.success) {
        const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
        return this.clientForm(c, existing ?? null, problems, 422);
      }
      // The file name is the validated client id; nothing is taken from free text.
      const file = join(this.o.clientsDir, `${parsed.data.id}.json`);
      const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
      await writeFile(tmp, JSON.stringify(parsed.data, null, 2) + "\n", { mode: 0o600 });
      await rename(tmp, file);
      this.o.clients.upsert(parsed.data);
      await refreshClient(this.o.host, this.o.pool, this.o.clients, parsed.data.id);
      await db.audit(this.o.pool, this.op(c), existing ? "client_updated" : "client_added", parsed.data.id, { dataSource: parsed.data.dataSource.kind });
      this.redirect(c.res, "/clients");
    });
  }

  private clientForm(c: Ctx, cl: ClientConfig | null, problems: string[], status = 200): void {
    const v = cl;
    const checked = (b: boolean | undefined) => (b ? html`checked` : "");
    this.page(c, cl ? `Edit ${cl.id}` : "Add a company", html`${problems.length ? html`<div class="warn"><p>Not saved:</p><ul>${problems.map((p) => html`<li>${p}</li>`)}</ul></div>` : ""}
      <form method="post" action="/clients/save">${csrfField(c.session!.csrf)}<input type="hidden" name="mode" value="${cl ? "edit" : "create"}">
        <label>Id ${cl ? html`<input type="text" name="id" value="${cl.id}" readonly>` : html`<input type="text" name="id" pattern="[a-z][a-z0-9-]{1,40}" required>`}</label>
        <label>Name <input type="text" name="name" value="${v?.name ?? ""}" required></label>
        <label>Time zone <input type="text" name="timezone" value="${v?.timezone ?? "Asia/Kolkata"}" required></label>
        <fieldset><legend>Permissions</legend>${ALL_BI_PERMISSIONS.map((p) => html`<label><input type="checkbox" name="permissions" value="${p}" ${checked(v?.permissions.includes(p))}> ${p}</label>`)}</fieldset>
        <fieldset><legend>Schedule</legend>
          <label><input type="checkbox" name="weekly_enabled" ${checked(v?.schedule.weeklyReport.enabled ?? true)}> Weekly report on <select name="weekday">${["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"].map((d) => html`<option ${v?.schedule.weeklyReport.weekday === d ? html`selected` : ""}>${d}</option>`)}</select></label>
          <label><input type="checkbox" name="daily_enabled" ${checked(v?.schedule.dailyAlerts.enabled ?? true)}> Daily alert check</label>
          <label><input type="checkbox" name="monthly_enabled" ${checked(v?.schedule.monthlyReview.enabled ?? true)}> Monthly review on day <input type="number" name="day_of_month" min="1" max="28" value="${v?.schedule.monthlyReview.dayOfMonth ?? 1}"></label></fieldset>
        <fieldset><legend>Alert thresholds</legend>
          <label>Sales drop % <input type="number" name="sales_drop" step="0.01" value="${v?.alerts.salesDropPct ?? 30}"></label>
          <label>RTO spike, percentage points <input type="number" name="rto_spike" step="0.01" value="${v?.alerts.rtoSpikePoints ?? 10}"></label>
          <label>Refund spike % <input type="number" name="refund_spike" step="0.01" value="${v?.alerts.refundSpikePct ?? 50}"></label></fieldset>
        <fieldset><legend>Reports</legend>
          <label>Owner WhatsApp (E.164) <input type="text" name="owner_whatsapp" value="${v?.report.ownerWhatsapp ?? ""}" autocomplete="off" required></label>
          <label>Report emails (comma separated) <input type="text" name="report_emails" value="${v?.report.reportEmails.join(", ") ?? ""}" required></label>
          ${Object.keys(WHATSAPP_TEMPLATES).map((t) => html`<label><input type="checkbox" name="templates" value="${t}" ${checked(v?.report.whatsappTemplates.includes(t as never))}> template ${t}</label>`)}
          <label>Store URL <input type="text" name="store_url" value="${v?.report.storeUrl ?? "https://"}" required></label>
          <label>Spend cap per report (USD) <input type="number" name="max_cost" step="0.01" value="${v?.limits.maxCostUsdPerObjective ?? 1}"></label></fieldset>
        <fieldset><legend>Data source</legend><select name="source">${["fake", "fixtures", "export", "live"].map((k) => html`<option value="${k}" ${v?.dataSource.kind === k ? html`selected` : ""}>${k}${k === "live" ? " (not built)" : ""}</option>`)}</select>
          <label>Fixtures folder (for fixtures) <input type="text" name="fixtures_dir" value="${v?.dataSource.kind === "fixtures" ? v.dataSource.dir : ""}"></label>
          <label>Fake data seed (for fake; blank picks one from the id) <input type="number" name="seed" min="0" value="${v?.dataSource.kind === "fake" && v.dataSource.seed !== undefined ? String(v.dataSource.seed) : ""}"></label></fieldset>
        <label>Offers (one per line: id|text|code) <textarea name="offers" rows="3">${Object.entries(v?.report.offers ?? {}).map(([id, o]) => `${id}|${o.text}|${o.code}`).join("\n")}</textarea></label>
        <label>Monthly fee (USD) <input type="number" name="fee" step="0.01" min="0" value="${v?.billing?.monthlyFeeUsd ?? ""}"></label>
        <button>Save</button></form>`, status);
  }

  // ---- forgiving import -----------------------------------------------------------
  private readonly pending = new Map<string, PendingUpload>();
  private addPending(p: Omit<PendingUpload, "at">): string {
    const now = this.o.now().getTime();
    for (const [k, v] of this.pending) if (now - v.at > PENDING_MS) this.pending.delete(k);
    while (this.pending.size >= 20) this.pending.delete(this.pending.keys().next().value!);
    const token = randomBytes(16).toString("hex");
    this.pending.set(token, { ...p, at: now });
    return token;
  }
  private pendingFor(token: string, operator: string): PendingUpload | null {
    const p = this.pending.get(token);
    if (!p || p.operator !== operator || this.o.now().getTime() - p.at > PENDING_MS) return null;
    return p;
  }
  /** The client's saved column mapping (a document of that client only). */
  private async savedMapping(client: string): Promise<(OrderMapping & { headers: string[] }) | null> {
    const d = await db.latestDocument(this.o.pool, client, "import", "mapping-orders");
    return d ? (d.content as OrderMapping & { headers: string[] }) : null;
  }
  private async importRefused(c: Ctx, client: string, kind: string, err: ImportError): Promise<void> {
    await db.audit(this.o.pool, this.op(c), "import_refused", client, { kind, problems: err.problems.length, missingColumns: err.missingColumns });
    this.page(c, "Import refused", html`${err.missingColumns.length ? html`<p class="warn">Missing columns: ${err.missingColumns.join(", ")}</p>` : ""}<p class="warn">Nothing was stored. Problems:</p><ul>${err.problems.slice(0, 50).map((p) => html`<li>${untrusted(p)}</li>`)}</ul>`, 422);
  }
  private async tryOrders(c: Ctx, token: string, mapping: OrderMapping & { headers: string[] }, fromSaved: boolean): Promise<void> {
    const p = this.pending.get(token)!;
    const cl = this.o.clients.get(p.client)!;
    let parsed: ImportedOrders;
    try {
      parsed = importOrders(p.client, p.text, cl.timezone, mapping, this.o.customerKey);
      if (!p.discard) {
        const returns = await db.latestDocument(this.o.pool, p.client, "import", "returns");
        if (returns) {
          const r = combineImports(parsed.orders, (returns.content as ImportedReturns).returns);
          if (!r.ok) throw new ImportError([...r.problems, `these orders do not fit the stored returns export (version ${returns.version}). To replace both, tick "Discard the stored returns" and upload this orders export again, then upload a matching returns export.`]);
        }
      }
    } catch (err) {
      if (err instanceof NeedsConfirmation) return this.mappingPage(c, token, mapping, [], err, 200, false);
      if (!(err instanceof ImportError)) throw err;
      await db.audit(this.o.pool, this.op(c), "import_refused", p.client, { kind: "orders", problems: err.problems.length, missingColumns: err.missingColumns });
      return this.mappingPage(c, token, mapping, err.problems, null, 422, false, err.missingColumns);
    }
    this.pending.delete(token);
    const saved = await this.savedMapping(p.client);
    if (!saved || JSON.stringify(saved) !== JSON.stringify(parsed.mapping)) {
      const v = await db.operatorPut(this.o.pool, p.client, "import", "mapping-orders", parsed.mapping, this.op(c), "column mapping saved with an orders export");
      await db.audit(this.o.pool, this.op(c), "import_mapping_saved", p.client, { version: v, columns: parsed.columns });
    }
    return this.storeImport(c, p.client, parsed, p.fileName, p.discard, fromSaved);
  }
  /** The mapping form: suggestions pre-selected, nothing stored until the operator submits it. */
  private mappingPage(c: Ctx, token: string, preset: (OrderMapping & { headers: string[] }) | null, problems: string[], questions: NeedsConfirmation | null, status: number, savedDiffers: boolean, missing: string[] = []): void {
    const p = this.pending.get(token)!;
    const taken = new Set<OrderField>();
    const chosen = p.headers.map((h, i) => {
      if (preset && sameHeaders(preset.headers, p.headers)) return { field: preset.fields[i] ?? "ignore", why: "your mapping" };
      const sug = suggestField(h);
      if (!sug || taken.has(sug.field)) return { field: "ignore" as const, why: "" };
      taken.add(sug.field);
      return { field: sug.field, why: sug.why === "shopify" ? "suggested: Shopify export name" : "suggested from a common name: check it" };
    });
    const unknown = chosen.filter((x) => x.field === "ignore").length;
    const option = (value: string, labelText: string, sel: boolean) => html`<option value="${value}" ${sel ? html`selected` : ""}>${labelText}</option>`;
    this.page(c, "Map the columns", html`
      ${missing.length ? html`<p class="warn">Missing columns: ${missing.join(", ")}</p>` : ""}
      ${problems.length ? html`<div class="warn"><p>Nothing was stored. Problems:</p><ul>${problems.slice(0, 50).map((x) => html`<li>${untrusted(x)}</li>`)}</ul></div>` : ""}
      <p>File ${untrusted(p.fileName)} for ${p.client}: ${String(p.headers.length)} columns. Choose what each column is. Suggestions are pre-selected, but nothing is stored until you submit this form. Required: ${REQUIRED_FIELDS.map((x) => FIELD_LABEL[x]).join(", ")}. Every other column is optional; a report section that needs a column the file does not have says "data unavailable: needs &lt;column&gt;".</p>
      ${savedDiffers ? html`<p class="warn">This file's columns differ from the mapping saved for ${p.client}, so it is not applied.</p>` : ""}
      ${unknown ? html`<p class="warn">${String(unknown)} column(s) are not mapped and would not be used. They are listed below; map them or leave them unused.</p>` : ""}
      <form method="post" action="/import/pending/${token}">${csrfField(c.session!.csrf)}
        ${table(["Column in the file", "Sample values", "Use as", "Note"], p.headers.map((h, i) => [
          untrusted(h || "(no name)"),
          untrusted(p.sample.map((r) => (r[i] ?? "").slice(0, 40)).join(" | ")),
          html`<select name="col_${String(i)}">${option("ignore", "not used", chosen[i]!.field === "ignore")}${ORDER_FIELDS.map((fld) => option(fld, `${FIELD_LABEL[fld]}${REQUIRED_FIELDS.includes(fld) ? " (required)" : ""}`, chosen[i]!.field === fld))}</select>`,
          chosen[i]!.field === "ignore" ? "not recognised: not used unless you map it" : chosen[i]!.why,
        ]))}
        ${questions?.ambiguousDates.length ? html`<fieldset><legend>How are the dates written? These read two ways: ${questions.ambiguousDates.slice(0, 8).map((d) => untrusted(d))}</legend>
          <label><input type="radio" name="date_order" value="dmy" ${preset?.dateOrder === "dmy" ? html`checked` : ""} required> day/month/year (16/11/2026)</label>
          <label><input type="radio" name="date_order" value="mdy" ${preset?.dateOrder === "mdy" ? html`checked` : ""}> month/day/year (11/16/2026)</label></fieldset>` : preset?.dateOrder ? html`<input type="hidden" name="date_order" value="${preset.dateOrder}">` : ""}
        ${questions?.unknownPayments.length ? html`<fieldset><legend>What do these payment values mean?</legend>${questions.unknownPayments.map((v, i) => html`<label>${untrusted(v)} <input type="hidden" name="payv_${String(i)}" value="${v}"><select name="pay_${String(i)}" required><option value="">choose</option><option value="cod">COD</option><option value="prepaid">Prepaid</option></select></label>`)}</fieldset>` : ""}
        ${Object.entries(preset?.payment ?? {}).filter(([v]) => !questions?.unknownPayments.some((u) => u.toLowerCase() === v)).map(([v, ch], i) => html`<input type="hidden" name="payv_${String((questions?.unknownPayments.length ?? 0) + i)}" value="${v}"><input type="hidden" name="pay_${String((questions?.unknownPayments.length ?? 0) + i)}" value="${ch}">`)}
        <button>Import with this mapping</button></form>`, status);
  }
  /** Store an import, then load it (separately), and show what the report can use. */
  private async storeImport(c: Ctx, client: string, parsed: ImportedOrders | ImportedReturns, fileName: string, discard: boolean, fromSaved = false): Promise<void> {
    const now = this.o.now().toISOString();
    const kind = parsed.kind;
    const version = await db.operatorPut(this.o.pool, client, "import", kind, { ...parsed, fileName, uploadedAt: now, operator: this.op(c) }, this.op(c), `${kind} export uploaded`);
    await db.audit(this.o.pool, this.op(c), "import_stored", client, { kind, version, rows: parsed.rowCount, sha256: parsed.sha256 });
    let discarded: number | null = null;
    if (discard && (await db.latestDocument(this.o.pool, client, "import", "returns"))) {
      const empty: ImportedReturns = { source: SOURCE_LABEL, kind: "returns", range: parsed.range, returns: [], rowCount: 0, sha256: "" };
      discarded = await db.operatorPut(this.o.pool, client, "import", "returns", { ...empty, fileName: "(stored returns discarded)", uploadedAt: now, operator: this.op(c) }, this.op(c), "stored returns discarded with a new orders export");
      await db.audit(this.o.pool, this.op(c), "import_returns_discarded", client, { version: discarded });
    }
    // Stored. Loading it is a separate step: a failure here is reported, never as "nothing stored".
    let loadProblem: string | null = null;
    try {
      await refreshClient(this.o.host, this.o.pool, this.o.clients, client);
      loadProblem = this.o.host.forIdentity({ projectId: client }).dataLabel?.problem ?? null;
    } catch (err) {
      loadProblem = (err as Error).message;
    }
    const source = this.o.clients.get(client)!.dataSource.kind;
    const preview = parsed.kind === "orders"
      ? table(["Order", "Created", "Total", "Payment", "Note"], parsed.orders.slice(0, 20).map((o) => [o.id, o.createdAt, formatInr(o.total), o.paymentMethod, untrusted(o.note)]))
      : table(["Order", "Date", "Refund", "Reason"], parsed.returns.slice(0, 20).map((r) => [r.orderId, r.date, formatInr(r.refund), untrusted(r.reason)]));
    this.page(c, "Import stored", html`<p class="ok">Stored ${kind} export version ${version} for ${client}: ${parsed.rowCount} rows, ${parsed.range.from} to ${parsed.range.to}, labelled "${parsed.source}".</p>
      ${fromSaved ? html`<p>Applied the column mapping saved for ${client} (the file has exactly the same columns). To change it, upload again with "Review the column mapping" ticked.</p>` : ""}
      ${parsed.kind === "orders" && parsed.ignoredColumns?.length ? html`<p class="warn">Columns not used: ${parsed.ignoredColumns.map((x) => untrusted(x))}</p>` : ""}
      ${discarded !== null ? html`<p class="warn">The stored returns were discarded (returns version ${discarded} is empty). Upload a matching returns export.</p>` : ""}
      ${source !== "export" ? html`<p class="warn">This company's data source is "${source}", so this export is stored but not used until the source is set to "export".</p>` : ""}
      ${loadProblem ? html`<p class="warn">Stored, but the data could not be loaded: ${untrusted(loadProblem)}</p>` : ""}
      ${this.sectionsTable(client)}
      <p>File: ${untrusted(fileName)}</p><h2>Preview (first 20)</h2>${preview}`);
  }
  /** Which weekly report sections this client's data supports (forgiving import). */
  private sectionsTable(client: string): Safe {
    const rt = this.o.host.ids().includes(client) ? this.o.host.forIdentity({ projectId: client }) : null;
    if (!rt || this.o.clients.get(client)?.dataSource.kind !== "export") return html``;
    const st = sectionAvailability(rt.sources.shopify?.absentOrderFields?.() ?? [], { courier: !!rt.sources.courier });
    return html`<h2>Report sections for ${client}'s uploaded data</h2>${table(["Section", "Available", "Note"], st.map((x) => [x.section, x.available ? "yes" : "no", x.note]))}`;
  }

  /** ADR-0055: true when the page or action is about a company the owner does not see; the answer is sent. */
  private async closed(c: Ctx, project: string): Promise<boolean> {
    if (!(await companySight(this.o.pool)).closed.has(project)) return false;
    this.page(c, "Not shown", CLOSED_PAGE, 403);
    return true;
  }
  private async closedApproval(c: Ctx): Promise<boolean> {
    const a = await db.approvalDetail(this.o.pool, c.params[0]!);
    return a ? this.closed(c, a.client) : false;
  }
  private async closedChange(c: Ctx): Promise<boolean> {
    const change = (await db.improvements(this.o.pool)).changes.find((x) => String(x.id) === c.params[0]);
    return change?.project_id ? this.closed(c, change.project_id) : false;
  }

  /** For a draft send: has the proposal been edited since this approval was requested? */
  private async proposalStale(a: db.ApprovalDetail): Promise<string | null> {
    const v = (a.view ?? {}) as { proposalKey?: string; proposalVersion?: number };
    if (!v.proposalKey) return null;
    const latest = await db.latestDocument(this.o.pool, a.client, "proposal", v.proposalKey);
    // Review C1: compare the version this request would send, not the latest at request time.
    if (latest && (v.proposalVersion === undefined || latest.version !== v.proposalVersion)) {
      return `The draft was edited (now version ${latest.version}) after this approval was requested. Approving this request would not send: its content no longer matches. The task will request approval of the new version.`;
    }
    return null;
  }
}

export { esc };
