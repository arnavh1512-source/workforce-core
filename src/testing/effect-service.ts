/**
 * TEST INFRASTRUCTURE. An external HTTP service with countable side effects,
 * for crash tests: the effects live outside the worker process, so a killed
 * worker cannot hide or undo them.
 *
 * POST /effect  {note, key?, ref?}  apply one effect. With `key`, a repeat returns the first
 *                               result (native idempotency). With `ref`, the effect is recorded
 *                               under that reference but NOT deduplicated (a reconcilable system).
 * GET  /lookup?ref=...          reconciliation: did the effect with this reference happen?
 * Behaviour switches: stallBeforeReply (apply, then hold the response), stallBeforeApply.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export class EffectService {
  effects = 0;
  readonly byKey = new Map<string, { n: number }>();
  readonly byRef = new Map<string, { n: number }>();
  /** Apply the effect, then hold the response for this long (an effect the caller cannot see). */
  stallBeforeReplyMs = 0;
  /** Hold the request this long before applying (killing the caller now means no effect). */
  stallBeforeApplyMs = 0;
  requests = 0;
  private server: Server | null = null;
  url = "";

  async start(): Promise<string> {
    this.server = createServer(async (req, res) => {
      this.requests++;
      const url = new URL(req.url ?? "/", "http://x");
      if (req.method === "GET" && url.pathname === "/lookup") {
        const r = this.byRef.get(url.searchParams.get("ref") ?? "");
        res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(r ? { found: true, result: r } : { found: false }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/effect") {
        const body = JSON.parse((await readBody(req)) || "{}") as { key?: string; ref?: string };
        if (this.stallBeforeApplyMs) await sleep(this.stallBeforeApplyMs);
        let result: { n: number };
        if (body.key && this.byKey.has(body.key)) result = this.byKey.get(body.key)!;
        else {
          result = { n: ++this.effects };
          if (body.key) this.byKey.set(body.key, result);
          if (body.ref) this.byRef.set(body.ref, result);
        }
        if (this.stallBeforeReplyMs) await sleep(this.stallBeforeReplyMs);
        if (!res.destroyed) res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(result));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}

const readBody = (req: IncomingMessage) =>
  new Promise<string>((resolve) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => resolve(s));
  });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
