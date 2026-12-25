import type { IncomingHttpHeaders } from "node:http";
import type { Upload } from "./body.ts";
import type { NavItem, Safe } from "./html.ts";

/**
 * Per-domain console pages (ADR-0033). A domain describes its pages as data;
 * the console that hosts them (today the BI console) registers them behind
 * its own login, same-origin and CSRF checks. A domain never imports another
 * domain's console: a composition root outside src/ and domains/ (apps/)
 * passes each domain's pages in.
 *
 * Rules, checked when the console starts:
 * - the domain name is a slug, and is not a path the console already serves;
 * - every route and nav link lives under /<domain>/ (or is /<domain>);
 * - every route needs a logged-in operator (there is no public domain page);
 * - two domains cannot register the same name.
 */
export type PageContext = {
  url: URL;
  params: string[];
  /** The logged-in operator (decisions are recorded as this person). */
  operator: string;
  csrf: string;
  page(title: string, body: Safe, status?: number): void;
  /** Answers with data instead of a page, behind the same sign-in and host checks. */
  json(body: unknown): void;
  redirect(to: string): void;
  /** Sends bytes as a download that the browser never opens or runs. `name`: plain letters, digits, dot and dash. */
  download?(name: string, data: Buffer): void;
  /** Reads a form and checks its CSRF token; on a bad token the 403 is already sent and this returns null. */
  form(): Promise<Map<string, string[]> | null>;
  /** Reads a multipart upload (text fields and at most one file) and checks its CSRF token, as form(). */
  multipart(limitBytes: number): Promise<Upload | null>;
  audit(action: string, target: string, details: Record<string, unknown>): Promise<void>;
  /** ADR-0084, for the town: what the browser sent with the request, and an answer under headers of one's own. */
  headers?: IncomingHttpHeaders;
  respond?(status: number, headers: Record<string, string>, body: string | Buffer): void;
};

export type DomainRoute = { method: "GET" | "POST"; path: RegExp; handler: (c: PageContext) => Promise<void> };
/** One line of the console's "Needs me" page: something waits for the owner. */
export type Waiting = { label: string; count: number; href: string };
/** A sentence on the home page saying what needs the owner, and where to go. */
export type Need = { href: string; text: string };
/** What a set of pages brings to the home page. Numbers and company names only. */
export type HomePart = { needs: Need[]; companies: Safe; work: Safe };
export type DomainPages = {
  domain: string; nav: readonly NavItem[]; routes: readonly DomainRoute[]; needsMe?: () => Promise<Waiting[]>;
  home?: () => Promise<HomePart>;
  /** Counts for the menu that are not lines of their own, by address. */
  badge?: () => Promise<Record<string, number>>;
};

const SLUG = /^[a-z][a-z0-9-]{1,30}$/;
const esc = (s: string) => s.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");

/** The first path segment of each anchored route pattern ("^\/approvals\/..." gives "approvals"). */
export function firstSegments(patterns: readonly RegExp[]): Set<string> {
  const out = new Set<string>();
  for (const p of patterns) {
    const m = /^\^\\?\/([a-z0-9-]+)/.exec(p.source);
    if (m) out.add(m[1]!);
  }
  return out;
}

/** Checks a set of domain pages against the console's own paths. Throws on the first problem. */
export function validatePages(all: readonly DomainPages[], taken: (path: string) => boolean, reserved: ReadonlySet<string> = new Set()): void {
  const seen = new Set<string>();
  for (const p of all) {
    if (!SLUG.test(p.domain)) throw new Error(`console pages: bad domain name "${p.domain}"`);
    if (seen.has(p.domain)) throw new Error(`console pages: "${p.domain}" registered twice`);
    seen.add(p.domain);
    if (reserved.has(p.domain) || taken(`/${p.domain}`) || taken(`/${p.domain}/`) || taken(`/${p.domain}/x`)) throw new Error(`console pages: "/${p.domain}" is already a console path`);
    const prefix = `/${p.domain}`;
    for (const [href] of p.nav) {
      if (href !== prefix && !href.startsWith(`${prefix}/`) && !href.startsWith(`${prefix}?`)) throw new Error(`console pages: nav link ${href} is outside ${prefix}/`);
    }
    // The route's pattern must be anchored to the prefix: "^\/<domain>" then "\/" or "$" or "(?:".
    const head = new RegExp(`^\\^\\\\?/${esc(p.domain)}(\\\\/|\\$|\\(\\?:\\\\/)`);
    for (const r of p.routes) {
      if (r.method !== "GET" && r.method !== "POST") throw new Error(`console pages: method ${String(r.method)} not allowed`);
      if (!head.test(r.path.source)) throw new Error(`console pages: route ${r.path.source} is not anchored under ${prefix}/`);
      if (r.path.flags.includes("i") || r.path.flags.includes("m")) throw new Error(`console pages: route ${r.path.source} may not use flags i or m`);
    }
  }
}
