import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

/**
 * Whose address a request is from, for the sign-in limits and the log. Behind a proxy on this computer every
 * socket is the proxy's, so one visitor's wrong tries would lock everyone out. The header it adds counts only
 * when the owner says a proxy is there AND the peer is this computer: anyone else can type that header.
 */
export function clientAddress(req: IncomingMessage, trustProxy: boolean): string {
  const peer = plain(req.socket.remoteAddress ?? "") ?? "unknown";
  if (!trustProxy || !(peer === "::1" || peer.startsWith("127."))) return peer;
  // Only the last entry is the proxy's; what stands before it came from the visitor. Node joins repeated headers with commas.
  const last = String(req.headers["x-forwarded-for"] ?? "").split(",").at(-1)!.trim();
  return plain(last) ?? peer;
}

/** What the limits count under. One machine usually has a whole IPv6 /64, so that is one address. */
export function limitKey(address: string): string {
  return isIP(address) === 6 ? `${groups(address).slice(0, 4).join(":")}::/64` : address;
}

/** The eight groups of an IPv6 address, in one spelling. */
function groups(v6: string): string[] {
  const [head, tail] = new URL(`http://[${v6}]`).hostname.slice(1, -1).split("::");
  const a = head ? head.split(":") : [];
  if (tail === undefined) return a;
  const b = tail ? tail.split(":") : [];
  return [...a, ...Array<string>(8 - a.length - b.length).fill("0"), ...b];
}

/** An IP address, lower case, an IPv4 one written as IPv6 given back as IPv4; null for anything else. */
function plain(text: string): string | null {
  const s = text.split("%")[0]!.toLowerCase();
  if (isIP(s) === 4) return s;
  if (isIP(s) !== 6) return null;
  const g = groups(s);
  if (g.slice(0, 5).some((x) => x !== "0") || g[5] !== "ffff") return s;
  const n = parseInt(g[6]!, 16) * 65536 + parseInt(g[7]!, 16);
  return [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join(".");
}
