import { AsyncLocalStorage } from "node:async_hooks";
import type { Server, ServerResponse } from "node:http";

/**
 * A domain page can only send HTML (ADR-0033), and the console's server is not
 * changed for one endpoint. This remembers each request's response, so a page
 * handler can answer with JSON itself. It grants nothing: the handler still
 * runs only after the console's host check and sign-in (ADR-0049).
 */
const current = new AsyncLocalStorage<ServerResponse>();

export function rememberResponses(server: Server): void {
  server.prependListener("request", (_req, res) => current.enterWith(res));
}

export function sendJson(body: unknown): void {
  const res = current.getStore();
  if (!res) throw new Error("this console was started without the JSON feed (rememberResponses)");
  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(body));
}
