import { BlockList, isIP } from "node:net";
import { Allocator } from "../../../src/core/allocator.ts";
import { maskLink } from "./contact.ts";

/**
 * Reading the public web for Sales (batch 2; ADR-0034). Every outside source
 * sits behind an interface with a fake; nothing here opens a network
 * connection. The real adapters (M1) would sit behind the same interfaces:
 * a page fetcher (for example a self-hosted crawler) and a business directory.
 *
 * Rules, in code:
 * - http(s) on ports 80 and 443 only; no credentials in the URL; no IP
 *   addresses, localhost, internal names or names made to point inside;
 * - for a lead, only its own home page and links exactly as this code found
 *   them on its site (LeadSite), so nothing can be added to a URL;
 * - a network adapter has every resolved address and every redirect checked
 *   (FetchGuard); without those checks its answer is not used;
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
export const MAX_REDIRECTS = 5;

export type RawResponse = { status: number; contentType: string; body: string };
/**
 * The checks only the adapter can trigger, because only it sees name
 * resolution and redirects. Both throw when the request must stop.
 */
export interface FetchGuard {
  /** Call after resolving `host` and before connecting, on every hop, with all addresses found. Then connect to one of these addresses only (never resolve again). */
  addresses(host: string, ips: readonly string[]): void;
  /** Call before following a redirect, with its target. Never follow a redirect inside the HTTP library. */
  redirect(url: string): Promise<void>;
}

/**
 * One page. A real adapter MUST call `guard.addresses` for every connection
 * and `guard.redirect` for every redirect. The fetcher refuses the answer of
 * any source except FixtureWeb (which opens no connection) when a hop was not
 * checked. It cannot see where the adapter really connects: that is the
 * adapter's duty, and its review.
 */
export interface PageSource {
  get(url: string, guard: FetchGuard, signal?: AbortSignal): Promise<RawResponse>;
}

export type DirectoryEntry = { name: string; category: string; city: string; website?: string; phone?: string; email?: string; sourceUrl: string };
export interface BusinessDirectory {
  search(q: { category: string; city: string; limit: number }, signal?: AbortSignal): Promise<DirectoryEntry[]>;
}

// ---- URL policy ---------------------------------------------------------------
const MAPS_HOST = /(^|\.)(maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl)$/;
const LOGIN_PATH = /\/(login|log-in|signin|sign-in|signup|sign-up|register|account|my-account|wp-admin|wp-login\.php|admin|dashboard|checkout|cart)(\/|$|\?|\.)/i;
const INTERNAL_SUFFIX = /\.(local|localdomain|localhost|internal|intranet|lan|corp|home|test|invalid|arpa|svc|onion)$/;
/** Public names that resolve to whatever address the name says, often an inside one. */
const REBINDING = /(^|\.)(nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me|vcap\.me|rbndr\.us|traefik\.me|lacolhost\.com|local\.gd)$/;
/** An IPv4 address written inside a name, with dots or dashes. */
const EMBEDDED_IP = /(^|[.-])(\d{1,3}[.-]){3}\d{1,3}([.-]|$)/;
export const MAX_URL_CHARS = 2000;

/** The host in lower case without trailing dots ("localhost." is localhost). */
const hostOf = (u: URL) => {
  let h = u.hostname.toLowerCase(), end = h.length;
  while (end > 0 && h[end - 1] === ".") end--;
  return h.slice(0, end);
};

export function urlRefusal(raw: string): string | null {
  if (raw.length > MAX_URL_CHARS) return "the URL is too long";
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return "not a URL";
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "only http and https pages are fetched";
  if (u.username || u.password) return "URLs with credentials are not fetched";
  const host = hostOf(u);
  if (/^[\d.]+$/.test(host) || host.includes(":") || !host.includes(".") || INTERNAL_SUFFIX.test(host) || REBINDING.test(host) || EMBEDDED_IP.test(host)) return "IP addresses, localhost and internal names are not fetched";
  // The parser drops the scheme's own port, so anything left is another one.
  if (u.port) return "only the standard web ports are fetched (80 for http, 443 for https)";
  if (MAPS_HOST.test(host) || (/(^|\.)google\.[a-z.]+$/.test(host) && /^\/maps(\/|$)/.test(u.pathname))) return "Google Maps is not scraped; use the directory search or a CSV";
  const path = u.pathname.replace(/%([0-7][0-9a-f])/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  if (LOGIN_PATH.test(path + "/")) return "login, account and checkout pages are not fetched";
  return null;
}

// ---- addresses ----------------------------------------------------------------
const list = (type: "ipv4" | "ipv6", nets: ReadonlyArray<[string, number]>) => {
  const b = new BlockList();
  for (const [net, prefix] of nets) b.addSubnet(net, prefix, type);
  return b;
};
const NOT_PUBLIC_V4 = list("ipv4", [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]]);
/** IPv6 is allowed only from the global unicast block, less the parts that are special or carry an IPv4 address. */
const GLOBAL_V6 = list("ipv6", [["2000::", 3]]);
const SPECIAL_V6 = list("ipv6", [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]);

/** Why this resolved address may not be connected to; null for a public one. */
export function addressRefusal(ip: string): string | null {
  const kind = ip.includes("%") ? 0 : isIP(ip);
  const ok = kind === 4 ? !NOT_PUBLIC_V4.check(ip, "ipv4") : kind === 6 ? GLOBAL_V6.check(ip, "ipv6") && !SPECIAL_V6.check(ip, "ipv6") : false;
  return ok ? null : "the name leads to an internal or reserved address";
}

// ---- a lead's site --------------------------------------------------------------
const MAX_LINKS_KEPT = 500;
/** One form for comparing: no fragment, no trailing dot, no empty query. */
function canonical(raw: string, base?: URL): URL {
  const u = new URL(raw, base);
  u.hash = "";
  if (!u.search) u.search = "";
  if (u.hostname.endsWith(".")) u.hostname = hostOf(u);
  return u;
}
const bare = (host: string) => host.replace(/^www\./, "");

/**
 * What may be fetched for one lead: the home page of its own domain, and
 * links exactly as code found them on pages of that domain. A model cannot
 * add anything to a URL. It can still choose which found link is fetched.
 */
export class LeadSite {
  readonly domain: string;
  private readonly found = new Set<string>();
  constructor(domain: string) {
    let d = domain.trim().toLowerCase();
    while (d.endsWith(".")) d = d.slice(0, -1);
    this.domain = bare(d);
    if (urlRefusal(`https://${this.domain}/`) !== null || new URL(`https://${this.domain}/`).hostname !== this.domain) throw new Error("not a public web domain");
  }
  owns(u: URL): boolean {
    return bare(hostOf(u)) === this.domain;
  }
  allows(u: URL): boolean {
    return (this.owns(u) && u.pathname === "/" && !u.search) || this.found.has(u.href);
  }
  /** Links of a fetched page; only the lead's own pages add to the list. */
  learn(page: URL, links: readonly string[]): void {
    if (!this.owns(page)) return;
    for (const l of links) {
      if (this.found.size >= MAX_LINKS_KEPT) return;
      if (l.length > MAX_URL_CHARS) continue;
      try {
        this.found.add(canonical(l, page).href);
      } catch {
        // not a URL: nothing to remember
      }
    }
  }
}

// ---- robots.txt ---------------------------------------------------------------
type Group = { agents: string[]; rules: Array<{ allow: boolean; path: string }> };
function parseRobots(txt: string): Group[] {
  const groups: Group[] = [];
  let cur: Group | null = null;
  let lastWasAgent = false;
  for (const line of txt.split(/\r?\n/)) {
    // Cut by position, not by pattern: the file is outside content.
    const hash = line.indexOf("#");
    const l = hash < 0 ? line : line.slice(0, hash);
    const colon = l.indexOf(":");
    const name = l.slice(0, colon).trim();
    if (colon < 0 || !/^[A-Za-z-]+$/.test(name)) continue;
    const key = name.toLowerCase();
    const val = l.slice(colon + 1).trim();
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
/**
 * "*" is any run of characters and a final "$" is the end of the path. Matched
 * piece by piece, each at its first place, without a regular expression, so
 * many wildcards cost no more than one pass each.
 */
function ruleMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0]!)) return false;
  let at = parts[0]!.length;
  if (parts.length === 1) return !anchored || at === path.length;
  const last = anchored ? parts.pop()! : null;
  for (let i = 1; i < parts.length; i++) {
    const found = path.indexOf(parts[i]!, at);
    if (found < 0) return false;
    at = found + parts[i]!.length;
  }
  return last === null || (path.length - last.length >= at && path.endsWith(last));
}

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
  if (k.startsWith("#")) {
    const n = k.startsWith("#x") ? parseInt(k.slice(2), 16) : Number(k.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : "\uFFFD";
  }
  return m;
});

type Tag = { name: string; closing: boolean; selfClosing: boolean; attrs: Map<string, { value: string; quoted: boolean }>; end: number };
const SPACE = /\s/;
/** The tag that starts at `from`, read in one pass; null when the page ends inside it. */
function readTag(html: string, from: number): Tag | null {
  const n = html.length;
  let i = from + 1;
  const closing = html[i] === "/";
  if (closing) i++;
  const stop = (c: string) => c === "/" || c === ">" || SPACE.test(c);
  let start = i;
  while (i < n && !stop(html[i]!)) i++;
  const name = html.slice(start, i).toLowerCase();
  const attrs: Tag["attrs"] = new Map();
  let selfClosing = false;
  while (i < n) {
    const c = html[i]!;
    if (c === ">") return { name, closing, selfClosing, attrs, end: i + 1 };
    if (c === "/" || SPACE.test(c)) {
      selfClosing = c === "/";
      i++;
      continue;
    }
    selfClosing = false;
    start = i++;
    while (i < n && html[i] !== "=" && !stop(html[i]!)) i++;
    const key = html.slice(start, i).toLowerCase();
    while (i < n && SPACE.test(html[i]!)) i++;
    let value = "", quoted = false;
    if (html[i] === "=") {
      i++;
      while (i < n && SPACE.test(html[i]!)) i++;
      const q = html[i];
      if (q === '"' || q === "'") {
        const close = html.indexOf(q, i + 1);
        if (close < 0) return null;
        value = html.slice(i + 1, close);
        quoted = true;
        i = close + 1;
      } else {
        start = i;
        while (i < n && html[i] !== ">" && !SPACE.test(html[i]!)) i++;
        value = html.slice(start, i);
      }
    }
    if (!attrs.has(key)) attrs.set(key, { value, quoted });
  }
  return null;
}

/** Elements with no content, so nothing to skip. */
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
/** Their content is not markup and ends only at their own closing tag. */
const RAW_TEXT = new Set(["script", "style", "noscript", "title", "textarea", "xmp", "iframe"]);
const DROPPED = new Set(["script", "style", "noscript", "title", "template", "svg", "iframe"]);
const BREAKS = new Set(["br", "/p", "/div", "/li", "/h1", "/h2", "/h3", "/h4", "/h5", "/h6", "/tr", "/section"]);
const isHidden = (t: Tag) =>
  t.attrs.has("hidden") || t.attrs.get("aria-hidden")?.value.toLowerCase() === "true" ||
  (t.attrs.get("class")?.value.split(/\s+/).includes("hidden") ?? false) ||
  /display:none|visibility:hidden/i.test(t.attrs.get("style")?.value.replace(/\s+/g, "") ?? "");

/**
 * Visible text of an HTML page: scripts, styles, comments and hidden elements
 * dropped; tags removed. One pass over the page, so its cost grows with its
 * size only. Anything opened and never closed (comment, tag, script, hidden
 * element) hides the rest of the page.
 */
export type PageMeta = { viewport: boolean; description: string | null; structuredData: string[] };
export function pageText(html: string): { title: string; text: string; hasPasswordField: boolean; links: string[]; meta: PageMeta } {
  const out: string[] = [];
  const links: string[] = [];
  let title: string | null = null, description: string | null = null, viewport = false, hasPasswordField = false;
  let skip: { name: string; depth: number } | null = null;
  let at = 0, text = 0; // where to look next; where the text not yet taken begins
  const take = (to: number) => {
    if (!skip) out.push(html.slice(text, to));
  };
  while (at < html.length) {
    const lt = html.indexOf("<", at);
    if (lt < 0) break;
    const next = html[lt + 1] ?? "";
    if (!/[a-zA-Z/!?]/.test(next)) {
      at = lt + 1; // "1 < 2" is text
      continue;
    }
    take(lt);
    if (next === "!" || next === "?") {
      const comment = html.startsWith("<!--", lt);
      const close = html.indexOf(comment ? "-->" : ">", lt + 2);
      at = text = close < 0 ? html.length : close + (comment ? 3 : 1);
      out.push(" ");
      continue;
    }
    const t = readTag(html, lt);
    if (!t) {
      at = text = html.length;
      break;
    }
    at = text = t.end;
    if (t.name === "a" && !t.closing) {
      const href = t.attrs.get("href");
      if (href?.quoted && links.length < 100) {
        const link = decode(href.value);
        if (link && !href.value.includes("#")) links.push(link);
      }
    } else if (t.name === "input" && t.attrs.get("type")?.value.toLowerCase().startsWith("password")) {
      hasPasswordField = true;
    } else if (t.name === "meta" && !t.closing) {
      const name = t.attrs.get("name")?.value.toLowerCase();
      if (name === "viewport") viewport = true;
      if (name === "description") description ??= decode((t.attrs.get("content")?.value ?? "").trim()).slice(0, 300) || null;
    }
    const opens = !t.closing && !VOID.has(t.name) && !(t.name === "svg" && t.selfClosing);
    if (opens && RAW_TEXT.has(t.name)) {
      const close = new RegExp(`</${t.name}(?=[\\s/>])`, "gi");
      close.lastIndex = t.end;
      const found = close.exec(html);
      const to = found ? found.index : html.length;
      if (t.name === "title") title ??= found ? decode(html.slice(t.end, to).replace(/\s+/g, " ").trim()).slice(0, 200) : null;
      if (!skip && !DROPPED.has(t.name) && !isHidden(t)) out.push(" ", html.slice(t.end, to));
      at = text = to; // the closing tag is read like any other
      out.push(" ");
      continue;
    }
    if (skip) {
      if (t.name === skip.name) {
        if (opens) skip.depth++;
        else if (t.closing && --skip.depth === 0) skip = null;
      }
      continue;
    }
    if (opens && (DROPPED.has(t.name) || isHidden(t))) {
      skip = { name: t.name, depth: 1 };
      out.push(" ");
      continue;
    }
    out.push(BREAKS.has(t.closing ? `/${t.name}` : t.name) ? "\n" : " ");
  }
  take(html.length);
  const body = decode(out.join("")).replace(/[ \t\f\v]+/g, " ").split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
  const structuredData = [...html.matchAll(/"@type"\s*:\s*"([A-Za-z]+)"/g)].map((m) => m[1]!).slice(0, 20);
  return { title: title ?? "", text: body, hasPasswordField, links, meta: { viewport, description, structuredData } };
}

export type FetchedPage = { url: string; fetchedAt: string; title: string; text: string; truncated: boolean; links: string[]; meta: PageMeta };
export type FetchRefusal = { refused: string };

/** The only way Sales reads a page: policy, robots.txt, shared limits, then the page source. */
export class PoliteFetcher {
  /** Pages this fetcher returned, by URL, with when: facts may cite only these (provenance). */
  readonly fetched = new Map<string, string>();
  private readonly robots = new Map<string, Promise<string | null>>(); // host -> robots text, or null = do not fetch (one read per host, shared)
  private readonly sites = new Map<string, LeadSite>();
  private readonly source: PageSource;
  private readonly allocator: Allocator;
  private readonly now: () => Date;
  constructor(source: PageSource, allocator: Allocator, now: () => Date = () => new Date()) {
    this.source = source;
    this.allocator = allocator;
    this.now = now;
  }

  /** The rules for one lead's site; what is found there is remembered for that domain. Throws for a domain that is never fetched. */
  site(domain: string): LeadSite {
    const made = new LeadSite(domain);
    const known = this.sites.get(made.domain);
    if (known) return known;
    this.sites.set(made.domain, made);
    return made;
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
      const got = await this.guarded(new URL(`${key}/robots.txt`), null, agentId, true, signal);
      if ("refused" in got) return null;
      const r = got.response;
      txt = r.status >= 200 && r.status < 300 ? r.body.slice(0, 64 * 1024) : r.status >= 400 && r.status < 500 ? "" : null;
    } catch {
      txt = null; // unreachable robots: be conservative
    }
    return txt;
  }

  /** One call of the page source, with the guard it must use. A redirect stays on the same site. */
  private async guarded(start: URL, site: LeadSite | null, agentId: string, isRobots: boolean, signal?: AbortSignal): Promise<{ url: URL; response: RawResponse } | FetchRefusal> {
    let current = start;
    let checked = this.source instanceof FixtureWeb; // the fake opens no connection
    let stopped: string | null = null;
    let hops = 0;
    const stop = (why: string): never => {
      stopped ??= why;
      throw new Error(stopped);
    };
    const unchecked = "the page source did not check the address it connected to";
    const guard: FetchGuard = {
      addresses: (host, ips) => {
        if (stopped) stop(stopped);
        if (host.toLowerCase() !== current.hostname) stop(unchecked);
        if (!ips.length) stop("the name has no address");
        for (const ip of ips) {
          const why = addressRefusal(ip);
          if (why) stop(why);
        }
        checked = true;
      },
      redirect: async (to) => {
        if (stopped) stop(stopped);
        if (!checked) stop(unchecked);
        if (++hops > MAX_REDIRECTS) stop("too many redirects");
        let next: URL;
        try {
          next = canonical(to, current);
        } catch {
          return stop("a redirect to something that is not a URL");
        }
        const why = urlRefusal(next.href);
        if (why) stop(why);
        if (bare(hostOf(next)) !== bare(hostOf(start)) && !site?.owns(next)) stop("a redirect to another site is not followed");
        if (!isRobots) {
          const robots = await this.robotsFor(next, agentId, signal);
          if (robots === null) stop("robots.txt could not be read; the site is not fetched");
          else if (!robotsAllows(robots, USER_AGENT, next.pathname + next.search)) stop("robots.txt does not allow this page");
        }
        await this.limit(next.href, agentId, signal);
        current = next;
        checked = this.source instanceof FixtureWeb;
      },
    };
    let response: RawResponse;
    try {
      response = await this.source.get(start.href, guard, signal);
    } catch (err) {
      if (stopped) return { refused: stopped };
      throw err;
    }
    // Also when the adapter caught what the guard threw, or never asked.
    if (stopped) return { refused: stopped };
    if (!checked) return { refused: unchecked };
    return { url: current, response };
  }

  private async limit(url: string, agentId: string, signal?: AbortSignal): Promise<void> {
    await this.allocator.acquire("page_fetch", agentId, signal ? { signal } : {});
    await this.allocator.acquire(Allocator.fetchResource(url), agentId, signal ? { signal } : {});
  }

  /** `site` limits the fetch to one lead's site (LeadSite). Everything that fetches for a lead passes it. */
  async fetch(url: string, agentId: string, site?: LeadSite, signal?: AbortSignal): Promise<FetchedPage | FetchRefusal> {
    const why = urlRefusal(url);
    if (why) return { refused: why };
    const u = canonical(url);
    if (site) {
      if (!site.allows(u)) return { refused: "only the lead's home page and links found on its site are fetched, exactly as found" };
      if (maskLink(u.href) !== u.href) return { refused: "a link that holds a phone number or email is not fetched" };
    }
    const robots = await this.robotsFor(u, agentId, signal);
    if (robots === null) return { refused: "robots.txt could not be read; the site is not fetched" };
    if (!robotsAllows(robots, USER_AGENT, u.pathname + u.search)) return { refused: "robots.txt does not allow this page" };
    await this.limit(u.href, agentId, signal);
    const got = await this.guarded(u, site ?? null, agentId, false, signal);
    if ("refused" in got) return got;
    const { response: r, url: final } = got;
    if (r.status === 401 || r.status === 403) return { refused: "the page needs a login" };
    if (r.status < 200 || r.status >= 300) return { refused: `the page answered ${r.status}` };
    if (!/^text\/html|^text\/plain/i.test(r.contentType)) return { refused: `pages of type ${r.contentType.split(";")[0]} are not read` };
    const raw = r.body.length > MAX_PAGE_BYTES ? r.body.slice(0, MAX_PAGE_BYTES) : r.body;
    const p = /html/i.test(r.contentType) ? pageText(raw) : { title: "", text: raw, hasPasswordField: false, links: [], meta: { viewport: false, description: null, structuredData: [] } };
    if (p.hasPasswordField) return { refused: "the page is a login form" };
    const truncated = p.text.length > MAX_TEXT_CHARS || r.body.length > MAX_PAGE_BYTES;
    const fetchedAt = this.now().toISOString();
    this.fetched.set(final.href, fetchedAt);
    site?.learn(final, p.links);
    return { url: final.href, fetchedAt, title: p.title, text: p.text.slice(0, MAX_TEXT_CHARS), truncated, links: p.links, meta: p.meta };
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
