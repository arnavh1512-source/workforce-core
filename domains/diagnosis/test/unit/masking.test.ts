import { readdirSync, readFileSync } from "node:fs";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { foldText, hasSensitive, maskSensitive } from "../../../../src/ingest/sensitive.ts";
import { findDuplicates } from "../../src/compute/duplicates.ts";
import { clean, finishRecord } from "../../src/ingest/common.ts";
import { readBankStatement, readPaymentSettlements, readSpreadsheet } from "../../src/ingest/readers.ts";
import type { StoredRecord } from "../../src/records.ts";
import { cleanBefore, maskSensitiveBefore } from "./masking-before.ts";

/** Security finding H2: numbers that got past masking. All numbers here are invented. */
const csv = (text: string) => ({ fileName: "t.csv", data: Buffer.from(text) });
const digits = (t: string) => foldText(t).replace(/\D/g, "");
/** What a reader can still see of the letters and digits, apart from the last 4 that a mask keeps. */
const shown = (t: string) => foldText(t).replace(/X{4,}[0-9A-Za-z]{4}|X{4}$/g, "").replace(/[^0-9A-Za-z]/g, "").length;
/** ASCII digits as another script writes them. */
const script = (zero: number, t: string) => t.replace(/\d/g, (d) => String.fromCodePoint(zero + Number(d)));

const CARD = "4111 1111 1111 1111", AADHAAR = "2341 2341 2346", PHONE = "98765 43210", ACCOUNT = "50100123456789";

describe("numbers that got past masking (H2)", () => {
  /** What was written, and exactly what is kept. */
  const LEAKED: Array<[string, string, string]> = [
    ["Devanagari account", `खाता ${script(0x966, ACCOUNT)}`, "खाता XXXXXXXXXX6789"], ["Devanagari phone", script(0x966, "9876543210"), "XXXXXX3210"],
    ["Devanagari Aadhaar", script(0x966, AADHAAR), "XXXXXXXX2346"], ["Devanagari card", script(0x966, CARD), "XXXXXXXXXXXX1111"],
    ["Gujarati phone", script(0xae6, PHONE), "XXXXXX3210"], ["Tamil account", script(0xbe6, ACCOUNT), "XXXXXXXXXX6789"], ["Bengali phone", script(0x9e6, "9876543210"), "XXXXXX3210"],
    ["Arabic-Indic phone", script(0x660, "9876543210"), "XXXXXX3210"], ["Urdu phone", script(0x6f0, "9876543210"), "XXXXXX3210"],
    ["full-width card", script(0xff10, "4111111111111111"), "XXXXXXXXXXXX1111"], ["bold mathematical phone", script(0x1d7ce, "9876543210"), "XXXXXX3210"], ["sans-serif mathematical phone", script(0x1d7e2, "9876543210"), "XXXXXX3210"],
    ["superscript phone", "⁹⁸⁷⁶⁵⁴³²¹⁰", "XXXXXX3210"], ["circled phone", "⑨⑧⑦⑥⑤④③②①⓪", "XXXXXX3210"], ["keycap phone", [..."9876543210"].map((d) => `${d}\ufe0f\u20e3`).join(""), "XXXXXX3210"],
    ["mixed scripts", `987${script(0x966, "654")}3210`, "XXXXXX3210"], ["full-width PAN", "ＡＢＣＰＥ１２３４Ｆ", "XXXXXX234F"],
    ...["\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212", "\ufe63", "\uff0d"].flatMap((d): Array<[string, string, string]> => [[`card with U+${d.codePointAt(0)!.toString(16)}`, CARD.replaceAll(" ", d), "XXXXXXXXXXXX1111"], [`phone with U+${d.codePointAt(0)!.toString(16)}`, PHONE.replace(" ", d), "XXXXXX3210"]]),
    ...["\u034f", "\u3164", "\u0001"].map((z): [string, string, string] => [`invisible U+${z.codePointAt(0)!.toString(16)}`, `98765${z}43210`, "XXXXXX3210"]),
    ["card with dots", "4111.1111.1111.1111", "XXXXXXXXXXXX1111"], ["card with slashes", "4111/1111/1111/1111", "XXXXXXXXXXXX1111"], ["card with underscores", "4111_1111_1111_1111", "XXXXXXXXXXXX1111"],
    ["card with spaced dashes", "4111 - 1111 - 1111 - 1111", "XXXXXXXXXXXX1111"], ["card with bars", "4111 | 1111 | 1111 | 1111", "XXXXXXXXXXXX1111"], ["card with stars", "4111*1111*1111*1111", "XXXXXXXXXXXX1111"], ["card with commas", "4111,1111,1111,1111", "XXXXXXXXXXXX1111"], ["card with middle dots", "4111·1111·1111·1111", "XXXXXXXXXXXX1111"], ["Amex with dots", "3782.822463.10005", "XXXXXXXXXXX0005"], ["card in odd groups", "411111.1111111.111", "XXXXXXXXXXXX1111"],
    ["Aadhaar with dots", "2341.2341.2346", "XXXXXXXX2346"], ["Aadhaar with underscores", "2341_2341_2346", "XXXXXXXX2346"], ["Aadhaar in two halves", "Aadhaar no 234123 412346", "Aadhaar no XXXXXXXX2346"],
    ["phone in brackets", "(98765) 43210", "(XXXXXX3210"], ["+91 and brackets", "+91 (98765) 43210", "+XXXXXXXX3210"], ["phone with a dot", "98765.43210", "XXXXXX3210"], ["phone 4-3-3", "9876 543 210", "XXXXXX3210"],
    ["phone 4-6", "9876-543210", "XXXXXX3210"], ["labelled phone 4-6", "Mobile 9876 543210", "Mobile XXXXXX3210"], ["phone digit by digit", "9 8 7 6 5 4 3 2 1 0", "XXXXXX3210"], ["phone in pairs", "98 76 54 32 10", "XXXXXX3210"], ["phone with dots 3-3-4", "987.654.3210", "XXXXXX3210"], ["0091", "0091 9876 543 210", "XXXXXXXXXX3210"], ["labelled phone, odd groups", "Mob: 9 8765 4321 0", "Mob: XXXXXX3210"], ["labelled landline", "Tel 2658 1234", "Tel XXXX1234"], ["labelled phone with a dot", "Mob 98765.43210", "Mob XXXXXX3210"], ["payment word, 20 and 14 digits", "IMPS20261234567890", "IMPSXXXXXXXXXX7890"], ["foreign phone", "+1 (415) 555-2671", "+XXXXXXX2671"], ["landline in brackets", "(022).2345.6789", "(XXXXXXX6789"],
    ["PAN stuck to its label", "PANABCPE1234F", "PANXXXXXX234F"], ["PAN with spaces", "ABCPE 1234 F", "XXXXXX234F"], ["PAN with dashes", "ABCPE-1234-F", "XXXXXX234F"], ["lower-case PAN with spaces", "pan no abcpe 1234 f", "pan no XXXXXX234f"], ["PAN followed by a word", "ABCPE1234FRAVI", "XXXXXX234FRAVI"], ["PAN with a year-like number", "PAN ABCPE 2026 F", "PAN XXXXXX026F"],
    ["GSTIN stuck to its label", "GSTIN27ABCPE1234F1Z5", "GSTINXXXXXXXXXXXF1Z5"], ["GSTIN in dashes", "27-ABCPE-1234-F-1Z5", "XXXXXXXXXXXF1Z5"],
    ["NEFT and 2026", "NEFT20261234567890", "NEFTXXXXXXXXXX7890"], ["NEFT and an 11-digit account that starts with 20", "NEFT20123456789", "NEFTXXXXXXX6789"], ["glued, no real year", "TO20987654321", "TOXXXXXXX4321"],
    ["8-digit account", "a/c 12345678", "a/c XXXX5678"], ["6-digit account number", "A/c No. 123456", "A/c No. XXXX3456"], ["account half hidden by the bank", "A/c ****56789012", "A/c ****XXXX9012"], ["account with dots", "Acct: 5010.0123.4567.89", "Acct: XXXXXXXXXX6789"], ["account in odd groups", "account number 501 0012 34 56 781", "account number XXXXXXXXXX6781"], ["account in Hindi, 8 digits", `खाता संख्या ${script(0x966, "12345678")}`, "खाता संख्या XXXX5678"],
    ["account as a decimal", "50100123456.0", "XXXXXXX3456"], ["account as 5.01E+13", "5.0100123456789E+13", "XXXXXXXXXX6789"], ["account after a rupee sign", "₹50100123456780", "₹XXXXXXXXXX6780"], ["account after a comma", "paid 1200,501001234567", "paid 1200,XXXXXXXX4567"], ["account after a dot", "501.00123456789", "XXXXXXXXXX6789"], ["more than 18 digits", "5010012345678950100123", "XXXXXXXXXXXXXXXXXX0123"],
    ["UPI with spaces", "ravi.kumar @ okhdfcbank", "XXXXXumar@okhdfcbank"], ["UPI with (at)", "ravi.kumar (at) okaxis", "XXXXXumar@okaxis"], ["UPI with a full-width @", "ravi.kumar＠okaxis", "XXXXXumar@okaxis"],
  ];
  it.each(LEAKED)("%s", (_what, raw, kept) => {
    expect(clean(raw)).toBe(kept);
    // It did get past: the old rules showed more of it.
    expect(shown(cleanBefore(raw)), `before: ${cleanBefore(raw)}`).toBeGreaterThan(shown(kept));
    // Beside other words, and masked for good.
    expect(clean(`Paid to ${raw} for rent`)).toContain(kept);
    expect(clean(clean(raw))).toBe(clean(raw));
  });
  it("what was caught before still is", () => {
    for (const z of ["\u200b", "\u200d", "\u2060", "\u00ad", "\ufeff", "\u00a0", " "]) expect(clean(`98765${z}43210`)).toBe("XXXXXX3210");
    for (const [raw, kept] of [["UID2341 2341 2346x", "UIDXXXXXXXX2346x"], ["(+91) 98765 43210", "(+91) XXXXXX3210"]]) expect(clean(raw!)).toBe(kept);
  });
  it("the shared function leaves ordinary text exactly as written", () => {
    for (const raw of ["Rent – November", "चाय २० रुपये", "Area 120 m²", "№ 12"]) {
      expect(maskSensitive(raw)).toBe(raw);
      expect(hasSensitive(raw), raw).toBe(false);
    }
  });
  it("the shared function catches them too", () => {
    for (const raw of ["4111–1111–1111–1111", "2341.2341.2346", "PANABCPE1234F", script(0x966, ACCOUNT), "NEFT20261234567890"]) expect(hasSensitive(raw), raw).toBe(true);
  });
});

describe("one number over two cells", () => {
  const row = (narration: string, category: string, party: string) => readBankStatement(csv(`Date,Narration,Category,Party,Amount\n2026-11-01,${narration},${category},${party},10\n`)).records[0]!.data as { description: string; category: string; counterparty: string };
  it.each([
    ["account", "A/c 50100123", "456789", "A/c XXXX", "XXXX6789"], ["account with a short first half", "to A/c 501001", "23456789", "to A/c XXXX", "XXXX6789"],
    ["card", "4111 1111", "1111 1111", "XXXX", "XXXX1111"], ["card without spaces", "card 41111111", "11111111", "card XXXX", "XXXX1111"],
    ["Aadhaar", "2341 2341", "2346 card copy", "XXXX", "XXXX2346 card copy"], ["phone", "call 98765", "43210", "call XXXX", "XXXX3210"], ["Hindi digits", script(0x966, "98765"), script(0x966, "43210"), "XXXX", "XXXX3210"],
    ["account that only its label gives away", "A/c 501002", "345678", "A/c XXXX", "XXXX5678"],
  ])("%s", (_what, a, b, left, right) => {
    expect(row(a, b, "Ravi")).toMatchObject({ description: left, category: right, counterparty: "Ravi" });
    expect(row(a, "rent", b)).toMatchObject({ description: left, category: "rent", counterparty: right });
    const turned = row(b, a, "Ravi");
    expect(digits(turned.description + turned.category).length).toBeLessThanOrEqual(4);
  });
  it("leaves cells that only stand side by side", () => {
    for (const [a, b] of [["Bill 1042", "2026 stock"], ["Cheque 123456", "456789"], ["Table 12", "4 covers"], ["Rent Nov 2026", "110001 Delhi"], ["Invoice 98765", "432 Stores"], ["Invoice 98765", "43210"], ["HSN 99831", "41235"], ["Advance 90000", "60000 balance"], ["Sales 75123", "25000"], ["A/c XXXXX6789", "1200"]]) expect(row(a!, b!, "Ravi")).toMatchObject({ description: a, category: b });
    expect(finishRecord("invoice", { number: "PLH/2026/041", date: "2026-11-01", dueDate: null, party: "24x7 Stores", direction: "purchase", total: 1, tax: null, paidOn: null }).data).toMatchObject({ number: "PLH/2026/041", party: "24x7 Stores" });
  });
});

/** Everyday text that must come out exactly as it went in. */
const USABLE = [
  "₹1,20,000.00", "1200000", "Rs. 1,50,000.50", "INR 12,34,56,789.00", "₹ 1,20,000", "1,200,000.00", "₹123456789", "1234567890.50", "Paid 1200 1500 900", "8500 120000", "rate 7500 100 200", "HSN 8330 292338", "INV-2026-6044 358145", "1226824 37472.67", "HSN 8005 2026-08-13", "HSN 7758 - 3458.02", "INV-2026-0103 - 144761", "HSN 8005 / 7607 / 9954", "INV-2026-2990 - 2026-07-10", "1137310 - 318133 - 188502", "8330 - 292338", "12500.75 8300.25", "(1,250.00)", "-4500.00", "0.30000000000000004", "2.5 lakh", "3.75 crore",
  "2026-12-10 10:00", "16/11/2026", "16-11-2026", "16.11.2026", "16/11/26", "16 Nov 2026", "16-Nov-2026 3:30 PM", "2026-11-16 10:15:00 +0530", "2026-11-16T10:15:00Z", "2026-11-16T10:15:00.000+05:30", "01/04/2026-31/03/2027", "01.04.2026 - 31.03.2027", "FY 2026-27", "2024/2025/2026", "10:15:00", "10.30 to 18.45", "16-11-2026 10.30",
  "12 pcs", "2 chairs @ rs 500", "10 x 250 = 2500", "qty 1500 kg", "18%", "GST 9% + 9%", "33.33%", "12.3456789", "98.6", "MARCH 2026 A", "SHOPS 2026 A",
  "INV-2026-0042", "INV2026000123", "INV20261210001", "PLH/2026/041", "2026/0041/0012", "25-26/014", "001-2026-001", "012/2026/0045", "Bill No 7890-123-456", "PO 9001-234-567", "INVOICE1234A", "INV_2026_00042", "SO/25-26/00123", "25-26/014 – part 2",
  "Delhi 110001", "Mumbai - 400 001", "Sector 62, Noida 201301", "HDFC0001234", "Cheque 123456", "chq no 000123", "UTR HDFC", "Room 1204, 4 nights", "1800 123 4567", "192.168.1.1", "a/c rent 2026", "on account 1200000", "AC 12000 1500 repair", "A/C 12-06-2026", "a/c 1,20,000.00", "phone 12500 1500", "card 4111", "ground floor @ sbi canteen",
  // Found in review: a long document number that starts with a date; dates, times, amounts and ranges after a label.
  "Ref INV2026111600042", "a/c 06 04 2021", "a/c 602415 06:32", "a/c 208807 - 735885", "a/c 35104.86 620253", "a/c 620253 23481.07", "mob 621.20 92060.15", "8000-150000", "7500-120000 range", "9876 543 210.50",
  "किराया नवंबर २०२६", "₹१,२०,०००", "चाय 20 – कॉफ़ी 30", "Area 120 m²", "½ plate", "Crème brûlée – 2", "№ 12",
];
describe("everyday text stays usable", () => {
  it.each(USABLE)("%s", (t) => {
    expect(clean(t)).toBe(t);
    expect(clean(`Paid ${t} to Shah`)).toBe(`Paid ${t} to Shah`);
  });

  /** Made up after the layouts of Indian bank statements: narration, and what must still be readable. */
  const NARRATIONS: Array<[string, string[]]> = [
    ["UPI/412345678901/RAVI KUMAR/ravi.k@okaxis/Rent Nov 2026", ["RAVI KUMAR", "Rent Nov 2026"]],
    ["UPI-SHARMA TRADERS-9876543210@ybl-HDFC0001234-412345678901-PAYMENT", ["HDFC0001234"]],
    ["NEFT DR-SBIN0001234-MEHTA SUPPLIES-NETBANK, MUM-N123261234567890-INV 2026/041", ["SBIN0001234", "MEHTA SUPPLIES", "2026/041"]],
    ["NEFT CR-ICIC0000011-ZOMATO LTD-SETTLEMENT 16/11/2026", ["ICIC0000011", "ZOMATO LTD", "16/11/2026"]],
    ["RTGS-HDFCR52026111612345678-GUPTA STEELS-1,20,000.00", ["GUPTA STEELS", "1,20,000.00"]],
    ["IMPS/P2A/632112345678/ASHA/KKBK0000123/16-11-2026 10:15", ["ASHA", "KKBK0000123", "16-11-2026 10:15"]],
    ["CHQ PAID-MICR CTS-MU-123456-PATEL AND SONS", ["123456", "PATEL AND SONS"]], ["CASH DEPOSIT 400001 FORT BRANCH 50000.00", ["400001", "50000.00"]],
    ["POS 411111XXXXXX1111 BIG BAZAAR PUNE 411001", ["411001"]], ["ATW-411111XXXXXX1111-S1ACMU12-MUMBAI", ["MUMBAI"]],
    ["ACH D- BAJAJ FINANCE-EMI 12 of 36 5,432.00", ["BAJAJ FINANCE", "12 of 36", "5,432.00"]], ["SALARY OCT 2026 EMP 0042 25000.00", ["OCT 2026", "0042", "25000.00"]],
    ["GST PAYMENT 26-27 CPIN 26112700012345", ["26-27"]], ["ELECTRICITY BILL NOV-2026 1234.50 UNITS 210.5", ["NOV-2026", "1234.50", "210.5"]],
    ["INTEREST PAID TILL 30-SEP-2026", ["30-SEP-2026"]], ["CHRG: SMS ALERT 01/07/2026-30/09/2026 17.70", ["01/07/2026-30/09/2026", "17.70"]],
    ["BY TRANSFER-NEFT*UTIB0000123*AXISCN0123456789*SHAH TRAD", ["UTIB0000123", "SHAH TRAD"]], ["RENT SHOP 12, MG ROAD, PUNE 411001, 45,000/-", ["SHOP 12", "411001", "45,000/-"]],
  ];
  it.each(NARRATIONS)("%s", (t, kept) => {
    const c = clean(t);
    for (const k of kept) expect(c).toContain(k);
    // Nothing here is hidden that was not hidden before.
    expect(c).toBe(cleanBefore(t));
    expect(c).not.toMatch(/\d{9}/);
  });

  it("changes no cell of the synthetic files that was right before", () => {
    const dir = new URL("../../fixtures/synthetic/", import.meta.url);
    const cells = readdirSync(dir).filter((f) => /\.(csv|json|txt)$/.test(f)).flatMap((f) => readFileSync(new URL(f, dir), "utf8").split(/[\n,"]+/).map((c) => [f, c] as const));
    expect(cells.length).toBeGreaterThan(400);
    expect(cells.filter(([, c]) => clean(c) !== cleanBefore(c))).toEqual([]);
  });
});

it("almost never masks a line of ordinary values that was left alone before", async () => {
  const n = (min: number, max: number) => fc.integer({ min, max }), two = (x: number) => String(x).padStart(2, "0");
  const day = fc.tuple(n(1, 28), n(1, 12), n(2020, 2029), fc.constantFrom("/", "-", ".", "iso")).map(([d, m, y, s]) => (s === "iso" ? `${y}-${two(m)}-${two(d)}` : [two(d), two(m), y].join(s)));
  const value = fc.oneof(
    n(0, 9e6).map((x) => `₹${x.toLocaleString("en-IN")}`), n(0, 9e6).map((x) => `${x.toLocaleString("en-IN")}.00`), n(0, 3e6).map(String), n(0, 1e7).map((x) => (x / 100).toFixed(2)), day, day, n(0, 1439).map((x) => `${two(Math.floor(x / 60))}:${two(x % 60)}`),
    n(1, 9999).map((x) => `INV-2026-${String(x).padStart(4, "0")}`), n(1, 999).map((x) => `PLH/2026/${x}`), n(1, 99).map((x) => `${x}/26-27`), n(110001, 855999).map(String), n(0, 100).map((x) => `${x}%`), n(1, 500).map((x) => `${x} pcs`), n(100000, 999999).map((x) => `CHQ ${x}`), n(1000, 9999).map((x) => `HSN ${x}`), fc.constantFrom("rent", "to Shah Traders"),
  );
  const lines = await fc.sample(fc.tuple(fc.array(value, { minLength: 2, maxLength: 5 }), fc.constantFrom(" ", ", ", " - ", " / ")).map(([v, s]) => v.join(s)), { numRuns: 20_000, seed: 7 });
  expect(lines.filter((t) => clean(t) !== cleanBefore(t)).length).toBeLessThanOrEqual(10);
}, 60_000);

describe("only stricter", () => {
  // Text built from the pieces that decide whether a rule applies.
  const run = fc.integer({ min: 1, max: 19 }).chain((n) => fc.array(fc.integer({ min: 0, max: 9 }), { minLength: n, maxLength: n }).map((a) => a.join("")));
  const piece = fc.oneof(
    { weight: 5, arbitrary: run }, { weight: 4, arbitrary: fc.constantFrom(" ", "-", ".", ",", "/", "_", "(", ")", "+", "@", ":", "₹", "  ", ". ", ", ", " - ", "–", "\u200b", "\u00a0", "X", "XXXX") },
    { weight: 2, arbitrary: fc.constantFrom("4111 1111 1111 1111", "3782 822463 10005", "2341 2341 2346", "98765 43210", "+91-98765-43210", "ABCPE1234F", "27abcpe1234f1z5", "ravi.kumar@okaxis", "9876543210@ybl", "ravi@example.test", "5010 0012 3456 78", "022-23456789", "A/c 501001234567") },
    { weight: 2, arbitrary: fc.constantFrom("a/c ", "A/C", "account no ", "card ", "mob", "PAN", "INV", "NEFT", "20", "2026", "91", "0", "okaxis", "rs ", "a", "F", "Z", "é", "५", "９", "ａ", "．", "＠", "²", "खाता ") },
  );
  const text = fc.array(piece, { minLength: 1, maxLength: 9 }).map((p) => p.join(""));
  const isSubsequence = (a: string, b: string) => { let i = 0; for (const c of b) if (c === a[i]) i++; return i === a.length; };

  it("never shows a digit that the old rules hid", () => {
    fc.assert(fc.property(text, (t) => {
      expect(isSubsequence(digits(clean(t)), digits(cleanBefore(t))), `${JSON.stringify(t)} -> ${clean(t)} | before ${cleanBefore(t)}`).toBe(true);
      expect(isSubsequence(digits(maskSensitive(t)), digits(maskSensitiveBefore(t))), `shared: ${JSON.stringify(t)} -> ${maskSensitive(t)} | before ${maskSensitiveBefore(t)}`).toBe(true);
    }), { numRuns: Number(process.env.MASK_RUNS ?? 5_000) });
  }, 60_000);
  it("whatever the script, dash or invisible character, the same digits are hidden", () => {
    // An address before "@" is matched by its letters as written, so it is left out here.
    fc.assert(fc.property(text.map((t) => t.replace(/[X@＠]/g, "")), fc.constantFrom(0x660, 0x966, 0xae6, 0xff10, 0x1d7ce), fc.constantFrom("–", "—", "−"), (t, zero, dash) => {
      const ascii = foldText(t).replace(/\s+/g, " ");
      const open = (x: string) => digits(clean(x).replace(/X{4,}[0-9A-Za-z]{4}/g, "#"));
      expect(open(script(zero, ascii).replaceAll("-", dash))).toBe(open(ascii));
    }), { numRuns: Number(process.env.MASK_RUNS ?? 5_000) / 2 });
  }, 60_000);
  it("masking twice changes nothing more to see", () => {
    fc.assert(fc.property(text, (t) => { const once = clean(t); expect(isSubsequence(digits(clean(once)), digits(once))).toBe(true); }), { numRuns: 5_000 });
  }, 60_000);
});

describe("cost", () => {
  // Doubling the text must about double the time. Quadratic is four times, eight for cubic.
  it.each([
    ["digits", "1"], ["spaced digits", "12 "], ["dotted digits", "1."], ["groups of 4", "4111 "], ["commas", "1,22"], ["letters", "ABCPE"], ["letters and digits", "ABCPE1234"], ["user names", "a."], ["at signs", "a@"], ["labels", "a/c "], ["labels and digits", "a/c 1 "], ["masks", "XXXX"], ["brackets", "(98) "], ["Hindi digits", "९८ "], ["dashes", "--"], ["year numbers", "A2026"], ["dates", "16/11/2026-"], ["spaces", " "],
  ])("grows with the length: %s", (_what, unit) => {
    // This thread's own processor time, so other programs on the machine do not count.
    const cpu = () => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000; };
    const time = (n: number) => { const t = unit.repeat(Math.ceil(n / unit.length)); let best = Infinity; for (let i = 0; i < 5; i++) { const s = cpu(); maskSensitive(t); best = Math.min(best, cpu() - s); } return best; };
    time(5_000);
    const small = time(10_000), large = time(80_000);
    // 8 times the text: 8 times the time when linear, 64 when quadratic.
    expect(large).toBeLessThan(Math.max(small, 2) * 28);
  }, 60_000);
});

describe("references and duplicates", () => {
  const stored = (r: ReturnType<typeof readBankStatement>) => r.records.map((x, i) => ({ ...x, id: i + 1 }) as StoredRecord);
  const twice = (ref: string) => findDuplicates(stored(readBankStatement(csv(`Date,Narration,Party,Withdrawal,Deposit\n2026-06-01,UTR ${ref},Shah Traders,500.00,\n2026-06-01,UTR ${ref},Shah Traders,500.00,\n`))));
  it("a cheque number is kept, so a double entry is still certain", () => {
    const d = findDuplicates(stored(readBankStatement(csv("Date,Narration,Party,Withdrawal,Deposit\n2026-06-01,CHQ 123456,Shah Traders,500.00,\n2026-06-02,CHQ 123456,Shah Traders,500.00,\n"))));
    expect(d.certain).toHaveLength(1);
  });
  it("a bank reference is masked like an account, so the pair is a question, not lost", () => {
    for (const ref of ["412345678901", "NEFT20261234567890"]) {
      const d = twice(ref);
      expect(d.certain).toEqual([]);
      expect(d.possible).toHaveLength(1);
      expect(d.possible[0]!.why.join()).toContain("masked");
    }
  });
  it("two references with different last digits stay apart as numbers", () => {
    const r = readBankStatement(csv("Date,Narration,Party,Amount\n2026-06-01,UTR NEFT20261234567890,Shah,-5\n2026-06-01,UTR NEFT20261234567891,Shah,-5\n"));
    expect(findDuplicates(stored(r)).possible[0]!.why).toContain("the numbers are different");
  });
});

it("end to end: nothing of the report's cases is stored", () => {
  const rows = ["खाता ५०१००१२३४५६७८९", "4111–1111–1111–1111", "4111.1111.1111.1111", "(98765) 43210", "PANABCPE1234F", "GSTIN27ABCPE1234F1Z5", "NEFT20261234567890", "a/c 12345678", "ravi.kumar @ okhdfcbank"];
  const sheet = readSpreadsheet(csv(`Date,Description,Amount\n${rows.map((r) => `2026-11-01,${r},1`).join("\n")}\n`), { as: "transactions" });
  const paid = readPaymentSettlements(csv(`Date,Payment Id,Amount,Notes\n${rows.map((r) => `2026-11-01,pay_A1b2C3d4E5,1,${r}`).join("\n")}\n`));
  for (const r of [sheet, paid]) {
    expect(r.records).toHaveLength(rows.length);
    expect(foldText(JSON.stringify(r.records.map((x) => x.data)))).not.toMatch(/\d{9}|1111\W+1111|98765|ABCPE|12345678|ravi/i);
  }
  expect(JSON.stringify(paid.records)).toContain("pay_A1b2C3d4E5");
});
