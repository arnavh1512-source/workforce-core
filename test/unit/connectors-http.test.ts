import { describe, expect, it } from "vitest";
import { csv, day, fromSmallest } from "../../src/connectors/csv.ts";
import { toolHttp } from "../../src/connectors/http.ts";
import { ToolError } from "../../src/connectors/types.ts";

const KEY = "made-up-key-123";
const reason = (p: Promise<unknown>) => p.then(() => "ok", (e) => (e instanceof ToolError ? e.reason : `other: ${e}`));
const http = (answers: Array<Response | Error>, o = {}) => {
  const asked: Array<{ url: string; init: RequestInit }> = [], waits: number[] = [];
  const go = (async (url: URL, init: RequestInit) => {
    asked.push({ url: String(url), init });
    const a = answers[Math.min(asked.length, answers.length) - 1]!;
    if (a instanceof Error) throw a;
    return a.clone();
  }) as unknown as typeof fetch;
  return { get: toolHttp({ hosts: ["api.test"], fetch: go, wait: async (ms) => void waits.push(ms), ...o }), asked, waits };
};

describe("the way out for tools", () => {
  it("goes only to the tool's own hosts, over https, and follows no redirect", async () => {
    const h = http([new Response("{}")]);
    for (const url of ["https://evil.test/", "http://api.test/", "https://api.test:8443/", "https://api.test@evil.test/", "https://u:p@api.test/", "https://api.test.evil.test/", "https://169.254.169.254/", "nonsense"]) {
      expect(await reason(h.get(url)), url).toBe("settings");
    }
    expect(h.asked).toEqual([]);
    const moved = http([new Response(null, { status: 302, headers: { location: "https://evil.test/" } })]);
    expect(await reason(moved.get("https://api.test/"))).toBe("changed");
    expect(moved.asked).toHaveLength(1);
    expect(moved.asked[0]!.init.redirect).toBe("manual");
  });

  it("waits and tries again when the other side is busy or silent, and then gives up", async () => {
    const h = http([new Response("", { status: 429, headers: { "retry-after": "2" } }), new Error("gone"), new Response('{"a":1}')]);
    expect((await h.get("https://api.test/x", { query: { q: "a b&c" } })).json()).toEqual({ a: 1 });
    expect(h.asked[0]!.url).toBe("https://api.test/x?q=a+b%26c");
    expect(h.waits).toEqual([2000, 1000]);
    expect(await reason(http([new Response("", { status: 503 })]).get("https://api.test/"))).toBe("unreachable");
  });

  it("says why, and never what was sent or received", async () => {
    for (const [status, why] of [[401, "refused"], [403, "no_access"], [404, "not_found"], [400, "changed"]] as const) {
      const p = http([new Response(`your key ${KEY} is wrong`, { status })]).get("https://api.test/", { headers: { authorization: KEY } });
      expect(await reason(p)).toBe(why);
      expect(await p.catch((e: Error) => `${e.message} ${e.stack}`)).not.toContain(KEY);
    }
    expect((await http([new Response("why", { status: 400 })]).get("https://api.test/", { see: [400] })).bytes.toString()).toBe("why");
    expect(() => new ToolError("changed")).not.toThrow();
  });

  it("takes no more than the limit, and refuses what is no JSON", async () => {
    expect(await reason(http([new Response("x".repeat(100))], { maxBytes: 50 }).get("https://api.test/"))).toBe("too_big");
    const a = await http([new Response("<html>")]).get("https://api.test/");
    expect(() => a.json()).toThrow(ToolError);
  });
});

describe("tables", () => {
  it("quotes what needs it and runs nothing in a spreadsheet", () => {
    expect(csv(["A", "B"], [['say "hi", all', -5], ["=HYPERLINK(1)", "-12.50"], ["+91 x", null], ["-cmd", Number.NaN]]).toString()).toBe('A,B\n"say ""hi"", all",-5\n\'=HYPERLINK(1),-12.50\n\'+91 x,\n\'-cmd,\n');
  });
  it("gives exact money and the day in India", () => {
    expect([fromSmallest(12345, "INR"), fromSmallest(5, "INR"), fromSmallest(-5, "INR"), fromSmallest(500, "JPY"), fromSmallest(1234, "KWD"), fromSmallest(100, "??")]).toEqual(["123.45", "0.05", "-0.05", "500", "1.234", "1.00"]);
    expect([day("2026-12-24T19:00:00Z"), day(null), day("no date")]).toEqual(["2026-12-25", "", ""]);
  });
});
