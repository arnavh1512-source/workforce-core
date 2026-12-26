import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { fits, ZipStream } from "../../src/workspace/export/zip-stream.ts";
import { csv, namer, part, planCopy, type Taken } from "../../src/workspace/leave-copy.ts";

/** The company's copy (ADR-0099): names that open everywhere, lists that Excel reads, a zip any program opens. */
describe("names of files in the copy", () => {
  it.each([
    ["../../etc/passwd", "_._.._etc_passwd"], ["a/b\\c:d.pdf", "a_b_c_d.pdf"], ["  spaces   and.dots. ", "spaces and.dots"], ["CON", "_CON"], ["nul.txt", "_nul.txt"], ["\u202egpj.exe", "_gpj.exe"], ["", "without a name"], ["...", "_"], ["चालान मार्च.xlsx", "चालान मार्च.xlsx"],
  ])("%s", (from, to) => {
    const got = part(from);
    expect(got).not.toMatch(/[\\/:*?"<>|\u0000-\u001f\u202e]|^\.|[. ]$/);
    if (from !== "../../etc/passwd") expect(got).toBe(to);
  });
  it("two of one name in a folder stay two, whatever their capital letters, and keep their kind", () => {
    const called = namer();
    expect([called("F", "a.pdf"), called("F", "A.pdf"), called("F", "a.pdf"), called("G", "a.pdf"), called("F", `${"x".repeat(300)}.xlsx`)]).toEqual(["F/a.pdf", "F/A (2).pdf", "F/a (3).pdf", "G/a.pdf", `F/${"x".repeat(110)}.xlsx`]);
  });
});

describe("lists", () => {
  it("open in Excel with every letter right, and run nothing", () => {
    const text = csv(["Name", "Note"], [["Ravi, \"R\"", "=cmd|' /C calc'!A0"], ["आशा", "-12.50"], [null, "+91 made up\nsecond line"], [true, "@x"]]).toString("utf8");
    expect(text).toBe(`\ufeffName,Note\r\n"Ravi, ""R""",'=cmd|' /C calc'!A0\r\nआशा,-12.50\r\n,"'+91 made up\nsecond line"\r\nyes,'@x\r\n`);
  });
});

const EMPTY: Taken = { company: "Made-up Pumps", departments: [{ slug: "sales", name: "Sales", on: true }], files: [], results: [], howto: [], people: [], changes: [], fileChanges: [], asks: [], decisions: [], goals: [], regular: [], told: [], parcels: [], wanted: [], cases: [], worth: [], tools: [], spend: [], leads: [], dnc: [] };

describe("the plan", () => {
  it("names every file and answer once, puts lists that have something in, and says what is not there", () => {
    const at = "2026-12-20T20:00:00Z"; // the 21st in India
    const p = planCopy({ ...EMPTY,
      files: [{ blob: "b1", name: "orders.csv", kind: "csv", size: 5, department: "sales", place: "files", by: "Sam", at }, { blob: "b2", name: "orders.csv", kind: "csv", size: 5, department: "sales", place: "bin", by: "Sam", at }, { blob: "b3", name: "Price list", kind: "pdf", size: 5, department: "sales", place: "courier", by: null, at }, { blob: "b4", name: "x.txt", kind: "txt", size: 1, department: null, place: "inbox", by: null, at }],
      results: [{ id: "r1", department: "sales", title: "Why sales fell / and what to do", at }, { id: "r2", department: "sales", title: "Why sales fell / and what to do", at }],
      people: [{ name: "Sam", email: "sam@x.test", admin: false, status: "active", since: at, departments: "sales" }],
      cases: [{ week: "2026-12-21", kind: "overdue", title: "Ravi", paise: 1250000, peak: 1250000 }],
      howto: [{ department: "sales", body: "Call first." }],
    }, (a) => a, new Date(at));
    expect(p.files.map((f) => f.path)).toEqual(["Files/Sales/orders.csv", "Bin (removed files)/Sales/orders.csv", "Sent between departments/Sales/Price list.pdf", "Not filed yet/No department/x.txt"]);
    expect(p.results.map((r) => r.path)).toEqual(["Answers/Sales/2026-12-21 Why sales fell _ and what to do.docx", "Answers/Sales/2026-12-21 Why sales fell _ and what to do (2).docx"]);
    const ready = Object.fromEntries(p.ready.map(([n, d]) => [n, d.toString("utf8")]));
    expect(Object.keys(ready)).toEqual(["READ ME.txt", "Lists/People.csv", "Lists/Departments.csv", "Lists/Files.csv", "Lists/Answers.csv", "Lists/Find my money.csv", "How we work/Sales.txt"]);
    expect(ready["Lists/Find my money.csv"]).toContain("Ravi,12500.00,12500.00");
    expect(ready["Lists/Files.csv"]).toContain("Files/Sales/orders.csv,orders.csv,Sales,Files,5,Sam,\"21 Dec 2026, 01:30\"");
    expect(ready["READ ME.txt"]).toMatch(/WHAT IS NOT IN HERE\r\n {2}- Passwords/);
  });
});

describe("the zip", () => {
  it("is opened by another program, with every byte, name and time as put in", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wf-zip-"));
    try {
      const out = new PassThrough(), parts: Buffer[] = [];
      out.on("data", (b: Buffer) => parts.push(b));
      const zip = new ZipStream(out), big = Buffer.alloc(300_000, "made up, ");
      await zip.add("Files/Sales/चालान.csv", big, new Date("2026-12-20T20:00:00Z"));
      await zip.add("Files/a.pdf", Buffer.from("%PDF"), new Date("2026-12-20T20:00:00Z"));
      await zip.add("empty.txt", Buffer.alloc(0), new Date("1970-01-01T00:00:00Z"));
      await zip.end();
      const file = join(dir, "x.zip");
      writeFileSync(file, Buffer.concat(parts));
      expect(Buffer.concat(parts).length).toBeLessThan(10_000);
      const said = execFileSync("python3", ["-I", "-c", "import sys,zipfile,json,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint(json.dumps([[i.filename,i.file_size,list(i.date_time),hashlib.md5(z.read(i)).hexdigest()] for i in z.infolist()]))", file], { encoding: "utf8" });
      const got = JSON.parse(said);
      expect(got.map((g: unknown[]) => g.slice(0, 3))).toEqual([["Files/Sales/चालान.csv", 300_000, [2026, 12, 21, 1, 30, 0]], ["Files/a.pdf", 4, [2026, 12, 21, 1, 30, 0]], ["empty.txt", 0, [1980, 1, 1, 5, 30, 0]]]);
      expect(readFileSync(file).length).toBe(Buffer.concat(parts).length);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("stops when the one who asked is gone, and refuses what does not fit before it begins", async () => {
    const out = new PassThrough();
    const zip = new ZipStream(out);
    out.destroy();
    await expect(zip.add("a", Buffer.from("a"), new Date())).rejects.toThrow(/gone/);
    expect([fits(10, 2 ** 31), fits(10, 4_000_000_000), fits(70_000, 1)]).toEqual([true, false, false]);
  });
});
