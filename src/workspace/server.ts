import { readdirSync, readFileSync } from "node:fs";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first, readForm, readMultipart, readUploads, TooLarge, type Upload, type UploadedFile, UUID_PATTERN } from "../console/body.ts";
import { clientAddress, limitKey } from "../console/client-address.ts";
import { cookieName, HSTS, readCookies } from "../console/cookies.ts";
import { RefusalLog } from "../console/refusals.ts";
import { csrfField, html, maskPhones, type Safe } from "../console/html.ts";
import { feedbackRoutes } from "./feedback-routes.ts";
import { helpRoutes } from "./help-routes.ts";
import { safePage } from "../help/agent.ts";
import { fileRoutes } from "./file-routes.ts";
import { goalRoutes } from "./goal-routes.ts";
import { keptNote } from "./memory-pages.ts";
import { memoryRoutes, memoryStore } from "./memory-routes.ts";
import { outcomeRoutes } from "./outcome-routes.ts";
import { repeatRoutes, repeatTop } from "./repeat-routes.ts";
import { runnerRoutes } from "./runner-routes.ts";
import { toolRoutes } from "./tool-routes.ts";
import type { Tool } from "../connectors/types.ts";
import type { Project } from "../agents/projects.ts";
import { sitesOf } from "./project-pages.ts";
import { moneyRoutes } from "./money-routes.ts";
import { worthRoutes } from "./worth-routes.ts";
import { afterLine, beforeLine } from "./money-pages.ts";
import { guidePage } from "./guide-pages.ts";
import { tourRoutes } from "./tour-routes.ts";
import { newsRoutes, newsStore } from "./news-routes.ts";
import { reportBox } from "./report-pages.ts";
import { reportRoutes, reportStore } from "./report-routes.ts";
import { newForYou, newsChoices } from "./news-pages.ts";
import { businessStore, chooseKind, firstFiles, kindRoutes, offered } from "./kind-pages.ts";
import { checklist, tourCard } from "./tour-pages.ts";
import { frontSettings, type FrontSettings } from "./front-pages.ts";
import { signInDoorway } from "./access-pages.ts";
import { doorDocument } from "./door-page.ts";
import { accessRoutes } from "./access-routes.ts";
import { deviceName, KEPT_SECONDS, keptRoutes, keptSection } from "./kept.ts";
import { frontHome, frontRoutes, frontStyle } from "./front-routes.ts";
import { dressPage, lookChoices, lookFiles, lookRoutes, lookStore, noteAccept, playful, type Cookies } from "./look-routes.ts";
import { BUSINESS_KINDS } from "./business-kinds.ts";
import { examplesFor, pick } from "./file-questions.ts";
import { leaveRoutes } from "./leave-routes.ts";
import { findBox } from "./find-pages.ts";
import { findRoutes, findStore } from "./find-routes.ts";
import { askHome, firstAnswer, firstDay, startCard } from "./start-pages.ts";
import { searchWords } from "./guide-topics.ts";
import { passkeys as passkeysAt, type Passkeys } from "../passkeys/config.ts";
import { PASSKEY_SCRIPT_TAG } from "../passkeys/script.ts";
import { confirmFresh, passkeyRoutes, type PasskeySite } from "./passkey-routes.ts";
import { confirmPage } from "./passkey-pages.ts";
import { face, KEY_AGENTS } from "./key-agents.ts";
import { MAX_FILE_BYTES, WorkspaceFiles } from "./files.ts";
import { ACCOUNT_EVERYWHERE, AttemptLimiter, Busy, Gate, MAX_BATCH_FILES } from "./limits.ts";
import * as view from "./pages.ts";
import { startOf, townRoutes, type TownFiles } from "./town-routes.ts";
import { startChoice, startPanel, townNote } from "./town-pages.ts";
import { townFeed } from "./town-feed.ts";
import { newToken, WorkspaceStore, type Me, type Passwords } from "./store.ts";
import { ownerName } from "../console/owner-name.ts";

/**
 * The company users' site (ADR-0042): its own process, port and cookie, on a
 * database login that can only call the wf.ws_* member functions. It has no
 * route to the operator console. The database decides who may see what; this
 * server only asks and shows the answer.
 */
export type WorkspaceOptions = {
  pool: Pool;
  passwords: Passwords;
  /** Where the invite links point; defaults to the address the server listens on. */
  publicUrl?: string;
  allowedHosts?: string[];
  /** How long a request may take to arrive, unless it is a signed-in person's upload. One minute. */
  arrivalMs?: number;
  /** The owner's switch for the real AI provider (ADR-0057). The site only says which is on. */
  realAi?: boolean;
  /** The tools a company can connect (ADR-0069). */
  tools?: readonly Tool[];
  /** Whether this installation may reach outside tools. The site only says so. */
  toolsOn?: boolean;
  /** The checked list of free tools (ADR-0072). Without it the pages say there is no list yet. */
  projects?: readonly Project[];
  secureCookies?: boolean;
  /** A proxy on this computer stands in front: its X-Forwarded-For says whose request it is. */
  trustProxy?: boolean;
  /** ADR-0054: the passkey RP ID, if not the host name of `publicUrl`. */
  rpId?: string;
  limiter?: AttemptLimiter;
  /** The master key file for company files (ADR-0043). Without it the site has no file pages. */
  masterKeyFile?: string;
  /** The key file for help attachments (ADR-0053). Without it a message cannot carry a file. */
  helpKeyFile?: string;
  /** The public site's files, named by the app (ADR-0086). Without them the public pages are their words alone. */
  frontFiles?: TownFiles;
  /** The town's files, named by the app (ADR-0083). With them there is a town, one press from the desk (ADR-0098). */
  town?: TownFiles;
  /** The public front (decision 52): the product's name, where to write, and the owner's own door. */
  productName?: string;
  contactEmail?: string;
  ownerDoor?: string;
  /** The clock the seasons and festivals go by (ADR-0082); only tests and the demo set it. */
  now?: () => Date;
};

const SECURITY_HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
  "Cross-Origin-Opener-Policy": "same-origin",
};

/** Only the pages that use passkeys may run the one script and ask this site for options. */
const WITH_SCRIPT = `${SECURITY_HEADERS["Content-Security-Policy"]}; script-src 'self'; connect-src 'self'`;

const ACCOUNT_LIMIT = 5;
const ADDRESS_LIMIT = 20;
const MIN_PASSWORD = 12;
const MAX_PASSWORD = 1024;

/** Places (account from address) that have signed in are remembered, at most this many. */
const KNOWN_PLACES = 10_000;

/** What the database refused, said to a person. */
const REFUSED: Record<string, [status: number, title: string, text: string]> = {
  WF151: [404, "Not found", "No such page."],
  WF152: [403, "Not allowed", "Only a company admin may do this."],
  WF153: [400, "Check what you entered", "Something is missing or not well formed (an email address, or a name of 1 to 100 characters)."],
  WF154: [409, "Already there", "Someone with that email is already listed. Enable them, or make a new link."],
  WF155: [409, "Not done", "The company must keep at least one active admin."],
  WF156: [410, "Link not valid", "This link is unknown, already used, expired or replaced. Ask a company admin for a new one."],
  WF157: [409, "Cannot undo", "Nothing was changed: the person has changed since, or this change was already undone or has no undo."],
  WF158: [409, "Nothing done", "That is not possible as things stand now, or nothing would change. Reload the page."],
  WF240: [400, "Try again", "That took too long or was already used. Go back and try again."],
  WF241: [401, "Not accepted", "That was not accepted."],
  WF242: [409, "Not added", "That device is already registered, or you have ten already."],
  WF245: [403, "Confirm it is you", "Confirm it is you, then try again."],
  WF141: [409, "Changed meanwhile", "The lead changed while you were looking. Reload the page. Nothing was removed."],
  WF142: [409, "Being worked on", "An agent is working on this lead right now. Try again in a few minutes."],
  WF143: [400, "Leave the name out", "The reason is kept, so it must not name the lead. Nothing was removed."],
  WF270: [409, "No AI key", "There is no AI key. Nothing was done."],
  WF271: [409, "Nothing to undo", "There is nothing to undo."],
  WF273: [404, "Not found", "No such page."],
  WF290: [404, "Not found", "No such page."],
  WF291: [409, "Already there", "The practice task is already there. Remove it before starting it again."],
  WF292: [409, "Nothing to remove", "There is no practice to remove."],
  WF293: [400, "Check what you entered", "That is not a place in the tour."],
  WF300: [404, "Not found", "That tool does not belong to that department."],
  WF302: [409, "Not allowed", "Changes are not allowed for that tool, or the numbers are too old. Nothing was changed."],
  WF294: [409, "Practice only", "A practice result is not saved, sent or asked about."],
  WF247: [409, "Shared computer", "This is a shared computer: no passkey is saved here."],
  WF249: [503, "Busy", "Too many sign-ins at once. Try again in a moment."],
  WF159: [409, "Not done", "The history cannot be changed."],
  WF190: [409, "Agents are stopped", "Agents are stopped, so that was not done."],
  WF191: [409, "Nothing done", "Nothing of your company's was stopped. Reload the page."],
  WF192: [409, "Already stopped", "Your company's agents are already stopped."],
  get WF193(): [number, string, string] { return [403, "Not allowed", `${ownerName()} stopped the agents. Only ${ownerName()} can start them again.`]; },
  WF194: [400, "Say why", "Say why, in 1 to 500 characters. Nothing was changed."],
  WF197: [409, "Cannot undo", "Something was done with these files since they were handed over. Nothing was changed."],
};

const isLoopback = (host: string) => {
  if (host === "localhost" || host === "::1") return true;
  const m = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return !!m && m.slice(1).every((x) => Number(x) <= 255);
};

const same = (a: string | undefined, b: string | undefined) => {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

type Ctx = { req: IncomingMessage; res: ServerResponse; url: URL; params: string[] };
type SignedCtx = Ctx & { /** the page shows the tour in its own place */ ownTour?: boolean; me: Me; session: string; form: Map<string, string[]>; file?: Upload["file"]; receive?: Receive };
/** Reads the request's files one at a time, after checking the form token. */
export type Receive = (onFile: (file: UploadedFile) => Promise<void>) => Promise<void>;
/** `upload`: the form is multipart; a number: one file, and at most this many bytes; "many": up to 50 files. */
type SignedRoute = { method: string; path: RegExp; handler: (c: SignedCtx) => Promise<void>; upload?: number | "many" | undefined; /** also for a session that may only add a passkey */ anySession?: boolean };
class Forged extends Error {}
/** Bigger than 50 files of the largest size, so that one that is too big is refused alone. */
const BATCH = { perFile: MAX_FILE_BYTES, total: MAX_BATCH_FILES * MAX_FILE_BYTES + 1024 * 1024, parts: 1000 };
/** An upload is held in memory while it is read and encrypted, so only so many at once. */
const UPLOADS_AT_ONCE = 8;

export class WorkspaceServer {
  readonly server: Server;
  private readonly store: WorkspaceStore;
  private files: WorkspaceFiles | null = null;
  private readonly o: WorkspaceOptions;
  private readonly front: FrontSettings;
  private readonly limiter: AttemptLimiter;
  private readonly gate = new Gate(2);
  private hosts = new Set<string>();
  private base = "";
  private dummy: Promise<string> | null = null;
  private readonly open: Array<{ method: string; path: RegExp; handler: (c: Ctx) => Promise<void> }> = [];
  private readonly signed: SignedRoute[] = [];
  private uploads = 0;
  private readonly known = new Set<string>();
  /** Rate-limited sign-ins need no sign-in, so they are not written one row each (ADR-0045). */
  private readonly refused: RefusalLog;
  private passkeys: Passkeys = { on: false, why: "the site is not listening yet" };

  constructor(o: WorkspaceOptions) {
    this.o = o;
    this.front = frontSettings(o);
    this.store = new WorkspaceStore(o.pool);
    this.limiter = o.limiter ?? new AttemptLimiter();
    // The first from an address in a window is a row in the company's log; how many followed goes to this process's log.
    this.refused = new RefusalLog(async (action, who, detail) => {
      if (action.endsWith("_summary")) return console.warn(`workspace: ${String(detail.count)} more sign-ins refused by the rate limit`);
      await this.store.loginFailed(who.slice(who.indexOf("\n") + 1), "rate_limited");
    });
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err) => this.fail(res, err, req));
    });
    // A request is read as its files are dealt with, so 50 large ones may take longer than the usual 5 minutes.
    // Only a signed-in person's upload gets this long: see `arrivalMs` in handle().
    this.server.requestTimeout = 15 * 60_000;
    this.publicRoutes();
    const site = this.passkeySite();
    passkeyRoutes(site);
    const files = o.masterKeyFile ? new WorkspaceFiles(o.pool, o.masterKeyFile) : null;
    this.files = files;
    this.outcomePages(files); // before the department pages: /d/outcome is its own
    if (files) this.filePages(files); // before the plain department page
    this.memberRoutes();
    newsRoutes({
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status, refresh) => this.show(c as SignedCtx, title, body, status, refresh),
      redirect: (res, to) => this.redirect(res, to),
    }, o.pool);
    reportRoutes({
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    }, o.pool);
    kindRoutes({
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    }, o.pool);
    lookRoutes((method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }), (res, to) => this.redirect(res, to), o.pool);
    tourRoutes({
      store: this.store,
      kind: async (session) => (await businessStore(this.o.pool).get(session)).kind,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
      notFound: (res) => this.plain(res, 404, "Not found", "No such page."),
    });
    runnerRoutes({
      store: this.store,
      files,
      realAi: o.realAi === true,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    });
    toolRoutes({
      store: this.store,
      files,
      tools: o.tools ?? [],
      toolsOn: o.toolsOn === true,
      projects: o.projects ?? [],
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    });
    moneyRoutes({
      store: this.store,
      realAi: o.realAi === true,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
      bytes: (res, headers, data) => this.bytes(res, headers, data),
    });
    worthRoutes({
      store: this.store,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    });
    feedbackRoutes({
      store: this.store,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    });
    helpRoutes({
      store: this.store,
      keyFile: o.helpKeyFile ?? null,
      on: (method, path, handler, upload) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"], upload }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    });
    findRoutes({
      files,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    }, o.pool);
    leaveRoutes({
      files,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
      begin: (res, headers) => void res.writeHead(200, { ...SECURITY_HEADERS, ...headers }),
      says: view.inWords,
    }, o.pool);
    goalRoutes({
      store: this.store,
      realAi: o.realAi === true,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    });
    memoryRoutes({
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    }, o.pool);
    if (o.town) {
      townRoutes({
        pool: o.pool,
        store: this.store,
        open: (method, path, handler) => this.open.push({ method, path, handler }),
        on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
        send: (res, status, type, body, headers = {}) => {
          res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, ...headers });
          res.end(body);
        },
        redirect: (res, to, headers) => this.redirect(res, to, headers),
        cookies: (req) => this.cookies(req),
        cookie: (name, value, maxAge) => this.cookie(name, value, maxAge),
        now: () => o.now?.() ?? new Date(),
      }, o.town);
    }
    repeatRoutes({
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
    }, o.pool);
  }

  /** Loopback unless told otherwise, as the operator console does. */
  listen(port: number, host = "127.0.0.1", opts: { allowNonLoopback?: boolean } = {}): Promise<number> {
    if (!isLoopback(host) && !opts.allowNonLoopback) throw new Error(`refusing to listen on ${host}: the workspace binds to a loopback address unless allowNonLoopback is set`);
    return new Promise((resolve, reject) =>
      this.server.listen(port, host, () => {
        const bound = (this.server.address() as { port: number }).port;
        const name = host.includes(":") ? `[${host}]` : host;
        const allowed = this.o.allowedHosts ?? [];
        this.hosts = new Set([name, "localhost", ...allowed].map((n) => `${n.toLowerCase()}:${bound}`));
        for (const n of allowed) this.hosts.add(n.toLowerCase());
        this.base = (this.o.publicUrl ?? `http://${name}:${bound}`).replace(/\/+$/, "");
        try {
          this.passkeys = passkeysAt(this.base, this.o.rpId);
        } catch (err) {
          this.server.close();
          return reject(err);
        }
        resolve(bound);
      }),
    );
  }

  /** Whether passkeys work at this site's address, and if not why (for the owner; staff see nothing). */
  passkeyState(): Passkeys {
    return this.passkeys;
  }

  close(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.server.close(() => resolve());
      this.server.closeIdleConnections();
    }).then(() => this.refused.flush());
  }

  // ---- plumbing ------------------------------------------------------------------
  private send(res: ServerResponse, status: number, body: string, headers: Record<string, string | string[]> = {}): void {
    const script = body.includes(PASSKEY_SCRIPT_TAG) ? { "Content-Security-Policy": WITH_SCRIPT } : {};
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", ...SECURITY_HEADERS, ...script, ...headers });
    res.end(body);
  }
  private redirect(res: ServerResponse, to: string, headers: Record<string, string | string[]> = {}): void {
    res.writeHead(303, { Location: to, ...SECURITY_HEADERS, ...headers });
    res.end();
  }
  private plain(res: ServerResponse, status: number, title: string, text: string, headers: Record<string, string> = {}): void {
    this.send(res, status, view.signedOut(title, html`<p class="warn">${text}</p><p><a href="/">Back to the start</a></p>`), headers);
  }
  /**
   * What the desk lists, each asked as this person. Recent files only for someone in one to three
   * departments who is not an admin, so that looking at the desk never counts as an admin opening one.
   */
  private async desk(c: SignedCtx): Promise<view.Desk> {
    const suggestions = (await this.store.suggestions(c.session)).filter((s) => s.state === "waiting");
    const results = (await this.store.outcome(c.session)).results.filter((r) => r.status === "new").slice(0, 5);
    const few = this.files && !c.me.isAdmin && c.me.departments.length <= 3 ? c.me.departments : [];
    const rooms = await Promise.all(few.map(async (d) => ({ slug: d.slug, name: d.name, files: (await this.files!.list(c.session, d.slug, null, null)).files.slice(0, 4) })));
    return { suggestions, results, rooms };
  }
  /** Every signed-in page carries the person's notices, read as it is made. */
  private async show(c: SignedCtx, title: string, body: Safe, status = 200, refresh?: string): Promise<void> {
    // ADR-0051: every page says so while agents are stopped, and when that cannot be read.
    const stop = await this.store.stopStatus(c.session).catch((err) => {
      if ((err as { code?: string }).code === "WF150") throw err;
      return null;
    });
    const from = c.url.pathname.startsWith("/help") ? undefined : (safePage(c.url.pathname) ?? undefined);
    const help = await this.store.helpStatus(c.session);
    // A repeated job the person's agent brings (ADR-0087), on the desk, What's new and a department's page.
    if (status < 400) body = html`${await repeatTop(this.o.pool, c.me, c.session, c.url.pathname)}${body}`;
    // An admin has every department: those of their kind of business and those in use are listed, the others stand one press away.
    const b = c.me.isAdmin ? await businessStore(this.o.pool).get(c.session) : null;
    const kind = b?.kind && Object.hasOwn(BUSINESS_KINDS, b.kind) ? BUSINESS_KINDS[b.kind]! : null;
    const rail = {
      ...(b ? { used: [...(await businessStore(this.o.pool).used(c.session)), ...(kind ? [...Object.keys(kind.departments), ...kind.files.map((f) => f.department)] : [])] } : {}),
      path: c.url.pathname,
      waiting: await this.store.parcelCounts(c.session),
      results: (await this.store.outcome(c.session)).departments.reduce((n, d) => n + d.new, 0),
    };
    const news = (await newsStore(this.o.pool).list(c.session)).new;
    // ADR-0082: nothing playful beside a refusal, a warning about the account or stopped agents.
    const calm = status >= 400 || !playful(c.url.pathname) || !stop || stop.stopped || !!help.outage || news.some((n) => n.security);
    const dress = calm ? null : dressPage({ me: c.me, path: c.url.pathname, body, look: await lookStore(this.o.pool).get(c.session), now: this.now(), cookies: this.pageCookies(c.req, c.res) });
    this.send(c.res, status, view.signedIn(c.me, title, body, news, await this.store.agentCounts(c.session), view.stopBanner(c.me, stop), { ...help, ...(from ? { from } : {}) }, rail, c.ownTour ? "" : tourCard(c.me, await this.store.tour(c.session), c.url.pathname), refresh, dress));
  }
  private now(): Date {
    return this.o.now?.() ?? new Date();
  }
  /** Small cookies of the dressing, added to whatever else the answer sets. */
  private pageCookies(req: IncomingMessage, res: ServerResponse): Cookies {
    return {
      get: (name) => this.cookies(req).get(name),
      set: (name, value, maxAge) => void res.appendHeader("Set-Cookie", this.cookie(name, value, maxAge)),
    };
  }
  /** maxAge null: gone when the browser closes (a shared computer). */
  private cookie(name: string, value: string, maxAge: number | null): string {
    return `${cookieName(name, !!this.o.secureCookies)}=${value}; HttpOnly; SameSite=Strict; Path=/${maxAge === null ? "" : `; Max-Age=${maxAge}`}${this.o.secureCookies ? "; Secure" : ""}`;
  }
  private cookies(req: IncomingMessage): Map<string, string> {
    return readCookies(req, !!this.o.secureCookies);
  }
  /** The sender's address as the limits count it. */
  private address(req: IncomingMessage): string {
    return limitKey(clientAddress(req, !!this.o.trustProxy));
  }
  private async refuseSignIn(req: IncomingMessage, company: string): Promise<void> {
    await this.refused.record("workspace_login_refused", `${this.address(req)}\n${company}`);
  }
  private sameOrigin(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (origin === undefined) return true; // non-browser clients; the form token still applies
    return origin === `${this.o.secureCookies ? "https" : "http"}://${req.headers.host}`;
  }

  private fail(res: ServerResponse, err: unknown, req?: IncomingMessage): void {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof TooLarge) return this.plain(res, 413, "Too large", "That request is too large.");
    if (err instanceof BadRequest) return this.plain(res, 400, "Bad request", "That request could not be read.");
    if (err instanceof Busy) return this.plain(res, 503, "Busy", "Too many sign-ins at once. Try again in a moment.", { "Retry-After": "5" });
    const code = (err as { code?: string })?.code ?? "";
    if (code === "22021" || code === "22P05") return this.plain(res, 400, "Bad request", "That text holds characters that cannot be stored.");
    const known = REFUSED[code];
    // a private link that no longer works is answered at the door
    if (known) return req?.url?.startsWith("/invite/") ? this.turnedAway(res, known[0], known[1], known[2]) : this.plain(res, known[0], known[1], known[2]);
    // Never show internals: the details go to this process's log, the page only a reference.
    const ref = randomBytes(4).toString("hex");
    console.error(`workspace error ${ref}: ${maskPhones(String((err as Error)?.stack ?? err)).slice(0, 2000)}`);
    // For the owner's alerts: that it happened and its reference, nothing of what was asked for.
    const session = req ? this.cookies(req).get("wfw_session") : undefined;
    if (session) this.store.helpSiteError(session, ref).catch(() => {});
    this.send(res, 500, view.signedOut("Error", html`<p class="warn">Something went wrong (reference ${ref}). The details are in the site's log.</p><p><a href="/help?ref=${ref}">Get help</a></p>`));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Someone sending a byte at a time does not hold a connection for long, even after an early
    // answer: the timer always runs, and does nothing to a request that has fully arrived.
    const slow = setTimeout(() => { if (!req.complete) req.destroy(); }, this.o.arrivalMs ?? 60_000);
    slow.unref();
    if (this.o.secureCookies) res.setHeader("Strict-Transport-Security", HSTS);
    if (!this.hosts.has(String(req.headers.host ?? "").toLowerCase())) return this.plain(res, 421, "Wrong host", "This site is not served under that host name.");
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://workspace.local");
    } catch {
      return this.plain(res, 400, "Bad request", "That request could not be read.");
    }
    for (const r of this.open) {
      const m = r.method === req.method ? r.path.exec(url.pathname) : null;
      if (m) return r.handler({ req, res, url, params: m.slice(1) });
    }
    for (const r of this.signed) {
      const m = r.method === req.method ? r.path.exec(url.pathname) : null;
      if (!m) continue;
      const session = this.cookies(req).get("wfw_session") ?? "";
      const signIn = () => (req.method === "GET" ? this.redirect(res, "/login") : this.plain(res, 401, "Sign in", "Sign in first."));
      // "/" is the public home for someone with no sign-in cookie (decision 52).
      if (!session && req.method === "GET" && url.pathname === "/") {
        const home = frontHome(req, url, this.front, !!this.o.frontFiles);
        return this.send(res, 200, home.body, home.headers);
      }
      if (!session) return signIn();
      if (req.method === "POST" && !this.sameOrigin(req)) return this.plain(res, 403, "Forbidden", "Cross-origin request refused.");
      try {
        const me: Me = r.anySession ? await this.anyMe(session) : await this.store.me(session);
        me.passkeys = this.passkeys.on;
        me.town = !!this.o.town;
        // Outcome holds no files, Courier or agents, and being in it gives nothing (ADR-0055): it is never offered as a choice.
        me.departments = me.departments.filter((d) => d.slug !== "outcome");
        const ctx: SignedCtx = { req, res, url, params: m.slice(1), me, session, form: new Map() };
        const forged = () => this.plain(res, 403, "Forbidden", "The form token is missing or wrong. Reload the page and try again.");
        if (req.method !== "POST") return await r.handler(ctx);
        if (r.upload === undefined) {
          ctx.form = await readForm(req);
          if (!same(first(ctx.form, "_csrf"), me.csrf)) return forged();
          noteAccept(req.method, url.pathname, this.pageCookies(req, res));
          return await this.withFresh(ctx, r);
        }
        if (this.uploads >= UPLOADS_AT_ONCE) return this.plain(res, 503, "Busy", "Too many uploads at once. Try again in a moment.", { "Retry-After": "5" });
        this.uploads++;
        clearTimeout(slow); // signed in, and one of the few uploads at once
        try {
          if (r.upload === "many") {
            let trusted = false;
            const check = (fields: Map<string, string>) => {
              if (!same(fields.get("_csrf"), me.csrf)) throw new Forged();
              trusted = true;
            };
            ctx.receive = async (onFile) => {
              const fields = await readUploads(req, BATCH, async (file, sent) => {
                if (!trusted) check(sent); // the form sends its token before its files
                await onFile(file);
              });
              if (!trusted) check(fields);
            };
            try {
              return await r.handler(ctx);
            } catch (err) {
              if (err instanceof Forged) return forged();
              throw err;
            } finally {
              req.resume(); // whatever was not read is thrown away, so the answer arrives
            }
          }
          const upload = await readMultipart(req, r.upload).catch((err) => {
            if (err instanceof TooLarge) return null;
            throw err;
          });
          if (!upload) return this.plain(res, 413, "Too large", "A file may be 20 MB at most.");
          ctx.form = new Map([...upload.fields].map(([k, v]) => [k, [v]]));
          ctx.file = upload.file;
          return same(first(ctx.form, "_csrf"), me.csrf) ? await r.handler(ctx) : forged();
        } finally {
          this.uploads--;
        }
      } catch (err) {
        const code = (err as { code?: string }).code;
        if (code === "WF150") return signIn();
        if (code === "WF243") return req.method === "GET" ? this.redirect(res, "/devices/first") : this.plain(res, 403, "Add a passkey", "Add a passkey before anything else.");
        throw err;
      }
    }
    this.plain(res, 404, "Not found", "No such page.");
  }

  // ---- passkeys and the fresh check (ADR-0054) ---------------------------------------
  /** A session that may only add a passkey has no ws_me; its own function says who and which form token. */
  private async anyMe(session: string): Promise<Me> {
    const mine = await this.store.passkeyMine(session);
    return { userId: "", company: "", companyName: "", email: mine.email, name: mine.name, isAdmin: false, csrf: mine.csrf, departments: [] };
  }
  private passkeySite(): PasskeySite {
    return {
      store: this.store,
      limiter: this.limiter,
      passwords: this.o.passwords,
      passkeys: () => this.passkeys,
      run: (job) => this.gate.run(job),
      open: (method, path, handler) => this.open.push({ method, path, handler }),
      signed: (method, path, handler, anySession) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"], ...(anySession ? { anySession } : {}) }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      bare: (c, title, body, status = 200) => this.send(c.res, status, view.signedOut(title, html`${body}<form method="post" action="/logout">${csrfField(c.me.csrf)}<button>Sign out</button></form>`)),
      formPage: (res, status, title, body) => this.formPage(res, status, title, body),
      openForm: (c) => this.openForm(c),
      send: (res, status, type, body, headers = {}) => {
        res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, ...headers });
        res.end(body);
      },
      redirect: (res, to, headers) => this.redirect(res, to, headers),
      plain: (res, status, title, text, headers) => this.plain(res, status, title, text, headers),
      cookie: (name, value, maxAge) => this.cookie(name, value, maxAge),
      cookies: (req) => this.cookies(req),
      address: (req) => this.address(req),
      refuse: (req, company) => this.refuseSignIn(req, company),
      known: (here) => this.remember(here),
      landing: () => this.landing(),
    };
  }
  /**
   * A submitted form, with the confirmation it may carry. If the database then asks for one
   * (WF245 names the action and the thing), the person is shown "Confirm it is you", which
   * sends the same form again.
   */
  private async withFresh(c: SignedCtx, r: SignedRoute): Promise<void> {
    // The script's request for options sends these fields too, with the answer still empty.
    const confirming = !!first(c.form, "fresh_response") || c.form.has("fresh_password");
    const ask = async (action: string, target: string, problem?: string) => {
      const keep = [...c.form].filter(([k]) => k !== "_csrf" && k !== "ai_key" && !k.startsWith("secret_") && !k.startsWith("fresh_")).flatMap(([k, vs]) => vs.map((v) => [k, v] as [string, string]));
      const byPasskey = this.passkeys.on && (await this.store.passkeyMine(c.session)).exclude.length > 0;
      await this.show(c, "Confirm it is you", confirmPage(c.me, c.url.pathname, action, target, keep, byPasskey, problem), 403);
    };
    if (confirming && !(await confirmFresh(this.passkeySite(), c))) {
      return ask(first(c.form, "fresh_action") ?? "", first(c.form, "fresh_target") ?? "", "That did not confirm it is you. Try again.");
    }
    try {
      await r.handler(c);
    } catch (err) {
      const e = err as { code?: string; detail?: string };
      if (e.code !== "WF245" || c.res.headersSent) throw err;
      const [action = "", target = ""] = (e.detail ?? "").split(" ");
      await ask(action, target);
    }
  }

  // ---- before sign-in ------------------------------------------------------------
  /** A page with a form for someone not signed in: a token in a cookie and in the form, against login CSRF. */
  private formPage(res: ServerResponse, status: number, title: string, body: (token: string) => Safe, headers: Record<string, string> = {}): void {
    const token = newToken();
    const door = title === "Sign in" ? signInDoorway(this.front) : "";
    this.door(res, status, title, html`${body(token)}${door}`, { "Set-Cookie": this.cookie("wfw_form", token, 600), ...headers });
  }
  /** A page at the door, in the public site's look (ADR-0086). Its policy is every page's. */
  private door(res: ServerResponse, status: number, title: string, body: Safe, headers: Record<string, string> = {}): void {
    this.send(res, status, doorDocument(title, body, this.front, !!this.o.frontFiles), headers);
  }
  /** Sent away from the door: the same words as anywhere, in the door's look. */
  private turnedAway(res: ServerResponse, status: number, title: string, text: string, headers: Record<string, string> = {}): void {
    this.door(res, status, title, html`<p class="warn">${text}</p><p><a href="/">Back to the start</a></p>`, headers);
  }
  private async openForm(c: Ctx): Promise<Map<string, string[]> | null> {
    const f = await readForm(c.req, 8 * 1024);
    if (same(first(f, "form_token"), this.cookies(c.req).get("wfw_form")) && this.sameOrigin(c.req)) return f;
    this.turnedAway(c.res, 403, "Forbidden", "The form expired. Go back, reload the page and try again.");
    return null;
  }

  private publicRoutes(): void {
    const on = (method: string, path: RegExp, handler: (c: Ctx) => Promise<void>) => this.open.push({ method, path, handler });
    accessRoutes({
      store: this.store,
      contact: this.front.contact,
      open: on,
      formPage: (res, status, title, body) => this.formPage(res, status, title, body),
      openForm: (c) => this.openForm(c),
      page: (res, status, title, body, headers) => this.door(res, status, title, body, headers),
      redirect: (res, to, headers) => this.redirect(res, to, headers),
      cookie: (name, value, maxAge) => this.cookie(name, value, maxAge),
      address: (req) => this.address(req),
    });
    on("GET", /^\/static\/console\.css$/, async ({ res }) => {
      res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "text/css; charset=utf-8", "Cache-Control": "max-age=300" });
      res.end(view.STYLE);
    });
    // The sign-in picture and the two typefaces (OFL, look/fonts): the only files served from disk, named here.
    for (const file of ["town.svg", ...readdirSync(new URL("./look/fonts/", import.meta.url)).filter((f) => f.endsWith(".woff2")).map((f) => `fonts/${f}`)]) {
      const data = readFileSync(new URL(`./look/${file}`, import.meta.url));
      const type = file.endsWith(".svg") ? "image/svg+xml" : "font/woff2";
      on("GET", new RegExp(`^\\/static\\/${file.replaceAll(".", "\\.")}$`), async ({ res }) => {
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "max-age=86400" });
        res.end(data);
      });
    }
    for (const a of KEY_AGENTS) {
      on("GET", new RegExp(`^\\/static\\/agent-${a.id}\\.svg$`), async ({ res }) => {
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "max-age=300" });
        res.end(face(a));
      });
    }
    frontRoutes({
      open: (path, handler) => on("GET", path, async (c) => handler(c)),
      send: (res, status, type, body, headers = {}) => {
        res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, ...headers });
        res.end(body);
      },
    }, this.front, this.o.frontFiles);
    for (const file of [...lookFiles(), frontStyle]) {
      on("GET", file.path, async ({ res }) => {
        res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": file.type, "Cache-Control": "max-age=300" });
        res.end(file.body);
      });
    }
    on("GET", /^\/login$/, async (c) => {
      const set = c.url.searchParams.has("set");
      const done = set ? html`<p class="ok">Your password is saved. Sign in with it.</p>` : undefined;
      this.formPage(c.res, 200, "Sign in", (t) => view.loginPage(t, done, this.passkeys.on, set));
    });
    on("POST", /^\/login$/, (c) => this.login(c));

    const link = /^\/invite\/([A-Za-z0-9_-]{43})$/;
    on("GET", link, async (c) => {
      const who = await this.store.invitePeek(c.params[0]!);
      const lost = who.purpose === "reset" ? await this.store.invitePasskeys(c.params[0]!) : undefined;
      this.formPage(c.res, 200, "Set your password", (t) => view.setPasswordPage(c.url.pathname, t, who, undefined, lost));
    });
    on("POST", link, async (c) => {
      const f = await this.openForm(c);
      if (!f) return;
      const who = await this.store.invitePeek(c.params[0]!); // a dead link costs no password hashing
      const password = first(f, "password") ?? "";
      const problem = this.passwordProblem(password, first(f, "again") ?? "");
      if (problem) {
        const lost = who.purpose === "reset" ? await this.store.invitePasskeys(c.params[0]!) : undefined;
        return this.formPage(c.res, 400, "Set your password", (t) => view.setPasswordPage(c.url.pathname, t, who, problem, lost));
      }
      const hash = await this.gate.run(() => this.o.passwords.hash(password));
      const remove = (f.get("remove") ?? []).filter((id) => new RegExp(`^${UUID_PATTERN}$`).test(id));
      if (remove.length) await this.store.inviteAcceptRemoving(c.params[0]!, hash, remove);
      else await this.store.inviteAccept(c.params[0]!, hash);
      this.redirect(c.res, "/login?set=1", { "Set-Cookie": this.cookie("wfw_form", "", 0) });
    });
  }

  private passwordProblem(password: string, again: string): string | null {
    if (password.length < MIN_PASSWORD) return `A password needs ${MIN_PASSWORD} characters or more.`;
    if (password.length > MAX_PASSWORD) return `A password may have ${MAX_PASSWORD} characters at most.`;
    return password === again ? null : "The two passwords are not the same.";
  }

  /** One answer for an unknown company, unknown email, wrong password and a disabled person. */
  private async login(c: Ctx): Promise<void> {
    const f = await this.openForm(c);
    if (!f) return;
    // Cleaned before anything is counted: the database never sees a null byte, so with one in it the same account would have a new count.
    const clean = (s: string) => s.replaceAll("\u0000", "").trim().toLowerCase();
    const company = clean(first(f, "company") ?? "").slice(0, 64);
    const email = clean(first(f, "email") ?? "").slice(0, 300);
    const password = (first(f, "password") ?? "").slice(0, MAX_PASSWORD + 1);
    const address = `address ${this.address(c.req)}`;
    const account = `account ${JSON.stringify([company, email])}`;
    const here = `${account} from ${address}`;
    // Tries from everywhere together end at a high cap, so anyone who knows an email could keep that account
    // shut. A place that has signed in to it before is not held to that cap, only to its own.
    const known = this.known.has(here);
    const keys: Array<[string, number]> = [[address, ADDRESS_LIMIT], [here, ACCOUNT_LIMIT]];
    if (!known) keys.push([account, ACCOUNT_EVERYWHERE]);
    if (!this.limiter.take(keys)) {
      await this.refuseSignIn(c.req, company);
      return this.turnedAway(c.res, 429, "Too many attempts", "Too many failed sign-ins. Wait 15 minutes.", { "Retry-After": "900" });
    }
    this.dummy ??= this.o.passwords.hash(newToken());
    const dummy = await this.dummy;
    const session = newToken();
    const shared = first(f, "shared") === "yes";
    const keep = !shared && first(f, "keep") === "yes";
    let kept = false as boolean;
    let needsPasskey = false as boolean;
    const signedIn = await this.gate.run(async () => {
      const found = await this.store.loginLookup(company, email);
      // The check always runs, against a stand-in when there is nobody, so the time taken says nothing.
      const matches = await this.o.passwords.verify(password, found.passwordHash ?? dummy);
      if (!matches || !found.userId || !found.passwordHash || password.length > MAX_PASSWORD) return false;
      try {
        await this.store.sessionCreate(found.userId, found.passwordHash, session, newToken());
        if (shared) await this.store.sessionShare(session);
        if (!this.passkeys.on) await this.store.passkeysOff(session);
        if (keep) kept = await this.store.sessionKeep(session, deviceName(c.req.headers["user-agent"]));
        return true;
      } catch (err) {
        if ((err as { code?: string }).code === "WF150") return false; // disabled or changed while we looked
        if ((err as { code?: string }).code === "WF246") return (needsPasskey = true); // said only after the right password
        throw err;
      }
    });
    if (!signedIn) {
      await this.store.loginFailed(company, "wrong");
      return this.formPage(c.res, 401, "Sign in", (t) => view.loginPage(t, html`<p class="warn">Wrong company, email or password.</p>`));
    }
    this.limiter.forget(here);
    if (!known) this.limiter.giveBack(account); // others' wrong tries stay counted
    this.remember(here);
    this.limiter.giveBack(address);
    if (needsPasskey) return this.formPage(c.res, 403, "Sign in", (t) => view.loginPage(t, html`<p class="warn">Your company signs you in with your fingerprint, face or PIN, not with a password. Use the button, or a backup code.</p>`, this.passkeys.on));
    const offer = this.passkeys.on && !shared && first(f, "new") === "1";
    this.redirect(c.res, offer ? "/devices?offer=1" : this.landing(), { "Set-Cookie": [this.cookie("wfw_session", session, shared ? null : kept ? KEPT_SECONDS : 8 * 3600), this.cookie("wfw_form", "", 0)] });
  }

  /** Where a person arrives after signing in; /town itself sends on whoever did not choose to start there. */
  private landing(): string {
    return this.o.town ? "/town?start" : "/";
  }

  private remember(here: string): void {
    this.known.delete(here);
    this.known.add(here);
    if (this.known.size > KNOWN_PLACES) this.known.delete(this.known.values().next().value!);
  }

  private outcomePages(files: WorkspaceFiles | null): void {
    outcomeRoutes({
      files,
      store: this.store,
      tools: this.o.tools ?? [],
      sites: sitesOf(this.o.projects ?? []),
      kept: async (session, me, result) => {
        const answers = await memoryStore(this.o.pool).ofResult(session, result);
        return answers.length ? keptNote(me, result, answers) : "";
      },
      // What the work cost, or will about cost (ADR-0059).
      before: async (session, department) => beforeLine(await this.store.moneyEstimate(session, department), this.o.realAi === true),
      after: async (session, result) => afterLine(await this.store.moneyResult(session, result)),
      kind: async (session) => (await businessStore(this.o.pool).get(session)).kind,
      on: (method, path, handler) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"] }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
      bytes: (res, headers, data) => this.bytes(res, headers, data),
      notFound: (res) => this.plain(res, 404, "Not found", "No such page."),
    });
  }

  private bytes(res: ServerResponse, headers: Record<string, string>, data: Buffer): void {
    res.writeHead(200, { ...SECURITY_HEADERS, ...headers, "Content-Length": String(data.length) });
    res.end(data);
  }

  private filePages(files: WorkspaceFiles): void {
    fileRoutes({
      files,
      store: this.store,
      on: (method, path, handler, upload) => this.signed.push({ method, path, handler: handler as SignedRoute["handler"], upload }),
      show: (c, title, body, status) => this.show(c as SignedCtx, title, body, status),
      redirect: (res, to) => this.redirect(res, to),
      bytes: (res, headers, data) => this.bytes(res, headers, data),
      notFound: (res) => this.plain(res, 404, "Not found", "No such page."),
    });
  }

  // ---- signed in -----------------------------------------------------------------
  private memberRoutes(): void {
    const on = (method: string, path: RegExp, handler: (c: SignedCtx) => Promise<void>) => this.signed.push({ method, path, handler });
    const gone = () => this.cookie("wfw_session", "", 0);

    on("GET", /^\/$/, async (c) => {
      // Who chose the town, is signed in and opens the site (typed, saved, or by a link from elsewhere) goes straight there;
      // "Simple page" inside the site, and the town sending somebody here with a reason, stay here.
      const opened = c.req.headers["sec-fetch-site"] === "none" || c.url.searchParams.has("hop");
      if (this.o.town && opened && !c.url.searchParams.has("why") && startOf(this.cookies(c.req), c.me.userId) !== "desk") return this.redirect(c.res, "/town?start");
      // "Getting started", the question of the kind of business under it, and the first files to add (ADR-0075).
      // With the town, its first three things (ADR-0083) stand here in place of the longer list until they are done.
      const setUp = this.o.town ? startPanel(c.me, await townFeed(this.o.pool, c.session)) : "";
      const list = (c.me.isAdmin && setUp) || checklist(c.me, await this.store.tour(c.session));
      const business = c.me.isAdmin ? await businessStore(this.o.pool).get(c.session) : null;
      const files = business ? firstFiles(c.me, business) : "";
      const ask = list && business && !offered(business.kind) ? chooseKind : "";
      // One thing stands beside the desk by itself; with more they share one column.
      const start = ask || (list && files) ? html`<div class="side">${list}${ask}${files}</div>` : list || files;
      const news = newForYou((await newsStore(this.o.pool).list(c.session)).new);
      const report = c.me.isAdmin && c.me.departments.some((d) => d.slug === "reports") ? reportBox(c.me, await reportStore(this.o.pool).list(c.session)) : "";
      const tour = await this.store.tour(c.session), desk = await this.desk(c);
      const day = this.files ? firstDay(c.me, tour, business, this.o.realAi === true, []) : null;
      if (day?.step === "ask") day.questions = pick(await this.files!.tables(c.session), 3);
      const done = await this.store.outcome(c.session), answer = day ? "" : firstAnswer(c.me, tour, done);
      // What the person's own files can answer; without such files, our examples for their first department.
      const own = day || answer || !this.files ? [] : pick(await this.files.tables(c.session), 3), home = c.me.departments[0]?.slug;
      const offer = own.length || day || answer || !home ? own : examplesFor(business?.kind ?? (await businessStore(this.o.pool).get(c.session)).kind, home).slice(0, 3).map((question) => ({ department: home, question }));
      const box = day || answer ? "" : askHome(c.me, offer, done.asks, this.o.realAi === true, !c.me.isAdmin);
      // Everybody's desk begins with the box; the tour stands lower down.
      c.ownTour = true;
      const first = answer ? { card: answer, tour: tourCard(c.me, tour, "/") } : day ? { card: startCard(c.me, day, beforeLine({ jobs: 0, averageMicro: null }, this.o.realAi === true)), tour: tourCard(c.me, tour, "/") } : null;
      await this.show(c, "Your desk", html`${this.o.town ? townNote(c.url.searchParams.get("why")) : ""}${c.me.isAdmin ? "" : setUp}${view.homePage(c.me, await this.store.parcelCounts(c.session), await this.store.agentCounts(c.session), !!this.o.masterKeyFile, desk, start, news, report, first, this.files ? findBox(c.me, await findStore(this.o.pool).home(c.session)) : "", box, first ? "" : tourCard(c.me, tour, "/"))}`);
    });
    on("GET", /^\/guide$/, async (c) => {
      const q = (c.url.searchParams.get("q") ?? "").replaceAll("\u0000", "").slice(0, 200);
      const words = searchWords(q);
      await this.show(c, "Guide", guidePage(c.me, q, words.length ? await this.store.guideSearch(c.session, words) : null));
    });
    on("GET", /^\/account$/, async (c) => {
      const done = c.url.searchParams.has("changed") ? html`<p class="ok">Password changed. Your other sessions were ended.</p>`
        : c.url.searchParams.has("saved") ? html`<p class="ok">Saved.</p>` : undefined;
      await this.show(c, "My account", view.accountPage(c.me, done, html`${keptSection(c.me.csrf, await this.store.keptList(c.session))}${newsChoices(c.me, await newsStore(this.o.pool).prefs(c.session))}${lookChoices(c.me, await lookStore(this.o.pool).get(c.session))}${this.o.town ? startChoice(c.me, startOf(this.cookies(c.req), c.me.userId)) : ""}`));
    });
    this.signed.push({ method: "POST", path: /^\/logout$/, anySession: true, handler: async (c) => {
      await this.store.passkeyLeave(c.session);
      this.redirect(c.res, "/login", { "Set-Cookie": gone() });
    } });
    on("POST", /^\/account\/sign-out-everywhere$/, async (c) => {
      await this.store.sessionEndAll(c.session);
      this.redirect(c.res, "/login", { "Set-Cookie": gone() });
    });
    keptRoutes({ store: this.store, on: (method, path, handler) => on(method, path, handler), redirect: (res, to, headers) => this.redirect(res, to, headers), gone });
    on("POST", /^\/account\/password$/, async (c) => {
      const refuse = (status: number, text: string) => this.show(c, "My account", view.accountPage(c.me, html`<p class="warn">${text}</p>`), status);
      const password = first(c.form, "password") ?? "";
      const problem = this.passwordProblem(password, first(c.form, "again") ?? "");
      if (problem) return refuse(400, problem);
      const key = `password ${c.me.userId}`;
      if (!this.limiter.take([[key, ACCOUNT_LIMIT]])) return refuse(429, "Too many wrong tries. Wait 15 minutes.");
      const old = await this.store.myPasswordHash(c.session);
      const right = await this.gate.run(() => this.o.passwords.verify((first(c.form, "current") ?? "").slice(0, MAX_PASSWORD), old));
      if (!right) return refuse(403, "The current password is wrong.");
      this.limiter.forget(key);
      const hash = await this.gate.run(() => this.o.passwords.hash(password));
      await this.store.changePassword(c.session, old, hash);
      this.redirect(c.res, "/account?changed=1");
    });

    const people = async (c: SignedCtx, notice?: Safe) =>
      await this.show(c, "People", view.peoplePage(c.me, await this.store.listUsers(c.session), notice, this.passkeys.on ? await this.store.passkeyCounts(c.session) : undefined));
    on("GET", /^\/people$/, (c) => people(c));
    on("POST", /^\/people\/invite$/, async (c) => {
      const invite = newToken();
      const email = first(c.form, "email") ?? "";
      await this.store.inviteUser(c.session, email, first(c.form, "name") ?? "", c.form.get("department") ?? [], first(c.form, "admin") === "yes", invite);
      await people(c, view.linkNotice(`${this.base}/invite/${invite}`, "invite", email.trim().toLowerCase()));
    });
    const UUID = `(${UUID_PATTERN})`;
    const person = (what: string, act: (c: SignedCtx, id: string) => Promise<unknown>) =>
      on("POST", new RegExp(`^\\/people\\/${UUID}\\/${what}$`), async (c) => {
        await act(c, c.params[0]!);
        this.redirect(c.res, "/people");
      });
    person("departments", (c, id) => this.store.setDepartments(c.session, id, c.form.get("department") ?? []));
    person("admin", (c, id) => {
      const to = first(c.form, "admin");
      if (to !== "yes" && to !== "no") throw new BadRequest("say admin or not");
      return this.store.setAdmin(c.session, id, to === "yes");
    });
    person("rename", (c, id) => this.store.renameUser(c.session, id, first(c.form, "name") ?? ""));
    person("disable", (c, id) => this.store.disableUser(c.session, id));
    person("enable", (c, id) => this.store.enableUser(c.session, id));
    on("POST", new RegExp(`^\\/people\\/${UUID}\\/link$`), async (c) => {
      const invite = newToken();
      const purpose = await this.store.newLink(c.session, c.params[0]!, invite);
      const email = (await this.store.listUsers(c.session)).find((p) => p.id === c.params[0])?.email ?? "them";
      await people(c, view.linkNotice(`${this.base}/invite/${invite}`, purpose, email));
    });

    const stopping = async (c: SignedCtx, notice?: Safe, status = 200) => {
      if (!c.me.isAdmin) return this.plain(c.res, 403, "Not allowed", "Only a company admin may do this.");
      await this.show(c, "Stop agents", view.stopPage(c.me, await this.store.stopStatus(c.session), notice), status);
    };
    on("GET", /^\/stop$/, (c) => stopping(c));
    on("POST", /^\/stop$/, async (c) => {
      await this.store.stopAgents(c.session, first(c.form, "reason") ?? "");
      this.redirect(c.res, "/stop");
    });
    on("POST", /^\/stop\/start$/, async (c) => {
      if (first(c.form, "confirm") !== "yes") return stopping(c, html`<p class="warn">Tick the box to confirm. Nothing was started.</p>`, 400);
      await this.store.startAgents(c.session, first(c.form, "note") ?? "");
      this.redirect(c.res, "/stop");
    });

    on("GET", /^\/changes$/, async (c) => {
      const before = c.url.searchParams.get("before");
      const list = await this.store.listChanges(c.session, before && /^\d{1,15}$/.test(before) ? Number(before) : null);
      await this.show(c, "Changes", view.changesPage(c.me, list));
    });
    on("POST", /^\/changes\/(\d{1,15})\/undo$/, async (c) => {
      await this.store.undo(c.session, Number(c.params[0]));
      this.redirect(c.res, "/changes");
    });
  }
}
