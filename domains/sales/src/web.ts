import { Allocator } from "../../../src/core/allocator.ts";

/**
 * Reading the public web for Sales (batch 2; ADR-0034). Every outside source
 * sits behind an interface with a fake; nothing here opens a network
 * connection. The real adapters (M1) would sit behind the same interfaces:
 * a page fetcher (for example a self-hosted crawler) and a business directory.
 *
 * Rules, in code:
 * - http(s) only; no credentials in the URL; no IP addresses, localhost or
 *   internal names;
 * - no Google Maps (maps hosts and /maps paths are refused): listings come
 *   from a directory interface or the owner's own CSV;
 * - no logins: login and account paths are refused, and a page with a
 *   password field is not returned;
 * - robots.txt is honoured for our agent name and "*"; a robots file that
 *   cannot be read (server error) means "do not fetch";
 * - one shared limit for all fetches and one per host (the allocator, ADR-0029);
 * - page text is untrusted (ADR-0007): returned as data, never as instructions.
 */
export const USER_AGENT = "WorkforceSalesBot";
export const MAX_PAGE_BYTES = 512 * 1024;
export const MAX_TEXT_CHARS = 20_000;

export type RawResponse = { status: number; contentType: string; body: string };
export interface PageSource {
  get(url: string, signal?: AbortSignal): Promise<RawResponse>;
}

export type DirectoryEntry = { name: string; category: string; city: string; website?: string; phone?: string; email?: string; sourceUrl: string };
export interface BusinessDirectory {
  search(q: { category: string; city: string; limit: number }, signal?: AbortSignal): Promise<DirectoryEntry[]>;
}

// ---- URL policy ---------------------------------------------------------------
const MAPS_HOST = /(^|\.)(maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl)$/;
const LOGIN_PATH = /\/(login|log-in|signin|sign-in|signup|sign-up|register|account|my-account|wp-admin|wp-login\.php|admin|dashboard|checkout|cart)(\/|$|\?|\.)/i;

export function urlRefusal(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "only http and https pages are fetched";
  if (u.username || u.password) return "URLs with credentials are not fetched";
  const host = u.hostname.toLowerCase();
  if (/^[\d.]+$/.test(host) || host.includes(":") || host === "localhost" || !host.includes(".") || /\.(local|internal|lan|corp|home|test|invalid)$/.test(host)) return "IP addresses, localhost and internal names are not fetched";
  if (MAPS_HOST.test(host) || (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/maps(\/|$)/.test(u.pathname))) return "Google Maps is not scraped; use the directory search or a CSV";
  if (LOGIN_PATH.test(u.pathname + "/")) return "login, account and checkout pages are not fetched";
  return null;
}

// ---- robots.txt ---------------------------------------------------------------
type Group = { agents: string[]; rules: Array<{ allow: boolean; path: string }> };
function parseRobots(txt: string): Group[] {
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const line of txt.split(/\r?\n/)) {
    const l = line.replace(/#.*/, "").trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(l);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const val = m[2]!.trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], rules: [] };
        groups.push(cur);
      }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
    } else if ((key === "allow" || key === "disallow") && cur) {
      if (val) cur.rules.push({ allow: key === "allow", path: val });
      else if (key === "disallow") cur.rules.push({ allow: true, path: "/" }); // "Disallow:" (empty) allows all
      lastWasAgent = false;
    } else lastWasAgent = false;
  }
  return groups;
}
const ruleMatches = (pattern: string, path: string) => {
  const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\\\$$/, "$")}`);
  return re.test(path);
};

/** Does robots.txt allow this agent to fetch this path? The longest matching rule wins; Allow wins a tie. */
export function robotsAllows(txt: string, agent: string, pathAndQuery: string): boolean {
  const groups = parseRobots(txt);
  const a = agent.toLowerCase();
  const mine = groups.filter((g) => g.agents.some((x) => x !== "*" && a.includes(x)));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  let best: { allow: boolean; len: number } | null = null;
  for (const g of use) {
    for (const r of g.rules) {
      if (!ruleMatches(r.path, pathAndQuery)) continue;
      const len = r.path.length;
      if (!best || len > best.len || (len === best.len && r.allow)) best = { allow: r.allow, len };
    }
  }
  return best ? best.allow : true;
}

// ---- page text ----------------------------------------------------------------
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: "-", mdash: "-", copy: "©", reg: "®", trade: "™", "#39": "'", "#8377": "₹" };
const decode = (s: string) => s.replace(/&(#\d+|#x[0-9a-f]+|[a-z]+\d*);/gi, (m, e: string) => {
  const k = e.toLowerCase();
  if (ENT[k]) return ENT[k]!;
  if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
  if (k.startsWith("#")) return String.fromCodePoint(Number(k.slice(1)));
  return m;
});

/** Visible text of an HTML page: scripts, styles, comments and hidden elements dropped; tags removed. */
export type PageMeta = { viewport: boolean; description: string | null; structuredData: string[] };
export function pageText(html: string): { title: string; text: string; hasPasswordField: boolean; links: string[]; meta: PageMeta } {
  const meta: PageMeta = {
    viewport: /<meta[^>]+name\s*=\s*["']viewport["']/i.test(html),
    description: decode((/<meta[^>]+name\s*=\s*["']description["'][^>]*content\s*=\s*["']([^"']*)["']/i.exec(html)?.[1] ?? "").trim()).slice(0, 300) || null,
    structuredData: [...html.matchAll(/"@type"\s*:\s*"([A-Za-z]+)"/g)].map((m) => m[1]!).slice(0, 20),
  };
  const hasPasswordField = /<input[^>]+type\s*=\s*["']?password/i.test(html);
  const title = decode((/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim()).slice(0, 200);
  const links = [...html.matchAll(/<a\s[^>]*href\s*=\s*["']([^"'#]+)["']/gi)].map((m) => m[1]!).slice(0, 100);
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|template|svg|head|title)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<([a-z0-9]+)[^>]*(hidden|display\s*:\s*none|visibility\s*:\s*hidden|aria-hidden\s*=\s*["']true)[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr|\/section)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ");
  const text = decode(body).replace(/[ \t\f\v]+/g, " ").replace(/\s*\n\s*/g, "\n").replace(/\n{2,}/g, "\n").trim();
  return { title, text, hasPasswordField, links, meta };
}

export type FetchedPage = { url: string; fetchedAt: string; title: string; text: string; truncated: boolean; links: string[]; meta: PageMeta };
export type FetchRefusal = { refused: string };

/** The only way Sales reads a page: policy, robots.txt, shared limits, then the page source. */
export class PoliteFetcher {
  /** Pages this fetcher returned, by URL, with when: facts may cite only these (provenance). */
  readonly fetched = new Map<string, string>();
  private readonly robots = new Map<string, Promise<string | null>>(); // host -> robots text, or null = do not fetch (one read per host, shared)
  private readonly source: PageSource;
  private readonly allocator: Allocator;
  private readonly now: () => Date;
  constructor(source: PageSource, allocator: Allocator, now: () => Date = () => new Date()) {
    this.source = source;
    this.allocator = allocator;
    this.now = now;
  }

  private robotsFor(u: URL, agentId: string, signal?: AbortSignal): Promise<string | null> {
    const key = `${u.protocol}//${u.host}`;
    let p = this.robots.get(key);
    if (!p) {
      p = this.readRobots(key, agentId, signal);
      this.robots.set(key, p);
    }
    return p;
  }

  private async readRobots(key: string, agentId: string, signal?: AbortSignal): Promise<string | null> {
    await this.limit(`${key}/robots.txt`, agentId, signal);
    let txt: string | null;
    try {
      const r = await this.source.get(`${key}/robots.txt`, signal);
      txt = r.status >= 200 && r.status < 300 ? r.body.slice(0, 64 * 1024) : r.status >= 400 && r.status < 500 ? "" : null;
    } catch {
      txt = null; // unreachable robots: be conservative
    }
    return txt;
  }

  private async limit(url: string, agentId: string, signal?: AbortSignal): Promise<void> {
    await this.allocator.acquire("page_fetch", agentId, signal ? { signal } : {});
    await this.allocator.acquire(Allocator.fetchResource(url), agentId, signal ? { signal } : {});
  }

  async fetch(url: string, agentId: string, signal?: AbortSignal): Promise<FetchedPage | FetchRefusal> {
    const why = urlRefusal(url);
    if (why) return { refused: why };
    const u = new URL(url);
    const robots = await this.robotsFor(u, agentId, signal);
    if (robots === null) return { refused: "robots.txt could not be read; the site is not fetched" };
    if (!robotsAllows(robots, USER_AGENT, u.pathname + u.search)) return { refused: "robots.txt does not allow this page" };
    await this.limit(url, agentId, signal);
    const r = await this.source.get(url, signal);
    if (r.status === 401 || r.status === 403) return { refused: "the page needs a login" };
    if (r.status < 200 || r.status >= 300) return { refused: `the page answered ${r.status}` };
    if (!/^text\/html|^text\/plain/i.test(r.contentType)) return { refused: `pages of type ${r.contentType.split(";")[0]} are not read` };
    const raw = r.body.length > MAX_PAGE_BYTES ? r.body.slice(0, MAX_PAGE_BYTES) : r.body;
    const p = /html/i.test(r.contentType) ? pageText(raw) : { title: "", text: raw, hasPasswordField: false, links: [], meta: { viewport: false, description: null, structuredData: [] } };
    if (p.hasPasswordField) return { refused: "the page is a login form" };
    const truncated = p.text.length > MAX_TEXT_CHARS || r.body.length > MAX_PAGE_BYTES;
    const fetchedAt = this.now().toISOString();
    this.fetched.set(u.toString(), fetchedAt);
    return { url: u.toString(), fetchedAt, title: p.title, text: p.text.slice(0, MAX_TEXT_CHARS), truncated, links: p.links, meta: p.meta };
  }
}

// ---- fakes --------------------------------------------------------------------
export type WebFixture = { note: string; pages: Record<string, { status?: number; contentType?: string; body: string }> };

/** A recorded set of pages; anything else is a 404. Records every request. */
export class FixtureWeb implements PageSource {
  readonly requests: string[] = [];
  private readonly f: WebFixture;
  constructor(f: WebFixture) {
    this.f = f;
  }
  async get(url: string): Promise<RawResponse> {
    this.requests.push(url);
    const p = this.f.pages[url];
    if (!p) return { status: 404, contentType: "text/html", body: "<h1>Not found</h1>" };
    return { status: p.status ?? 200, contentType: p.contentType ?? "text/html; charset=utf-8", body: p.body };
  }
}

export type DirectoryFixture = { note: string; entries: DirectoryEntry[] };
export class FixtureDirectory implements BusinessDirectory {
  readonly queries: Array<{ category: string; city: string; limit: number }> = [];
  private readonly f: DirectoryFixture;
  constructor(f: DirectoryFixture) {
    this.f = f;
  }
  async search(q: { category: string; city: string; limit: number }): Promise<DirectoryEntry[]> {
    this.queries.push(q);
    return this.f.entries.filter((e) => e.category === q.category && e.city.toLowerCase() === q.city.toLowerCase()).slice(0, q.limit);
  }
}
