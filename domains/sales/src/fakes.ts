import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Allocator } from "../../../src/core/allocator.ts";
import { contactSecret } from "./contact.ts";
import { FixtureDirectory, FixtureWeb, PoliteFetcher, type DirectoryFixture, type WebFixture } from "./web.ts";

/** The recorded fixtures and the fakes built on them (Sales batch 2). */
export const FIXTURES = join(import.meta.dirname, "../fixtures/synthesized");
const load = <T>(f: string): T => JSON.parse(readFileSync(join(FIXTURES, f), "utf8")) as T;
export const fixtureWeb = () => new FixtureWeb(load<WebFixture>("web.json"));
export const fixtureDirectory = () => new FixtureDirectory(load<DirectoryFixture>("directory.json"));
export const ownerLeadsCsv = () => readFileSync(join(FIXTURES, "leads-owner.csv"), "utf8");

/** For tests and fakes only: anyone can read it here, so it protects nothing. */
export const FAKE_CONTACT_SECRET = contactSecret(createHash("sha256").update("fake contact secret, tests only").digest("hex"));

/** Polite defaults: all fetches share one budget; each host gets one page at a time, two a second at most. */
export function salesAllocator(perHost = { capacity: 1, refillPerSec: 2 }): Allocator {
  return new Allocator({ page_fetch: { capacity: 10, refillPerSec: 5, urgentReserve: 2 } }, { "fetch:": { ...perHost, urgentReserve: 0 } });
}

export function fakeWeb(now?: () => Date) {
  const web = fixtureWeb();
  const allocator = salesAllocator();
  return { web, allocator, fetcher: new PoliteFetcher(web, allocator, now), directory: fixtureDirectory(), contacts: FAKE_CONTACT_SECRET };
}
