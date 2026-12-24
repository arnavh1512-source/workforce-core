import { describe, expect, it } from "vitest";
import { auditSite, CHECK_LABEL, type SiteAudit } from "../../src/audit.ts";
import { fakeWeb } from "../../src/fakes.ts";
import { DEFAULT_SCORE_CONFIG, scoreLead } from "../../src/score.ts";
import { fetchLeadSite } from "../../src/tools.ts";
import { FixtureWeb, PoliteFetcher, type FetchedPage } from "../../src/web.ts";
import { salesAllocator } from "../../src/fakes.ts";

/** Sales batch 3: deterministic audit and score, with evidence. Fixed clock. */
const NOW = new Date("2026-12-10T10:00:00Z");
const auditOf = async (domain: string) => {
  const { fetcher } = fakeWeb(() => NOW);
  return auditSite(await fetchLeadSite(fetcher, domain, "auditor"), NOW);
};
const result = (a: SiteAudit) => Object.fromEntries(a.checks.map((c) => [c.id, c.result]));

describe("site audit", () => {
  it("the dental clinic: each check passed, failed or unknown, with the page and a masked quote", async () => {
    const a = await auditOf("smiledental-ahd.in");
    expect(a.pages.map((p) => p.url)).toEqual(["https://smiledental-ahd.in/"]);
    expect(result(a)).toEqual({
      https: "pass", mobile_viewport: "pass", page_title: "pass", meta_description: "fail", online_booking: "fail", whatsapp_link: "fail",
      hours_listed: "pass", prices_listed: "fail", contact_visible: "pass", copyright_current: "fail", structured_data: "fail", own_ordering: "unknown",
    });
    const c = (id: string) => a.checks.find((x) => x.id === id)!;
    expect(c("online_booking")).toMatchObject({ note: "bookings by phone only", evidence: [{ url: "https://smiledental-ahd.in/", fetchedAt: NOW.toISOString(), quote: expect.stringContaining("No online booking") }] });
    expect(c("hours_listed").evidence[0]!.quote).toContain("10:00-19:00");
    expect(c("copyright_current").note).toBe("latest year shown is 2019");
    expect(c("copyright_current").evidence[0]!.quote).toContain("© 2019");
    expect(JSON.stringify(a)).not.toMatch(/90000 10001|9000010001/);
    expect(c("contact_visible").evidence[0]!.quote).toContain("…0001");
    for (const x of a.checks) if (x.result !== "unknown") expect(x.evidence.length).toBeGreaterThan(0);
  });

  it("the cafe: a sub-page is read for prices; marketplace-only ordering is a finding; robots-disallowed pages are skipped", async () => {
    const a = await auditOf("chaitime-cafe.in");
    expect(a.pages.map((p) => p.url)).toEqual(["https://chaitime-cafe.in/", "https://chaitime-cafe.in/menu"]);
    expect(result(a)).toMatchObject({ prices_listed: "pass", own_ordering: "fail", mobile_viewport: "fail", hours_listed: "pass", copyright_current: "unknown" });
    expect(a.checks.find((x) => x.id === "prices_listed")!.evidence[0]).toMatchObject({ url: "https://chaitime-cafe.in/menu", quote: expect.stringContaining("₹40") });
  });

  it("http only site; no site at all; same input, same audit", async () => {
    const [h, none, first, second] = await Promise.all([
      auditOf("plainhttp-hotel.in"), auditOf("loginonly.in"), auditOf("smiledental-ahd.in"), auditOf("smiledental-ahd.in"),
    ]);
    expect(h.pages[0]!.url).toBe("http://plainhttp-hotel.in/");
    expect(result(h)).toMatchObject({ https: "fail", own_ordering: "fail" });
    expect(none.noSite).toBe(true);
    expect(none.checks.every((c) => c.result === "unknown")).toBe(true);
    expect(none.checks).toHaveLength(Object.keys(CHECK_LABEL).length);
    expect(first).toEqual(second);
  });
});

describe("audit edges", () => {
  it("a contact in the title is masked in the evidence", () => {
    const page: FetchedPage = { url: "https://x.in/", fetchedAt: NOW.toISOString(), title: "Dr Shah Clinic 98765 43210", text: "Welcome", truncated: false, links: [], meta: { viewport: true, description: "Call 98765 43210", structuredData: [] } };
    expect(JSON.stringify(auditSite([page], NOW))).not.toMatch(/98765 ?43210/);
  });

  it("only the business's own pages are read, never links to other sites", async () => {
    const web = new FixtureWeb({ note: "t", pages: {
      "https://own.in/robots.txt": { body: "", contentType: "text/plain" },
      "https://own.in/": { body: `<a href="https://other.in/menu">menu elsewhere</a><a href="/contact">Contact</a><a href="/blog/post">Blog</a>` },
      "https://own.in/contact": { body: "<p>Open 9am to 6pm</p>" },
      "https://other.in/robots.txt": { body: "", contentType: "text/plain" },
      "https://other.in/menu": { body: "<p>₹999</p>" },
    } });
    const pages = await fetchLeadSite(new PoliteFetcher(web, salesAllocator(), () => NOW), "own.in", "a");
    expect(pages.map((p) => p.url)).toEqual(["https://own.in/", "https://own.in/contact"]);
    expect(web.requests.some((u) => u.includes("other.in"))).toBe(false);
  });
});

describe("lead score", () => {
  it("fit plus need, every point with its reason and basis; unknown adds nothing", async () => {
    const a = await auditOf("smiledental-ahd.in");
    const s = scoreLead({ category: "dental_clinic", city: "Ahmedabad" }, a);
    const n = DEFAULT_SCORE_CONFIG.needPoints;
    expect(s.fit).toBe(25 + 10);
    expect(s.need).toBe(n.meta_description! + n.online_booking! + n.whatsapp_link! + n.prices_listed! + n.copyright_current! + n.structured_data!);
    expect(s.score).toBe(Math.min(100, s.fit + s.need));
    expect(s.unknown).toEqual(["own_ordering"]);
    for (const i of s.items) {
      if ("check" in i.basis) expect(a.checks.find((c) => c.id === (i.basis as { check: string }).check)!.result).toBe("fail");
    }
    expect(s.thin).toBe(false);
  });

  it("no site; no audit (thin); out-of-area and other categories; weights are config", async () => {
    const none = await auditOf("loginonly.in");
    expect(scoreLead({ category: "cafe", city: "Ahmedabad" }, none)).toMatchObject({ score: 15 + 10 + 30, need: 30 });
    expect(scoreLead({ category: "cafe", city: "Ahmedabad" }, null)).toMatchObject({ score: 25, need: 0, thin: true, auditedAt: null });
    expect(scoreLead({ category: "other", city: "Surat" }, null)).toMatchObject({ score: 0, items: [] });
    const a = await auditOf("smiledental-ahd.in");
    expect(scoreLead({ category: "dental_clinic", city: "Ahmedabad" }, a, { ...DEFAULT_SCORE_CONFIG, needPoints: {} }).need).toBe(0);
    const big = scoreLead({ category: "dental_clinic", city: "Ahmedabad" }, a, { ...DEFAULT_SCORE_CONFIG, cityPoints: 90 });
    expect(big.score).toBe(100);
  });
});
