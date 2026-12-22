import { describe, expect, it } from "vitest";
import { checkImage, fileKind, KindRefused } from "../../src/workspace/file-kind.ts";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
const PDF = Buffer.from("%PDF-1.7\n%made up");
const ZIP = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 6, 0]);
const TEXT = Buffer.from("name,amount\r\nAsha,₹1,00,000\n\ttab", "utf8");

describe("the kind of a file, from its content and its name together", () => {
  it("accepts the listed kinds", () => {
    for (const [name, data, kind] of [
      ["a.pdf", PDF, "pdf"], ["a.DOCX", ZIP, "docx"], ["a.xlsx", ZIP, "xlsx"], ["a.csv", TEXT, "csv"], ["a.txt", TEXT, "txt"],
      ["a.md", TEXT, "md"], ["a.png", PNG, "png"], ["a.jpg", JPG, "jpg"], ["a.jpeg", JPG, "jpg"], ["<b>.txt", Buffer.from("<script>alert(1)</script>"), "txt"],
    ] as const) expect(fileKind(name, data), name).toBe(kind);
  });

  it("refuses a name whose ending does not match what is inside", () => {
    for (const [name, data] of [
      ["a.pdf", TEXT], ["a.pdf", PNG], ["a.png", JPG], ["a.jpg", PNG], ["a.docx", PDF], ["a.xlsx", TEXT], ["a.txt", PDF], ["a.csv", ZIP],
      ["a.md", PNG], ["a.txt", Buffer.from([0x68, 0, 0x69])], ["a.txt", Buffer.from([0xff, 0xfe, 0x68, 0])], ["a.csv", Buffer.from([0x63, 0x61, 0x66, 0xe9])], ["a.txt", Buffer.from("a\x1b[2J")],
    ] as const) expect(() => fileKind(name, data), name).toThrow(KindRefused);
  });

  it("refuses other endings, no ending and an empty file, saying why", () => {
    for (const name of ["a.exe", "a.html", "a.svg", "a.zip", "a", "pdf", "a.pdf.exe"]) expect(() => fileKind(name, TEXT), name).toThrow(/pdf, docx, xlsx, csv, txt, md, png or jpg/);
    expect(() => fileKind("a.txt", Buffer.alloc(0))).toThrow(/empty/);
    expect(() => fileKind("a.pdf", TEXT)).toThrow(/does not look like/);
  });

  it("an image is shown only when its own first bytes say so", () => {
    expect(checkImage("png", PNG)).toBe("image/png");
    expect(checkImage("jpg", JPG)).toBe("image/jpeg");
    expect(checkImage("png", JPG)).toBeNull();
    expect(checkImage("jpg", Buffer.from("<svg>"))).toBeNull();
    expect(checkImage("pdf", PDF)).toBeNull();
  });
});
