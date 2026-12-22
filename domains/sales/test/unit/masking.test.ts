import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../../src/tools/types.ts";
import { auditSite } from "../../src/audit.ts";
import { maskContacts, maskLink } from "../../src/contact.ts";
import { fakeWeb, salesAllocator } from "../../src/fakes.ts";
import { fetchLeadSite, salesLeadTools, salesReadTools } from "../../src/tools.ts";
import { FixtureWeb, PoliteFetcher } from "../../src/web.ts";

/** Security review M4: no full phone number or email leaves the Sales tools, in any field. */
const NOW = new Date("2026-12-10T10:00:00Z");
const RAW = /98765[^…]{0,3}43210|owner(@|%40)|3210\d/;

describe("masking text", () => {
  it("every way a page writes a number or an email", () => {
    for (const t of [
      "Call +91 98765 43210", "wa.me/919876543210", "https://wa.me/919876543210?text=book", "x.in/call/9876543210", "https://x.in/c/14155550100", "tel:+919876543210", "98765.43210", "98765-43210", "98765–43210", "98765\u00a043210", "98765\u200b43210",
      "(98765) 43210", "+91 (98765) 43210", "Ph9876543210", "9876543210call", "mob_9876543210", "9 8 7 6 5 4 3 2 1 0", "+91.98765.43210", "Mail owner@clinic.in", "owner@clinic.co.in",
    ]) {
      const m = maskContacts(t);
      expect([t, /\d[^…]{0,2}\d{4,}|98765|owner@/.test(m)]).toEqual([t, false]);
    }
    expect(maskContacts("ફોન ૯૮૭૬૫ ૪૩૨૧૦, फोन ९८७६५४३२१०")).not.toMatch(/૯૮૭૬૫|९८७६५/);
  });
  it("prices, hours, years and dates stay", () => {
    for (const t of ["₹1,20,000 to ₹2,50,000", "Open 10:00-19:00", "10.30-19.00", "since 2015", "on 2026-11-16", "https://x.in/blog/2026-11-16/new", "Ahmedabad 380015", "₹500 for 20 minutes"]) expect(maskContacts(t)).toBe(t);
  });
  it("links: the number or address goes, an ordinary link stays as it was", () => {
    for (const l of ["tel:+919876543210", "tel:%2B919876543210", "tel:%2B91%2098765%2043210", "sms:9876543210", "mailto:owner@x.com", "mailto:owner%40x.com?subject=hi", "https://wa.me/919876543210?text=book", "https://api.whatsapp.com/send?phone=919876543210", "https://wa.me/%39876543210", "whatsapp://send?phone=+919876543210", "tel:0792656123", "https://x.in/?m=owner%2540x.com"]) {
      expect([l, RAW.test(maskLink(l)) || /2656123|owner/.test(maskLink(l)) || /\d{5}/.test(maskLink(l))]).toEqual([l, false]);
    }
    for (const l of ["/menu", "https://x.in/a%20b?x=1&y=2", "https://x.in/blog/2026-11-16/new", "https://x.in/%E0%A4", "#top"]) expect(maskLink(l)).toBe(l);
  });
  it("a long hostile text is masked in linear time", () => {
    const time = (n: number) => { const s = ["a", "a.", "1 ", "+(", "9-", "98765 "].map((x) => x.repeat(n)); const t = performance.now(); for (const x of s) maskContacts(x); return performance.now() - t; };
    time(1000);
    expect(time(100_000)).toBeLessThan(3000); // quadratic: minutes
  });
});

const page = `<title>Clinic 98765 43210</title><meta name="description" content="Call 9876543210 or owner@x.com"><a href="tel:+919876543210">x</a><a href="mailto:owner@x.com">m</a><a href="https://wa.me/919876543210?text=book">b</a><a href="/book?c=owner%40x.com">b</a><p>hello 9876543210</p><script type="application/ld+json">{"@type":"Dentist"}</script>`;
const site = () => new PoliteFetcher(new FixtureWeb({ note: "t", pages: { "https://x.in/robots.txt": { body: "", contentType: "text/plain" }, "https://x.in/": { body: page } } }), salesAllocator(), () => NOW);
const LEAD = "00000000-0000-4000-8000-000000000001";
const lead = { id: LEAD, business_name: "Dr Shah 98765 43210", category: "clinic", city: "Ahmedabad 9876543210", domain: "x.in", status: "new", phone_last4: "3210", email_domain: "x.in" };
const evidence = { url: "https://x.in/", fetchedAt: NOW.toISOString(), quote: "link: https://wa.me/919876543210" };
const view = {
  lead, blocked: false, facts: [{ id: 1, kind: "note", value: "mail owner@x.com", sourceUrl: "https://x.in/", fetchedAt: "", trust: "untrusted" }],
  events: [{ kind: "audited", at: NOW.toISOString(), detail: { audit: { pages: [], auditedAt: "", noSite: false, checks: [{ id: "online_booking", result: "fail", evidence: [evidence], note: "call 9876543210" }] } } }],
};
const ctx = (calls: unknown[] = []) => ({ identity: { agentId: "a", projectId: "p", objectiveId: "o", taskId: `sales:researcher:${LEAD}`, grantedPermissions: new Set<string>(), quarantined: false }, signal: new AbortController().signal, services: { domain: { call: async (fn: string, args: readonly unknown[]) => { calls.push([fn, args]); return fn === "d_sales_lead_get" ? structuredClone(view) : "lead-1"; } } } }) as unknown as ToolContext;

describe("what the tools return and store", () => {
  it("fetch_public_page masks every field it returns", async () => {
    const tool = salesReadTools({ ...fakeWeb(), fetcher: site() }).find((t) => t.name === "fetch_public_page")!;
    const r = (await tool.execute({ url: "https://x.in/" }, ctx())) as { links: string[]; meta: { structuredData: string[] } };
    expect(r.links).toHaveLength(4);
    expect(r.meta.structuredData).toEqual(["Dentist"]);
    expect(JSON.stringify(r)).not.toMatch(RAW);
    expect(JSON.stringify(r)).not.toMatch(/9876543210|98765 43210/);
  });
  it("the audit's evidence, which is stored, holds none, wherever the link or text was cut", async () => {
    const a = auditSite(await fetchLeadSite(site(), "x.in", "auditor"), NOW);
    expect(a.checks.find((c) => c.id === "online_booking")!.evidence[0]!.quote).toContain("wa.me/");
    expect(JSON.stringify(a)).not.toMatch(/9876543210|98765 43210|owner/);
    const links = ["https://x.in/book?c=owner%40x.com", "https://wa.me/%2B919876543210"];
    const b = auditSite([{ url: "https://x.in/", fetchedAt: "", title: "", text: "", truncated: false, links, meta: { viewport: true, description: null, structuredData: [] } }], NOW);
    expect(b.checks.filter((c) => ["online_booking", "whatsapp_link"].includes(c.id)).map((c) => c.result)).toEqual(["pass", "pass"]);
    expect(JSON.stringify(b)).not.toMatch(/9876543210|owner/);
    // A percent-encoded digit hides the number from the text mask: only the link mask sees it.
    const coded = auditSite([{ url: "https://x.in/", fetchedAt: "", title: "", text: "", truncated: false, links: ["https://wa.me/%39%3876543210"], meta: { viewport: true, description: null, structuredData: [] } }], NOW);
    expect(coded.checks.find((c) => c.id === "whatsapp_link")!.result).toBe("pass");
    expect(JSON.stringify(coded)).not.toMatch(/76543210/);
    for (let pad = 0; pad < 80; pad++) {
      const text = `${"a ".repeat(30)}98765 43210${" b".repeat(pad % 40)}${pad % 2 ? "" : " "}Open 9am to 6pm${"c".repeat(pad)} 98765 43210 owner@x.com`;
      const cut = auditSite([{ url: "https://x.in/", fetchedAt: "", title: "", text, truncated: false, links: [], meta: { viewport: true, description: null, structuredData: [] } }], NOW);
      const q = cut.checks.find((c) => c.id === "hours_listed")!.evidence[0]!.quote;
      expect([pad, /(?<!…)\b\d{3,}\b|own/.test(q), q]).toEqual([pad, false, q]);
    }
  });
  it("read_lead masks what is stored, old rows included", async () => {
    const r = JSON.stringify(await salesLeadTools()[0]!.execute({ leadId: LEAD }, ctx()));
    expect(r).not.toMatch(/9876543210|98765 43210|owner@/);
    expect(r).toContain(LEAD);
  });
  it("a number written into a business name or city is not stored", async () => {
    const calls: unknown[] = [];
    const directory = { search: async () => [{ name: "Dr Shah 98765 43210", category: "clinic", city: "Ahmedabad 9876543210", phone: "9876543210", sourceUrl: "https://d.example.in/call/9876543210" }] };
    const tool = salesReadTools({ ...fakeWeb(), directory }).find((t) => t.name === "search_businesses")!;
    const r = await tool.execute({ category: "clinic", city: "Ahmedabad", limit: 5 }, ctx(calls));
    expect(JSON.stringify([r, calls])).not.toMatch(/9876543210|98765 43210/);
  });
});
