import { ToolError, type Http } from "./types.ts";

export type Fetch = typeof fetch;
export type HttpOptions = { hosts: readonly string[]; fetch?: Fetch; timeoutMs?: number; maxBytes?: number; /** Over all answers of one reading. */ maxTotalBytes?: number; tries?: number; wait?: (ms: number) => Promise<void>; signal?: AbortSignal };

/**
 * The only way out for a tool: https, the tool's own hosts, no redirects, a time limit, a size
 * limit, and errors that say a reason and never what was sent or received.
 */
export function toolHttp(o: HttpOptions): Http {
  const go = o.fetch ?? fetch, max = o.maxBytes ?? 25 * 1024 * 1024;
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  // A server that was taken over could answer for ever in pieces that each fit.
  let left = o.maxTotalBytes ?? 200 * 1024 * 1024;
  return async (address, r = {}) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      throw new ToolError("settings");
    }
    if (url.protocol !== "https:" || url.port || url.username || url.password || !o.hosts.includes(url.hostname)) throw new ToolError("settings");
    for (const [k, v] of Object.entries(r.query ?? {})) url.searchParams.set(k, v);
    for (let n = 1; ; n++) {
      let answer: Response | null = null, bytes: Buffer | null = null;
      try {
        const limit = AbortSignal.timeout(o.timeoutMs ?? 30_000);
        answer = await go(url, { method: r.method ?? "GET", headers: r.headers ?? {}, ...(r.body === undefined ? {} : { body: r.body }), redirect: "manual", signal: o.signal ? AbortSignal.any([o.signal, limit]) : limit });
        bytes = await take(answer, Math.min(max, left), (n) => (left -= n));
      } catch (err) {
        if (err instanceof ToolError) throw err;
        answer = null;
      }
      const status = answer?.status ?? 0;
      if (answer && bytes && (status >= 200 && status < 300 || r.see?.includes(status))) {
        const body = bytes;
        return { status, headers: answer.headers, bytes: body, json: () => parse(body) };
      }
      const busy = !answer || status === 429 || status >= 500;
      if (busy && n < (o.tries ?? 4) && !o.signal?.aborted) {
        const asked = Number(answer?.headers.get("retry-after"));
        await wait(Number.isFinite(asked) && asked > 0 ? Math.min(asked, 30) * 1000 : 500 * 2 ** (n - 1));
        continue;
      }
      throw new ToolError(busy ? "unreachable" : status === 401 ? "refused" : status === 403 ? "no_access" : status === 404 ? "not_found" : "changed");
    }
  };
}

function parse(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new ToolError("changed");
  }
}

async function take(answer: Response, max: number, count: (n: number) => void): Promise<Buffer> {
  const reader = answer.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return count(size), Buffer.concat(parts);
    size += value.length;
    if (size > max) {
      count(size);
      // Not waited for: the other side could keep us here.
      void reader.cancel().catch(() => {});
      throw new ToolError("too_big");
    }
    parts.push(value);
  }
}
