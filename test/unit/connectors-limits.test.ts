import { describe, expect, it } from "vitest";
import { toolHttp } from "../../src/connectors/http.ts";
import { kekaTool } from "../../src/connectors/keka.ts";
import { metaAds } from "../../src/connectors/meta-ads.ts";
import type { Http } from "../../src/connectors/types.ts";

/** A tool's server that was taken over must not be able to fill our memory. */
describe("a limit per reading", () => {
  const answering = (size: number) => (async () => new Response(new Uint8Array(size))) as never;
  it("all answers of one reading count together", async () => {
    const http = toolHttp({ hosts: ["a.test"], fetch: answering(400), maxTotalBytes: 1000 });
    await http("https://a.test/1");
    await http("https://a.test/2");
    await expect(http("https://a.test/3")).rejects.toMatchObject({ reason: "too_big" });
  });
  it("is 200 MB unless said", async () => {
    const http = toolHttp({ hosts: ["a.test"], fetch: answering(20 * 1024 * 1024) });
    for (let i = 0; i < 10; i++) await http("https://a.test/x");
    await expect(http("https://a.test/x")).rejects.toMatchObject({ reason: "too_big" });
  });
});

const json = (value: unknown) => ({ status: 200, headers: new Headers(), bytes: Buffer.alloc(0), json: () => value });
const rows = (csv: Buffer) => csv.toString().trim().split("\n").length - 1;

describe("rows kept per list", () => {
  it("Keka stops at what its pages could hold, and says some are missing", async () => {
    const http: Http = async (url) => (url.includes("connect/token") ? json({ access_token: "t" }) : json({ succeeded: true, data: url.includes("employees") ? Array.from({ length: 100_050 }, () => ({})) : [], totalPages: 1 }));
    const got = await kekaTool().read({ settings: { company: "acme", client_id: "client-id-1" }, secret: { client_secret: "s", api_key: "k" }, http, now: new Date("2026-12-24T00:00:00Z") });
    expect(rows(got.files[0]!.data)).toBe(100_000);
    expect(got.complete).toBe(false);
  });
  it("Meta stops at what its pages could hold", async () => {
    const http: Http = async (url) => json({ data: url.endsWith("/campaigns") ? Array.from({ length: 8_050 }, (_, i) => ({ id: String(i) })) : [] });
    const got = await metaAds.read({ settings: { account: "123456" }, secret: { token: "t" }, http, now: new Date("2026-12-24T00:00:00Z") });
    expect(rows(got.files[1]!.data)).toBe(8_000);
    expect(got.complete).toBe(false);
  });
});
