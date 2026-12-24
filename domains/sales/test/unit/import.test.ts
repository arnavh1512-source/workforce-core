import { describe, expect, it } from "vitest";
import { ownerLeadsCsv } from "../../src/fakes.ts";
import { categoryOf, previewLeads, readLeads } from "../../src/import.ts";

describe("the owner's lead CSV (Sales batch 2, shared forgiving importer)", () => {
  it("finds the header after title lines and suggests a mapping; nothing is read yet", () => {
    const p = previewLeads(ownerLeadsCsv());
    expect(p).toMatchObject({ headerRow: 2, headers: ["Business Name", "Type", "City", "Mobile No", "Email ID", "Web Site", "Notes"] });
    expect((p as { suggested: string[] }).suggested).toEqual(["name", "category", "city", "phone", "email", "website", "ignore"]);
    expect(previewLeads("a,b\n1,2\n")).toMatchObject({ error: expect.stringMatching(/header/) });
  });

  it("reads good rows with file and row; bad rows are reported by row and skipped; the default city fills a gap", () => {
    const p = previewLeads(ownerLeadsCsv()) as { suggested: Array<"name" | "ignore"> };
    const r = readLeads(ownerLeadsCsv(), "leads-owner.csv", p.suggested, { defaultCity: "Ahmedabad" });
    expect(r.records.map((x) => [x.name, x.category, x.city, x.source.row])).toEqual([
      ["Smile Dental Care", "dental_clinic", "Ahmedabad", 4],
      ["Shah Physio Centre", "clinic", "Ahmedabad", 5],
      ["Patel Guest House, Old City", "hotel", "Ahmedabad", 8],
      ["Chai Time Cafe", "cafe", "Ahmedabad", 9],
    ]);
    expect(r.errors).toEqual([
      { file: "leads-owner.csv", row: 6, column: "name", problem: "the business name is empty" },
      { file: "leads-owner.csv", row: 7, column: "phone", problem: "is not a phone number" },
    ]);
    expect(r.records[0]).toMatchObject({ phone: "+919000010001", website: "smiledental-ahd.in" });
    expect(r.records[2]).toMatchObject({ phone: "+917940001008", email: "stay@patelgh.example.in", website: "patelgh.example.in" });
    expect(r.rowsRead).toBe(6);
  });

  it("without a default city, a row with no city is an error; a row cap truncates", () => {
    const p = previewLeads(ownerLeadsCsv()) as { suggested: Array<"name" | "ignore"> };
    const r = readLeads(ownerLeadsCsv(), "f.csv", p.suggested);
    expect(r.errors.find((e) => e.row === 5)).toMatchObject({ column: "city" });
    const capped = readLeads(ownerLeadsCsv(), "f.csv", p.suggested, { defaultCity: "Ahmedabad", rowCap: 2 });
    expect(capped).toMatchObject({ rowsRead: 2, truncated: true });
    expect(() => readLeads(ownerLeadsCsv(), "f.csv", ["ignore", "ignore"])).toThrow(/business name/);
  });

  it("categories from free text", () => {
    expect(["Dental clinic", "Dentist", "Eye hospital", "Coffee shop", "Thali restaurant", "Boutique hotel", "Guest house", "Salon"].map(categoryOf)).toEqual(["dental_clinic", "dental_clinic", "clinic", "cafe", "restaurant", "hotel", "hotel", "other"]);
  });
});
