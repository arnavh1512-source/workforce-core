import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../../../src/tools/types.ts";
import { fakeSheetsReader, type Upload } from "../../src/ingest/readers.ts";
import { ingestTools, type IngestToolOutput } from "../../src/ingest/tools.ts";

const ctx = (projectId: string): ToolContext => ({
  identity: Object.freeze({ agentId: "a", projectId, objectiveId: "o", taskId: "t", grantedPermissions: new Set(["files:read"]), quarantined: false }),
  signal: new AbortController().signal,
});
const fixture = (name: string): Upload => ({ fileName: name, data: readFileSync(new URL(`../../fixtures/synthetic/${name}`, import.meta.url)) });
const big: Upload = { fileName: "big.csv", data: Buffer.from(["Date,Description,Amount", ...Array.from({ length: 200 }, (_, i) => `2026-11-01,row ${i},${i % 2 ? "bad" : "5"}`)].join("\n")) };
const store: Record<string, Upload> = { "mine/big": big, "mine/pdf": fixture("supplier-invoice.pdf"), "mine/tally": fixture("shop-tally.csv"), "mine/pay": fixture("cafe-settlements.csv"), "mine/rev": fixture("cafe-reviews.json"), "mine/pos": fixture("cafe-pos-petpooja.csv"), "mine/apt": fixture("hotel-appointments.csv"), "mine/xlsx": fixture("shop-items.xlsx"), "theirs/secret": big };
const asked: string[] = [];
const tools = ingestTools({
  uploads: { get: async (p, id) => { asked.push(p); return store[`${p}/${id}`] ?? null; } },
  sheets: fakeSheetsReader({ "synthetic-sheet/Sales!A1:C": [["Date", "Note", "Amount"], ["2026-11-01", "a", "10"]] }),
});
const tool = (name: string) => tools.find((t) => t.name === name)!;
type Full = Exclude<IngestToolOutput, { refused: string }>;
const run = async (name: string, input: Record<string, unknown>, project = "mine") => (await tool(name).execute(input, ctx(project))) as Full;

describe("ingest tools", () => {
  it("are nine read-only, untrusted file tools", () => {
    expect(tools.map((t) => t.name).sort()).toEqual(["read_accounting_export", "read_appointments", "read_bank_statement", "read_payment_settlements", "read_pdf_invoice", "read_pos_export", "read_reviews", "read_sheets", "read_spreadsheet"]);
    for (const t of tools) {
      expect(t).toMatchObject({ sideEffects: "none", intent: "read", outputTrust: "untrusted", requiredPermissions: ["files:read"], idempotency: "not_applicable" });
      expect(t.timeoutMs).toBeGreaterThan(0);
    }
  });
  it("input is strict: no project, no unknown keys", () => {
    const s = tool("read_bank_statement").inputSchema;
    expect(s.safeParse({ uploadId: "big" }).success).toBe(true);
    expect(s.safeParse({ uploadId: "big", projectId: "theirs" }).success).toBe(false);
    expect(s.safeParse({ uploadId: "../theirs/secret" }).success).toBe(false);
    expect(tool("read_accounting_export").inputSchema.safeParse({ uploadId: "big", preset: "other" }).success).toBe(false);
    expect(tool("read_sheets").inputSchema.safeParse({ spreadsheetId: "synthetic-sheet", range: "A1:C", as: "items", uploadId: "x" }).success).toBe(false);
  });
  it("the project comes only from the task's identity", async () => {
    asked.length = 0;
    expect(await run("read_bank_statement", { uploadId: "secret" })).toEqual({ refused: "no upload with that id in this project" });
    expect(asked).toEqual(["mine"]);
    expect((await run("read_bank_statement", { uploadId: "secret" }, "theirs")).counts.records).toBe(100);
  });
  it("returns counts, at most 50 errors and 20 sample records", async () => {
    const r = await run("read_bank_statement", { uploadId: "big" });
    expect(r.counts).toEqual({ records: 100, byType: { transaction: 100 }, errors: 100 });
    expect(r.errors).toHaveLength(50);
    expect(r.sample).toHaveLength(20);
    expect(r).not.toHaveProperty("records");
  });
  it("each tool reaches its reader", async () => {
    const got = {
      sheet: await run("read_spreadsheet", { uploadId: "xlsx", as: "items" }), pdf: await run("read_pdf_invoice", { uploadId: "pdf", direction: "sale" }), books: await run("read_accounting_export", { uploadId: "tally", preset: "tally" }),
      pay: await run("read_payment_settlements", { uploadId: "pay" }), rev: await run("read_reviews", { uploadId: "rev" }), pos: await run("read_pos_export", { uploadId: "pos" }), apt: await run("read_appointments", { uploadId: "apt" }),
      sheets: await run("read_sheets", { spreadsheetId: "synthetic-sheet", range: "Sales!A1:C", as: "transactions" }),
    };
    expect(Object.fromEntries(Object.entries(got).map(([k, r]) => [k, r.counts.byType]))).toEqual({ sheet: { item: 4 }, pdf: { invoice: 1 }, books: { invoice: 2 }, pay: { transaction: 5 }, rev: { review: 2 }, pos: { item: 4 }, apt: { appointment: 4 }, sheets: { transaction: 1 } });
    expect(got.pdf.sample[0]!.data).toMatchObject({ direction: "sale" });
  });
});
