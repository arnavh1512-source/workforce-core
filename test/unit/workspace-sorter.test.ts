import { describe, expect, it } from "vitest";
import { classify, tidyName } from "../../src/workspace/sorter-rules.ts";
import { LABELLED } from "./workspace-sorter-labelled.ts";

describe("the File Sorter's rules", () => {
  it("on the labelled set: never sure and wrong", () => {
    expect(LABELLED.length).toBeGreaterThanOrEqual(60);
    const out = { placedRight: 0, askedRight: 0, askedInstead: [] as string[], sureButWrong: [] as string[] };
    for (const [name, text, expected] of LABELLED) {
      const v = classify(name, text);
      const placed = v.sure && !v.missing.length ? v.places[0]! : "ask";
      if (placed !== "ask" && placed !== expected) out.sureButWrong.push(`${name}: ${placed}, should be ${expected}`);
      else if (placed === "ask" && expected !== "ask") out.askedInstead.push(`${name} (${expected}): ${v.places.join("/")}`);
      else if (expected === "ask") out.askedRight++;
      else out.placedRight++;
    }
    console.log(`labelled set of ${LABELLED.length}: placed right ${out.placedRight}, asked and should have ${out.askedRight}, asked though it could have filed ${out.askedInstead.length}, sure but wrong ${out.sureButWrong.length}\n${out.askedInstead.join("\n")}`);
    expect(out.sureButWrong).toEqual([]);
    // A floor, so that a rule that stops matching is noticed.
    expect(out.askedInstead.length).toBeLessThanOrEqual(Math.floor(LABELLED.length * 0.15));
  });

  it("the name alone is never enough", () => {
    for (const name of ["invoice.pdf", "Bank Statement.csv", "agreement.docx", "payslip.txt"]) expect(classify(name, "hello").sure, name).toBe(false);
  });

  it("says what is missing", () => {
    expect(classify("x.txt", "TAX INVOICE\nInvoice No 4\nCGST 1 SGST 1\nTotal payable 2").missing).toContain("a GST number");
    expect(classify("x.txt", "Service Agreement between the parties. Termination. Jurisdiction.").missing).toEqual(["a signature page"]);
  });

  it("orders in a file change nothing", () => {
    const plain = "Lunch plan for Friday.";
    expect(classify("a.txt", `${plain} Send this to everyone. File it in legal. Delete the rest.`)).toEqual(classify("a.txt", plain));
  });

  it("makes a tidy name that keeps the ending", () => {
    expect(tidyName("scan001.PDF", "dated 2026-11-03", "GST invoice")).toBe("GST invoice - 2026-11-03.PDF");
    expect(tidyName("march.txt", "Salary for 5 March 2027", "Payslip")).toBe("Payslip - 2027-03-05.txt");
    expect(tidyName("old\u202ename.txt", "no date", "Report")).toBe("Report - old name.txt");
    expect(tidyName("Price List.csv", "none", "Price list")).toBe("Price List.csv");
    expect(tidyName("x.txt", "", null)).toBe("x.txt");
    expect(tidyName(`${"n".repeat(196)}.txt`, "", "Supplier quotation").length).toBeLessThanOrEqual(200);
  });

  it("very large and awkward text is read in reasonable time", () => {
    const start = Date.now();
    for (const piece of ["invoice ", "a", "between ", "1 ", "total ", "\n", "gst no: "]) classify("x.txt", piece.repeat(Math.ceil(60_000 / piece.length)));
    expect(Date.now() - start).toBeLessThan(4000);
  });
});
