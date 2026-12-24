import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import { clientAddress, limitKey } from "../../src/console/client-address.ts";

/** Whose address counts for the sign-in limits, with and without a proxy in front. */
const req = (peer: string | undefined, forwarded?: string) =>
  ({ socket: { remoteAddress: peer }, headers: forwarded === undefined ? {} : { "x-forwarded-for": forwarded } }) as unknown as IncomingMessage;

describe("the client's address", () => {
  it("is the socket's, whatever the header says, unless a proxy is set", () => {
    expect(clientAddress(req("127.0.0.1", "203.0.113.9"), false)).toBe("127.0.0.1");
    expect(clientAddress(req(undefined), false)).toBe("unknown");
  });
  it("behind a proxy on this computer is the last forwarded one", () => {
    for (const peer of ["127.0.0.1", "127.78.0.1", "::1", "::ffff:127.0.0.1"]) expect(clientAddress(req(peer, "203.0.113.9"), true)).toBe("203.0.113.9");
    // What the visitor typed stands first; what the proxy added stands last. Node joins repeated headers with commas.
    expect(clientAddress(req("127.0.0.1", "6.6.6.6, 203.0.113.9"), true)).toBe("203.0.113.9");
    expect(clientAddress(req("127.0.0.1", "::ffff:203.0.113.9"), true)).toBe("203.0.113.9");
    expect(clientAddress(req("127.0.0.1", "2001:DB8::1"), true)).toBe("2001:db8::1");
  });
  it("is never taken from a peer that is not this computer", () => {
    for (const peer of ["10.0.0.5", "203.0.113.1", "2001:db8::5", "::ffff:10.0.0.5"]) expect(clientAddress(req(peer, "1.2.3.4"), true)).not.toBe("1.2.3.4");
  });
  it("falls back to the socket's when the header is no address", () => {
    for (const bad of ["", "unknown", "1.2.3.4:80", "[2001:db8::1]", "1.2.3.4, x", "999.1.1.1"]) expect([bad, clientAddress(req("127.0.0.1", bad), true)]).toEqual([bad, "127.0.0.1"]);
    expect(clientAddress(req("127.0.0.1"), true)).toBe("127.0.0.1");
  });
  it("counts an IPv6 network of /64 as one, since one machine has that many addresses", () => {
    expect(limitKey("2001:db8:1:2::1")).toBe(limitKey("2001:db8:1:2:ffff:ffff:ffff:ffff"));
    expect(limitKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(limitKey("2001:db8:1:3::1")).not.toBe(limitKey("2001:db8:1:2::1"));
    expect(limitKey("203.0.113.9")).toBe("203.0.113.9");
    expect(limitKey("unknown")).toBe("unknown");
  });
});
