import { describe, expect, it } from "vitest";
import { hashPassword, LoginLimiter, sameToken, verifyPassword } from "../../src/console/auth.ts";
import { applyReturns, checkCsvFile, combineImports, ImportError, importOrders, parseCsv, toPaise } from "../../src/console/csv-import.ts";
import { html, maskPhones, untrusted } from "../../src/console/html.ts";
import { isLoopback, runState } from "../../src/console/server.ts";
import { costSummary, formatUsd, verifierCounts } from "../../src/console/summaries.ts";

const HEAD = "Name,Created at,Financial Status,Payment Method,Subtotal,Discount Amount,Shipping,Total,Refunded Amount,Shipping Zip,Lineitem sku,Lineitem quantity,Lineitem price";

describe("CSV import", () => {
  it("parses quoted cells, doubled quotes, commas and newlines inside quotes", () => {
    expect(parseCsv('a,"b, c","say ""hi""\nthere"\r\n1,2,3\n')).toEqual([["a", "b, c", 'say "hi"\nthere'], ["1", "2", "3"]]);
    expect(() => parseCsv('a,"open')).toThrow(ImportError);
  });

  it("converts money text to integer paise exactly, and refuses anything else", () => {
    expect([toPaise("0.1"), toPaise("1500.50"), toPaise("7"), toPaise("1234567.89")]).toEqual([10, 150050, 700, 123456789]);
    for (const bad of ["1,500.00", "1e3", "12.345", "₹10", "", " ", "NaN", "0x10"]) expect([bad, toPaise(bad)]).toEqual([bad, null]);
  });

  it("never guesses: an empty required cell, a bad date or totals that do not add up are errors", () => {
    const row = "#1,2026-11-16 10:15:00 +0530,paid,UPI,100.00,0.00,0.00,100.00,0.00,110001,SKU,1,100.00";
    expect(importOrders("c", `${HEAD}\n${row}`).orders[0]).toMatchObject({ id: "ord_c-1", total: 10000, paymentMethod: "prepaid", createdAt: "2026-11-16T04:45:00.000Z" });
    const err = (text: string) => {
      try {
        importOrders("c", text);
        return [];
      } catch (e) {
        return (e as ImportError).problems;
      }
    };
    expect(err(`${HEAD}\n${row.replace(",UPI,", ",,")}`)).toEqual(['row 2: "Payment Method" is empty']);
    expect(err(`${HEAD}\n${row.replace("2026-11-16 10:15:00 +0530", "yesterday")}`)).toEqual(['row 2: "Created at" (Date) is not a date and time (yesterday)']);
    expect(err(`${HEAD}\n${row.replace(",100.00,0.00,110001", ",99.00,0.00,110001")}`).join()).toMatch(/Subtotal - Discount \+ Shipping is not Total/);
    expect(err("Name,Total\n#1,10.00")).toEqual(["missing columns: Date, Payment Method"]); // only the four required fields are required now
  });

  it("returns are not counted twice: an exported refunded amount must equal the returns for that order (review C6)", () => {
    const row = (refunded: string) => `#1,2026-11-16 10:15:00 +0530,partially_refunded,UPI,100.00,0.00,0.00,100.00,${refunded},110001,SKU,1,100.00`;
    const counted = importOrders("c", `${HEAD}\n${row("40.00")}`).orders;
    const ret = (paise: number, id = "ord_c-1") => ({ orderId: id, date: "2026-11-17", refund: paise, reason: "" });
    // Already counted in the export: the returns explain it, they are not added again.
    expect(applyReturns(counted, [ret(1500), ret(2500)])[0]).toMatchObject({ refundedAmount: 4000, financialStatus: "partially_refunded" });
    // Returns that disagree with the exported amount are an error, never a guess.
    expect(() => applyReturns(counted, [ret(1500)])).toThrow(/order 1: the orders export already shows ₹40.00 refunded, but the returns add up to ₹15.00/);
    // No refund in the export: the returns are added.
    const plain = importOrders("c", `${HEAD}\n${row("0.00").replace("partially_refunded", "paid")}`).orders;
    expect(applyReturns(plain, [ret(1500), ret(2500)])[0]).toMatchObject({ refundedAmount: 4000 });
    expect(applyReturns(plain, [ret(10000)])[0]).toMatchObject({ refundedAmount: 10000, financialStatus: "refunded" });
  });

  it("combineImports never throws: an inconsistent stored state becomes problems (review C2)", () => {
    const o = importOrders("c", `${HEAD}\n#1,2026-11-16 10:15:00 +0530,paid,UPI,100.00,0.00,0.00,100.00,0.00,110001,SKU,1,100.00`).orders;
    expect(combineImports(o, [{ orderId: "ord_c-9", date: "2026-11-17", refund: 1, reason: "" }])).toEqual({ ok: false, problems: ["return for unknown order 9"] });
    expect(combineImports(o, [])).toMatchObject({ ok: true, orders: [{ refundedAmount: 0 }] });
  });

  it("returns for unknown orders, or over the total, are refused", () => {
    const o = importOrders("c", `${HEAD}\n#1,2026-11-16 10:15:00 +0530,paid,UPI,100.00,0.00,0.00,100.00,0.00,110001,SKU,1,100.00`).orders;
    expect(applyReturns(o, [{ orderId: "ord_c-1", date: "2026-11-17", refund: 4000, reason: "" }])[0]).toMatchObject({ refundedAmount: 4000, financialStatus: "partially_refunded" });
    expect(() => applyReturns(o, [{ orderId: "ord_c-9", date: "2026-11-17", refund: 1, reason: "" }])).toThrow(/unknown order 9/);
    expect(() => applyReturns(o, [{ orderId: "ord_c-1", date: "2026-11-17", refund: 20000, reason: "" }])).toThrow(/exceed its total/);
  });

  it("only accepts CSV text files", () => {
    const ok = { fileName: "x.csv", contentType: "text/csv", data: Buffer.from("a,b\n1,2\n") };
    expect(checkCsvFile(ok)).toBeNull();
    expect(checkCsvFile({ ...ok, fileName: "x.xlsx" })).toMatch(/must end in .csv/);
    expect(checkCsvFile({ ...ok, contentType: "application/zip" })).toMatch(/not accepted/);
    expect(checkCsvFile({ ...ok, data: Buffer.from("%PDF-1.4 ...") })).toMatch(/not CSV text/);
    expect(checkCsvFile({ ...ok, data: Buffer.from([0x61, 0x00, 0x62]) })).toMatch(/binary/);
    expect(checkCsvFile({ ...ok, data: Buffer.from([0xff, 0xfe, 0x41]) })).toMatch(/UTF-8/);
    expect(checkCsvFile({ ...ok, data: Buffer.alloc(3 * 1024 * 1024, 0x61) })).toMatch(/over/);
  });
});

describe("rendering untrusted text", () => {
  it("escapes everything and labels outside text; phone numbers are masked to the last 4 digits", () => {
    const hostile = `<script>alert(1)</script><img src=x onerror="go()"> " ' \` call +91 98765 43210`;
    const out = html`<p>${hostile}</p>${untrusted(hostile)}`.value;
    expect(out).not.toMatch(/<script|<img|onerror="/);
    expect(out).toContain('<span class="untrusted"');
    expect(out).toContain("&lt;script&gt;");
    expect(maskPhones("+919876543210 and 98765 43210")).toBe("+xxxxxxxx3210 and xxxxx x3210");
  });
});

describe("operator authentication", () => {
  it("scrypt hashes verify only the right password; short passwords are refused; tokens compare safely", async () => {
    const h = await hashPassword("a long enough secret");
    expect(h).toMatch(/^scrypt\$32768\$8\$1\$/);
    expect(await verifyPassword("a long enough secret", h)).toBe(true);
    expect(await verifyPassword("a long enough secreT", h)).toBe(false);
    await expect(hashPassword("short")).rejects.toThrow(/at least 12/);
    expect(sameToken("abc", "abc")).toBe(true);
    expect(sameToken("abd", "abc")).toBe(false);
    expect(sameToken(undefined, "abc")).toBe(false);
  });

  it("the login limiter locks a client after 5 failures, and everyone after 20, within the window", () => {
    let now = 0;
    const l = new LoginLimiter({ now: () => now });
    for (let i = 0; i < 5; i++) l.fail("1.1.1.1");
    expect(l.blocked("1.1.1.1")).toBe(true);
    expect(l.blocked("2.2.2.2")).toBe(false);
    for (let i = 0; i < 15; i++) l.fail(`10.0.0.${i}`);
    expect(l.blocked("3.3.3.3")).toBe(true); // global limit
    now += 16 * 60_000;
    expect(l.blocked("1.1.1.1")).toBe(false);
  });
});

describe("lock-outs with many addresses", () => {
  it("with a spare try per new address, the overall cap still opens to an address that has not failed, once", () => {
    const l = new LoginLimiter({ perNewKey: 1 });
    for (let i = 0; i < 20; i++) l.fail(`10.0.0.${i}`);
    expect(l.blocked("3.3.3.3")).toBe(false);
    l.fail("3.3.3.3");
    expect(l.blocked("3.3.3.3")).toBe(true);
    expect(l.blocked("10.0.0.1")).toBe(true);
  });

  it("secrets that cannot be guessed are held only to the address's own limit", () => {
    const l = new LoginLimiter();
    for (let i = 0; i < 30; i++) l.fail(`10.0.0.${i}`);
    expect(l.blocked("passkey 3.3.3.3", true)).toBe(false);
    for (let i = 0; i < 5; i++) l.fail("passkey 3.3.3.3", true);
    expect(l.blocked("passkey 3.3.3.3", true)).toBe(true);
  });

  it("a try given back counts neither for the address nor overall", () => {
    const l = new LoginLimiter({ perKey: 1, global: 2 });
    for (let i = 0; i < 10; i++) {
      l.fail("a");
      l.giveBack("a");
    }
    expect([l.blocked("a"), l.blocked("b")]).toEqual([false, false]);
  });
});

describe("console helpers (review C4, C15)", () => {
  it("a verified report whose send was rejected is labelled so, not 'failed'", () => {
    const t = (status: string, cancel: string | null = null) => ({ status, cancel });
    expect(runState("CANCELLED", [t("COMPLETED"), t("CANCELLED", "send rejected by owner: wrong week")])).toBe("verified; send rejected");
    expect(runState("FAILED", [t("FAILED")])).toBe("failed");
    expect(runState("CANCELLED", [t("CANCELLED", "objective cancelled")])).toBe("failed");
    expect(runState("COMPLETED", [t("COMPLETED")])).toBe("done");
    expect(runState("ACTIVE", [t("COMPLETED"), t("BLOCKED")])).toBe("waiting for a person");
  });

  it("loopback means any 127.x.y.z, ::1 or localhost", () => {
    for (const h of ["127.0.0.1", "127.77.0.1", "127.255.255.254", "::1", "localhost"]) expect([h, isLoopback(h)]).toEqual([h, true]);
    for (const h of ["0.0.0.0", "128.0.0.1", "127.0.0.256", "127.0.0.1.example", "::", "10.0.0.1", "localhost.example"]) expect([h, isLoopback(h)]).toEqual([h, false]);
  });
});

describe("verifier counts and costs leave test runs out of reports (review C13)", () => {
  const at = "2026-11-18T10:00:00Z";
  it("verifier counts per week are for reports; test runs are counted on their own", () => {
    const r = (decision: string, statement: string) => ({ decision, enforced: true, created_at: at, project_id: "a", statement });
    const c = verifierCounts([r("pass", "Report for a"), r("fail", "Report for a"), r("fail", "TEST RUN (nothing is sent): x"), r("pass", "TEST RUN (nothing is sent): y"), { ...r("fail", "Report for a"), enforced: false }]);
    expect(c.reports).toEqual([["a 2026-W47", { pass: 1, reject: 1 }]]);
    expect(c.testRuns).toEqual([["a 2026-W47", { pass: 1, reject: 1 }]]);
  });

  it("per-report and per-week costs exclude test runs; the month margin is fee minus reports minus test runs, exactly", () => {
    const row = (id: string, statement: string, model: string, tool: string) => ({ id, project_id: "a", statement, created_at: at, model_usd: model, tool_usd: tool, run: null });
    const s = costSummary([row("1", "Report for a", "0.10000001", "0.02"), row("2", "TEST RUN (nothing is sent): x", "0.05", "0")], (c) => (c === "a" ? 199 : undefined));
    expect(s.reports.map((r) => r.id)).toEqual(["1"]);
    expect(s.testRuns.map((r) => r.id)).toEqual(["2"]);
    expect(s.weeks.map(([c, w, v]) => [c, w, formatUsd(v)])).toEqual([["a", "2026-W47", "$0.12000001"]]);
    expect(s.months.map((m) => [m.client, m.month, formatUsd(m.reports), formatUsd(m.testRuns), formatUsd(m.fee!), formatUsd(m.margin!)])).toEqual([["a", "2026-11", "$0.12000001", "$0.05000000", "$199.00000000", "$198.82999999"]]);
    expect(costSummary([row("3", "Report for b", "1", "0")].map((x) => ({ ...x, project_id: "b" })), () => undefined).months[0]).toMatchObject({ fee: null, margin: null });
  });
});

describe("phone masking at the end of a sentence (found by the batch 6 capture test)", () => {
  it("masks a number followed by a full stop, and leaves decimals and tokens alone", () => {
    expect(maskPhones("Call me on +919812345678.")).toBe("Call me on +xxxxxxxx5678.");
    expect(maskPhones("ratio 123456789.5 here")).toBe("ratio 123456789.5 here");
    expect(maskPhones("token abc123456789def")).toBe("token abc123456789def");
  });
});
