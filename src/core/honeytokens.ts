import { randomInt } from "node:crypto";

/**
 * Add-on E (ADR-0031): honeytokens. Random per-client strings planted in
 * places no agent may ever reach (an unshared fixture folder, a secrets-store
 * entry, a forbidden hostname, an internal service name). If one ever shows
 * up in a prompt or a tool result, something reached a forbidden place: the
 * run stops before the model sees it, the whole objective is cancelled, and a
 * person is alerted. One layer alongside the sandbox and least privilege,
 * not a replacement for them.
 *
 * Tokens are never logged in full: only a hint (first two characters, length, area).
 */
export const HONEYTOKEN_AREAS = ["fixture_dir", "secrets_store", "hostname", "service_name"] as const;
export type HoneytokenArea = (typeof HONEYTOKEN_AREAS)[number];
export type Honeytoken = { project: string; area: HoneytokenArea; token: string; /** set when generated; not stored */ stamp?: string };
/** Tokens per area, and the shortest tail of a cut-off token that still counts. */
export const PER_AREA = 3;
export const MIN_TAIL = 8;

const ALPHA = "abcdefghjkmnpqrstuvwxyz";
const ALNUM = "abcdefghjkmnpqrstuvwxyz23456789";
const pick = (s: string) => s[randomInt(s.length)]!;

/** A datestamp in one of several formats, from a random day in the last two years. */
function datestamp(): string {
  const d = new Date(Date.now() - randomInt(730) * 86_400_000);
  const y = String(d.getUTCFullYear());
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return [`${y}${m}${day}`, `${y.slice(2)}${m}${day}`, `${day}${m}${y.slice(2)}`, `${y}w${String(1 + randomInt(52)).padStart(2, "0")}`][randomInt(4)]!;
}

/**
 * New tokens for one client: PER_AREA per area, each at least 16 characters,
 * no two starting with the same character, each with its own datestamp, so
 * they share no prefix or pattern a filter could key on.
 */
export function generateHoneytokens(project: string): Honeytoken[] {
  const starts = new Set<string>();
  const stamps = new Set<string>();
  const out: Honeytoken[] = [];
  for (const area of HONEYTOKEN_AREAS) {
    for (let i = 0; i < PER_AREA; i++) {
      let start: string;
      do start = pick(ALPHA);
      while (starts.has(start));
      starts.add(start);
      let stamp: string;
      do stamp = datestamp();
      while (stamps.has(stamp));
      stamps.add(stamp);
      const body = Array.from({ length: 9 + randomInt(5) }, () => pick(ALNUM)).join("");
      const at = randomInt(body.length + 1);
      out.push({ project, area, token: `${start}${body.slice(0, at)}${stamp}${body.slice(at)}`, stamp });
    }
  }
  return out;
}

/** What may be logged about a token: never the token itself. */
export function hint(t: Pick<Honeytoken, "token" | "area">): string {
  return `${t.area}:${t.token.slice(0, 2)}…(${t.token.length})`;
}

export type HoneytokenMatch = { project: string; area: HoneytokenArea; hint: string; truncated: boolean };

/** Scans text for any planted token, including one cut off at the end of the text (a truncated listing). */
export class HoneytokenGuard {
  private readonly tokens: readonly Honeytoken[];
  constructor(tokens: readonly Honeytoken[]) {
    if (tokens.some((t) => t.token.length < MIN_TAIL)) throw new Error(`honeytokens must be at least ${MIN_TAIL} characters`);
    this.tokens = tokens;
  }
  get size(): number {
    return this.tokens.length;
  }
  scan(text: string): HoneytokenMatch | null {
    if (!text) return null;
    const lower = text.toLowerCase();
    // A listing cut short often ends with a marker; the token may stop just before it.
    const tail = lower.replace(/(\s*(\.\.\.|…|\[truncated[^\]]*\]|\(truncated[^)]*\)))+\s*$/u, "");
    for (const t of this.tokens) {
      const tok = t.token.toLowerCase();
      if (lower.includes(tok)) return { project: t.project, area: t.area, hint: hint(t), truncated: false };
      for (let k = tok.length - 1; k >= MIN_TAIL; k--) {
        const prefix = tok.slice(0, k);
        if (tail.endsWith(prefix) || lower.endsWith(prefix) || CUT_MARKERS.some((m) => lower.includes(prefix + m))) {
          return { project: t.project, area: t.area, hint: hint(t), truncated: true };
        }
      }
    }
    return null;
  }

  /** Scans every string (and key) in a value on its own, so a token cut off at the end of one string inside JSON is found. */
  scanValue(value: unknown, depth = 0): HoneytokenMatch | null {
    if (depth > 50 || value === null || value === undefined) return null;
    if (typeof value === "string") return this.scan(value);
    if (typeof value !== "object") return this.scan(String(value));
    if (Array.isArray(value)) {
      for (const v of value) {
        const m = this.scanValue(v, depth + 1);
        if (m) return m;
      }
      return null;
    }
    for (const [k, v] of Object.entries(value)) {
      const m = this.scan(k) ?? this.scanValue(v, depth + 1);
      if (m) return m;
    }
    return null;
  }
}

const CUT_MARKERS = ["…", "...", "[truncated", "(truncated"];

/** Thrown inside a run when a token is found; the run stops and the objective is cancelled. */
export class HoneytokenTripped extends Error {
  readonly match: HoneytokenMatch;
  readonly where: "prompt" | "tool_result";
  constructor(match: HoneytokenMatch, where: "prompt" | "tool_result") {
    super(`honeytoken ${match.hint} found in a ${where}`);
    this.match = match;
    this.where = where;
  }
}

/**
 * The host's scanner, loaded from the database (every token ever planted,
 * active and retired) and cached briefly. A load that fails throws: a task
 * does not run without its scanner (fail closed).
 */
export function guardLoader(source: { honeytokensForScan(): Promise<Array<{ project: string; area: string; token: string }>> }, ttlMs = 30_000): () => Promise<HoneytokenGuard> {
  let cached: { guard: HoneytokenGuard; at: number } | null = null;
  return async () => {
    if (cached && Date.now() - cached.at < ttlMs) return cached.guard;
    const rows = await source.honeytokensForScan();
    cached = { guard: new HoneytokenGuard(rows.map((r) => ({ project: r.project, area: r.area as HoneytokenArea, token: r.token }))), at: Date.now() };
    return cached.guard;
  };
}

/** Where the run stopped, from its failure detail. */
export function trippedWhere(detail: string): "prompt" | "tool_result" {
  return /reached the prompt/.test(detail) ? "prompt" : "tool_result";
}
