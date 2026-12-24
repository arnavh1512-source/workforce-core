import type { IncomingMessage } from "node:http";

/**
 * With secure cookies the names start with __Host-: a browser then takes one only over HTTPS, for this exact
 * host and Path=/, so a neighbouring subdomain or a plain-HTTP page cannot plant it. Only those are read.
 */
export const cookieName = (name: string, secure: boolean): string => (secure ? `__Host-${name}` : name);

/** The cookies of a request, by the names used in the code. */
export function readCookies(req: IncomingMessage, secure: boolean): Map<string, string> {
  const out = new Map<string, string>();
  for (const part of String(req.headers.cookie ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i <= 0) continue;
    let name = part.slice(0, i).trim();
    if (secure) {
      if (!name.startsWith("__Host-")) continue;
      name = name.slice("__Host-".length);
    }
    out.set(name, part.slice(i + 1).trim());
  }
  return out;
}

/** Sent only with secure cookies: a year, not preloaded (that would be hard to take back). */
export const HSTS = "max-age=31536000";
