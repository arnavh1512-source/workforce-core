import { describe, expect, it } from "vitest";
import { bestDepartments, candidates, clearOne, tokens, type Findable } from "../../src/workspace/messenger.ts";

/** How Dash finds files that fit a request (ADR-0074). Code, no AI; made-up names. */
let n = 0;
const f = (name: string, department = "marketing", over: Partial<Findable> = {}): Findable => ({
  id: `f${++n}`, name, kind: name.slice(name.lastIndexOf(".") + 1), department, departmentName: department[0]!.toUpperCase() + department.slice(1), known: null, auto: false, ...over,
});
const names = (xs: Findable[]) => xs.map((x) => x.name);

describe("words", () => {
  it("drops small words and endings, and reads Hindi and Gujarati names of the same thing", () => {
    expect(tokens("Please send me the price lists")).toEqual(tokens("price list"));
    for (const other of ["rate card", "मूल्य सूची", "ભાવ યાદી"]) expect(tokens(other), other).toEqual(tokens("price list"));
    for (const [a, b] of [["invoice", "बिल"], ["invoice", "ઇન્વૉઇસ"], ["quotation", "कोटेशन"], ["salary slip", "પગાર સ્લિપ"], ["logo", "लोगो"], ["contract", "કરાર"], ["report", "रिपोर्ट"]]) expect(tokens(b!), b).toEqual(tokens(a!));
    expect(tokens("")).toEqual([]);
  });
});

describe("candidates", () => {
  const all = [f("Company logo.png"), f("Price list 2026.pdf", "sales"), f("Old notes.txt"), f("Diwali campaign plan.docx"), f("scan0001.pdf", "sales", { known: "It is headed like a Price list, with prices, products." })];

  it("fits the request's words to names and to what the File Sorter knows, best first, five at most", () => {
    expect(names(candidates("We need the logo for a banner", all))).toEqual(["Company logo.png"]);
    expect(names(candidates("price list please", all))).toEqual(["Price list 2026.pdf", "scan0001.pdf"]);
    expect(names(candidates("भाव सूची नहीं, मूल्य सूची चाहिए", all))).toContain("Price list 2026.pdf");
    expect(names(candidates("Diwali campaign", all))).toEqual(["Diwali campaign plan.docx"]);
    expect(candidates("payroll of last month", all)).toEqual([]);
    const many = Array.from({ length: 9 }, (_, i) => f(`logo ${i}.png`));
    expect(candidates("logo", many)).toHaveLength(5);
  });
  it("a department's name or a kind alone is not enough", () => {
    expect(candidates("something from marketing", all)).toEqual([]);
    expect(candidates("a pdf", all)).toEqual([]);
  });
  it("with no department chosen, at most two departments, those with the best files", () => {
    expect(bestDepartments("logo and price list", all).toSorted()).toEqual(["marketing", "sales"]);
    expect(bestDepartments("price list", all)).toEqual(["sales"]);
    expect(bestDepartments("payroll", all)).toEqual([]);
    expect(bestDepartments("logo", [f("logo.png", "hr"), f("logo.png", "it"), f("logo.png", "sales")])).toHaveLength(2);
  });
});

describe("clearly one file", () => {
  it("is a high score and well ahead of the next", () => {
    const price = f("Price list.pdf", "sales"), logo = f("Company logo.png");
    expect(clearOne("Send the price list", [price, logo])?.id).toBe(price.id);
    expect(clearOne("our logo", [price, logo])?.id).toBe(logo.id);
    expect(clearOne("Send the price list", [price, f("Price list old.pdf", "sales")])).toBeNull();
    expect(clearOne("the notes", [f("Old notes.txt")])).toBeNull();
    expect(clearOne("price list", [])).toBeNull();
  });
});
