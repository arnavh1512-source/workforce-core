import { describe, expect, it } from "vitest";
import { readFile } from "../../src/workspace-adapter.ts";

/** Finance gets files without being told what they are (ADR-0057): the reader that understands the most of a file is taken. */
const file = (name: string, text: string) => ({ name, kind: "csv", data: Buffer.from(text) }) as Parameters<typeof readFile>[0];

describe("what kind of file it is", () => {
  it("a bank statement with one amount column is a bank statement, and keeps its narration", () => {
    const r = readFile(file("bank.csv", "Date,Narration,Amount\n2026-11-02,Rent November,-40000\n2026-11-03,UPI from a customer,1200\n"))!;
    expect(r.tool).toBe("read_bank_statement");
    expect(r.records.map((x) => (x.data as { description: string }).description)).toEqual(["Rent November", "UPI from a customer"]);
  });
  it("a payment gateway's settlement file stays one", () => {
    const r = readFile(file("razorpay.csv", "Date,Payment ID,Amount,Fee,Tax,Net,Method,Status\n2026-11-02,pay_made_up_1,1000,20,3.60,976.40,upi,captured\n"))!;
    expect(r.tool).toBe("read_payment_settlements");
  });
});
