import { describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { firstSegments, validatePages, type DomainPages } from "../../src/console/pages.ts";

/** ADR-0033: domain pages are data, checked before the console starts. */
const core = [/^\/$/, /^\/approvals\/([0-9a-f-]{36})$/, /^\/login$/, /^\/clients$/];
const taken = (p: string) => core.some((r) => r.test(p));
const ok: DomainPages = {
  domain: "sales",
  nav: [["/sales", "Sales"], ["/sales/digest", "Digest"]],
  routes: [
    { method: "GET", path: /^\/sales$/, handler: async (c) => c.page("Sales", html`<p>hi</p>`) },
    { method: "GET", path: /^\/sales\/leads\/([0-9a-f-]{36})$/, handler: async () => {} },
    { method: "POST", path: /^\/sales(?:\/x)?$/, handler: async () => {} },
  ],
};
const reserved = firstSegments(core);
const bad = (p: Partial<DomainPages>) => () => validatePages([{ ...ok, ...p }], taken, reserved);

describe("console page registration", () => {
  it("accepts pages under /<domain>/", () => {
    expect(() => validatePages([ok, { ...ok, domain: "diagnosis", nav: [["/diagnosis", "Diagnosis"]], routes: [{ method: "GET", path: /^\/diagnosis\/reports$/, handler: async () => {} }] }], taken)).not.toThrow();
  });
  it("refuses a bad or taken name, or the same domain twice", () => {
    expect(bad({ domain: "Sales!" })).toThrow(/bad domain name/);
    expect(bad({ domain: "approvals", nav: [], routes: [] })).toThrow(/already a console path/);
    expect(bad({ domain: "clients", nav: [], routes: [] })).toThrow(/already a console path/);
    expect(() => validatePages([ok, ok], taken)).toThrow(/twice/);
    expect([...reserved].sort()).toEqual(["approvals", "clients", "login"]);
  });
  it("refuses routes or links outside the domain's prefix, unanchored routes and loose flags", () => {
    expect(bad({ nav: [["/approvals", "x"]] })).toThrow(/outside/);
    expect(bad({ nav: [["/salesforce", "x"]] })).toThrow(/outside/);
    expect(bad({ routes: [{ method: "GET", path: /^\/login$/, handler: async () => {} }] })).toThrow(/not anchored/);
    expect(bad({ routes: [{ method: "GET", path: /\/sales\/x/, handler: async () => {} }] })).toThrow(/not anchored/);
    expect(bad({ routes: [{ method: "GET", path: /^\/salesforce$/, handler: async () => {} }] })).toThrow(/not anchored/);
    expect(bad({ routes: [{ method: "GET", path: /^\/sales$/i, handler: async () => {} }] })).toThrow(/flags/);
    expect(bad({ routes: [{ method: "DELETE" as "GET", path: /^\/sales$/, handler: async () => {} }] })).toThrow(/method/);
  });
});
