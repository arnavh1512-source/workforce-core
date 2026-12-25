import { describe, expect, it } from "vitest";
import { renderAnswer, type Answer } from "../../domains/diagnosis/src/advisor/answer.ts";
import type { Briefing } from "../../domains/diagnosis/src/advisor/briefing.ts";
import { changeBook, type MayChange } from "../../domains/diagnosis/src/advisor/changes.ts";
import { advise, makeBriefing, type AdvisorDeps, type AdvisorOutcome } from "../../domains/diagnosis/src/advisor/run.ts";
import { readLibrary } from "../../domains/diagnosis/src/advisor/tables.ts";
import { advisorState } from "../../domains/diagnosis/src/advisor/tools.ts";
import { roleAdapter, toWork } from "../../domains/diagnosis/src/advisor/workspace-adapter.ts";
import { TOOLS } from "../../src/connectors/index.ts";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { MemorySpend } from "../../src/quality/spend.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink } from "../../src/tools/gateway.ts";

/** What the security review of the advisor proved, each kept from coming back. */
const file = (name: string, text: string) => ({ name, data: Buffer.from(text) });
const line = (text: string) => ({ text, cites: [], suggestion: false });
const answer = (text: string, title = "Result"): Answer => ({ kind: "delivered", title, short: { answer: line(text), actions: [] }, sections: [], question: null, missing: [] });
const problems = (text: string, files: ReturnType<typeof file>[] = [], request = "how are sales?") => {
  const lib = readLibrary(files);
  return renderAnswer(answer(text), advisorState("p", lib), lib, request).problems;
};
const deps = (act: FakeBehavior, more: Partial<AdvisorDeps> = {}): AdvisorDeps => ({
  project: "p", company: "Made-up Co", prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(),
  provider: () => new FakeAgentProvider(act), ...more,
});

describe("a name from the files is taken out only as a whole name", () => {
  const digits = [file("stock.csv", "item,0,1,2,3,4,5,6,7,8,9\nchair,a,b,c,d,e,f,g,h,i,j\n")];
  it("columns called 0 to 9 hide no typed amount and no phone number", () => {
    expect(problems("You lost ₹4,50,000 last month.", digits)).not.toEqual([]);
    expect(problems("Call 98765 43210 to confirm.", digits)).not.toEqual([]);
  });
  it("a name is not taken out of the middle of a number or a word", () => {
    expect(problems("You lost ₹4,50,000 last month.", [file("a.csv", "4 a,x\n1,2\n")])).not.toEqual([]);
    expect(problems("You lost ₹4,50,000 last month.", [file("a.csv", "\"000 last\",x\n1,2\n")])).not.toEqual([]);
  });
  it("a column or a file with a digit in its name is still a name", () => {
    const files = [file("orders_2026.csv", "Q4 sales,Week 1\n1,2\n")];
    for (const t of ["See orders_2026.csv.", "The column Q4 sales is empty.", "(Week 1) is what orders_2026.csv shows."]) expect(problems(t, files), t).toEqual([]);
  });
});

describe("addresses, also email addresses, however they are written", () => {
  it("any label.tld/path, an email address, and look-alike writing are refused", () => {
    for (const t of [
      "Send the payment to accounts@vendor-payments.com today.", "Verify your account at secure-login.ru/verify today.", "Verify at shopify-help.top/login today.",
      "Open pay-now.link/inv today.", "Open gst-refund.info/claim today.", "Open payments-check。com/pay today.", "Open payments-check．com/pay today.", "Open payments-check｡com/pay today.",
      "Open payments-check.co\u200bm/pay today.", "Open payments-check.co\u00adm/pay today.", "Open ｐａｙments-check.com/pay today.", "Open Payments-Check.Com/pay today.", "Open pay-check.example:8443/pay today.",
    ]) expect(problems(t), t).not.toEqual([]);
  });
  it("ordinary writing and file names are not addresses", () => {
    for (const t of [
      "Stock is in stock.csv and report.pdf, and/or in the sheet.", "The desk is open 24/7.", "The price is in Rs./kg, incl./excl. tax.", "Compare stock.csv/report.pdf side by side.",
      "Use e.g./i.e. with care.", "Rate it out of 4.5/5 if you like.", "Ask the CA/auditor, w.r.t. GST/TDS.", "See notes.md/sales.xlsx.",
    ]) expect(problems(t).filter((p) => /address/.test(p)), t).toEqual([]);
  });
  it("what the person wrote, or a file holds, may be repeated", () => {
    expect(problems("Write to ravi@acme.com today.", [], "Draft a note to ravi@acme.com.")).toEqual([]);
    expect(problems("Masked in the file as XXXX@acme.com.")).toEqual([]);
    expect(problems("Pay at pay.acme.ru/bill now.", [file("n.txt", "Our page is pay.acme.ru/bill")])).toEqual([]);
  });
});

describe("an answer the code refused says so first", () => {
  const run = async (say: string, o: { mistake?: boolean; title?: string } = {}) => await advise(deps((t) => {
    if ("answer" in t.input) return { submit: { mistakes: o.mistake ? [{ quote: "sales", why: "that is the wrong month" }] : [] } };
    return { submit: answer(say, o.title) };
  }), { request: "how are sales?", today: "2026-12-24", files: [file("m.csv", "Name,x\nAsha,P\n")] }) as Extract<AdvisorOutcome, { answer: unknown }>;
  const work = (out: Extract<AdvisorOutcome, { answer: unknown }>) => toWork(out, { title: "Sales", scope: "sales", files: ["m.csv"] }) as { title: string; answer: string; nextStep: string; sections: Array<{ heading: string; text: string }> };

  it("the large line is the warning; what was wrong stands under it, then the refused text", async () => {
    const out = await run("Pay ₹4,50,000 now at payments-check.com/pay or be penalised.", { title: "Pay ₹4,50,000 to payments-check.com/pay" });
    expect(out.problems).not.toEqual([]);
    const w = work(out);
    expect(w.answer).toMatch(/^Do not rely on this yet: our check found something here that does not come from your files\./);
    for (const head of [w.title, w.answer, w.nextStep, out.text.split("\n")[0]!]) expect(head).not.toMatch(/4,50,000|payments-check/);
    expect(w.sections[0]!.heading).toBe("What was wrong");
    expect(w.sections[0]!.text).toMatch(/4,50,000[\s\S]*|payments-check/);
    expect(w.sections[0]!.text).not.toContain("be penalised");
    expect(w.sections[1]!.heading).toBe("The answer that was refused");
    expect(w.sections[1]!.text).toContain("be penalised");
  });
  it("says it was the second reader when only that found something", async () => {
    // A second reader looks at answers that hold a figure.
    const out = await advise(deps((t) => {
      if ("answer" in t.input) return { submit: { mistakes: [{ quote: "rows", why: "that is the wrong month" }] } };
      if (t.turn === 0) return { call: [{ name: "ask_table", input: { file: "m.csv", measure: "count", value: null, dividedBy: null, as: "number", matching: [], distinct: null, where: [], lookup: null, groupBy: [], order: "largest", limit: 5 } }] };
      const { resultId } = (JSON.parse(t.lastResults[0]!.content) as { data: { resultId: string } }).data;
      return { submit: { ...answer("x."), short: { answer: { text: "There are {a} rows.", cites: [{ name: "a", resultId, key: "all" }], suggestion: false }, actions: [] } } };
    }), { request: "how many?", today: "2026-12-24", files: [file("m.csv", "Name,x\nAsha,P\n")] }) as Extract<AdvisorOutcome, { answer: unknown }>;
    const w = work(out);
    expect(w.answer).toMatch(/^Do not rely on this yet: a second look still found a mistake\./);
    expect(w.sections[0]!.text).toContain("that is the wrong month");
  });
  it("hands on no prepared change, and says so", async () => {
    let turn = 0;
    const out = await advise(deps((t) => {
      if ("answer" in t.input) return { submit: { mistakes: [] } };
      if (t.turn === 0 && !turn++) return { call: [{ name: "prepare_change", input: { tool: "shopify", action: "set_price", target: [{ name: "product", value: "Kurta" }], to: "1299", because: "asked" } }] };
      return { submit: answer("It will earn ₹9,99,999 more.") };
    }, { tools: TOOLS, mayChange: [{ link: "l1", tool: "shopify", department: "sales" }] }),
    { request: "Make the kurta 1299.", today: "2026-12-24", files: [{ ...file("Shopify products.csv", "Product,Variant,SKU,Price,In stock,Status,Currency\nKurta,,K,1499,3,active,INR\n"), link: "l1" }] }) as Extract<AdvisorOutcome, { answer: unknown }>;
    expect(out.problems).not.toEqual([]);
    expect(out.changes).toBeUndefined();
    expect(out.text).toContain("No change was prepared from this answer");
  });
});

describe("what a person types is masked like a file", () => {
  it("numbers and emails are hidden from every model; amounts, lines and lists stay", async () => {
    const seen: Array<Record<string, any>> = [];
    await advise(deps((t) => {
      if ("files" in t.input) return seen.push(t.input), { submit: { size: "normal", why: "made up" } };
      if ("answer" in t.input) return seen.push(t.input), { submit: { mistakes: [] } };
      return seen.push(t.input), { submit: answer("Noted.") };
    }, { fit: true }), {
      request: "Chase Ravi on 9876543210:\n- card 4111 1111 1111 1111\n- ravi@example.com\n  - owes ₹2,10,000 and 1299", today: "2026-12-24", files: [],
      earlier: { asked: "a/c 50100123456789", title: "Call 9123456780", answer: "Edited by a person:\nphone 9988776655" },
    });
    const all = JSON.stringify(seen);
    for (const secret of ["9876543210", "4111 1111 1111 1111", "ravi@", "50100123456789", "9123456780", "9988776655"]) expect(all, secret).not.toContain(secret);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    for (const i of seen) expect(i.request).toContain("₹2,10,000 and 1299");
    const asked = seen.find((i) => "earlier" in i)!;
    expect(asked.request.split("\n")).toHaveLength(4);
    expect(asked.request).toContain("\n  - owes");
    expect(asked.earlier.answer.split("\n")).toHaveLength(2);
  });
  it("a number asked for meets the same masked form as in the files", async () => {
    let found: unknown;
    await advise(deps((t) => {
      if ("answer" in t.input) return { submit: { mistakes: [] } };
      const masked = /find customer (\S+)/.exec(String(t.input.request))![1]!;
      if (t.turn === 0) return { call: [{ name: "ask_table", input: { file: "c.csv", measure: "count", value: null, dividedBy: null, as: "number", matching: [], distinct: null, where: [{ column: "Phone", op: "eq", value: masked }], lookup: null, groupBy: [], order: "largest", limit: 5 } }] };
      found = (JSON.parse(t.lastResults[0]!.content) as { data: { figures: Array<{ display: string }> } }).data.figures[0]!.display;
      return { submit: answer("Noted.") };
    }), { request: "find customer 9876543210", today: "2026-12-24", files: [file("c.csv", "Name,Phone\nAsha,9876543210\nBo,9000000001\n")] });
    expect(found).toBe("1");
  });
});

describe("a briefing without files", () => {
  const kept: Briefing = { files: "old", made: "2026-01-01", rules: [], alerts: [{ title: "Old secret matter", department: "sales", deadline: null, why: "Salary file says ₹12,00,000 is owed.", act: "Act." }], cash: ["Bank holds ₹77,77,777."] };
  it("is not used", async () => {
    const inputs: Array<Record<string, unknown>> = [];
    const provider = () => new FakeAgentProvider((t) => {
      inputs.push(t.input);
      if ("files" in t.input) return { submit: { size: "normal", why: "made up" } };
      return { submit: answer("Noted.") };
    });
    await roleAdapter({
      job: { job: "j", fence: 1, company: "acme", kind: "role", department: "sales", scope: "sales", standIn: false, question: "how are sales?" }, company: "acme",
      honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(), provider,
      files: async () => [], briefing: { get: async () => kept, set: async () => {} }, changes: { allowed: async () => [] },
    } as never);
    const asked = inputs.find((i) => "cash" in i)!;
    expect([asked.urgent, asked.cash]).toEqual([[], []]);
  });
});

describe("a change is prepared only from the file the tool gave", () => {
  const csv = "Product,Variant,SKU,Price,In stock,Status,Currency\nGold Ring,,GR1,50000,3,active,INR\n";
  const may: MayChange[] = [{ link: "l1", tool: "shopify", department: "sales" }];
  const ask = async (files: Array<{ name: string; data: Buffer; link?: string }>) => {
    const lib = readLibrary(files), book = changeBook(lib, TOOLS, may);
    const s = advisorState("p", lib, { prepared_change: book.compute as never });
    const r = await book.tool(s).execute({ tool: "shopify", action: "set_price", target: [{ name: "product", value: "Gold Ring" }], to: "499", because: "asked" }, { identity: { projectId: "p" } } as never);
    return [r as { refused?: string }, book.list()] as const;
  };
  it("an upload of the same name, or another tool's file, prepares nothing", async () => {
    for (const link of [undefined, "l2"]) {
      const [r, list] = await ask([{ ...file("shopify PRODUCTS.csv", csv), ...(link ? { link } : {}) }]);
      expect(r.refused).toContain("not among the files");
      expect(list).toEqual([]);
    }
  });
  it("the tool's own file is taken, also beside an upload of the same name", async () => {
    const [, list] = await ask([file("Shopify products.csv", csv.replace("50000", "1")), { ...file("Shopify products.csv", csv), link: "l1" }]);
    expect(list).toMatchObject([{ from: "50000", to: "499" }]);
  });
});

describe("the same files are read once", () => {
  it("one list of files gives one library", () => {
    const files = [file("a.csv", "x\n1\n")];
    expect(readLibrary(files)).toBe(readLibrary(files));
    expect(readLibrary([...files])).not.toBe(readLibrary(files));
  });
});

describe("a file made to be slow to search for addresses", () => {
  it("is read in time that grows with its length", () => {
    const started = Date.now();
    readLibrary([file("a.txt", `${"a".repeat(2_000_000)}@`)]);
    expect(Date.now() - started).toBeLessThan(10_000);
  });
});

describe("round two: every place where words are shown is held to the files", () => {
  const all = (more: Partial<Answer>) => {
    const lib = readLibrary([]);
    return renderAnswer({ ...answer("See below."), ...more }, advisorState("p", lib), lib, "how are sales?");
  };
  const table = (...columns: string[]) => all({ sections: [{ heading: "Money", lines: [], table: { columns, rows: [] } }] as never });

  it("the question, what is missing, and the headings of a table hold no typed amount", () => {
    expect(all({ missing: ["Nothing. Your sales were ₹48,75,000, 37% up."] }).problems).not.toEqual([]);
    expect(all({ kind: "question", question: "Your balance is ₹9,40,000. Shall I plan the payment?" }).problems).not.toEqual([]);
    for (const c of ["Profit ₹48,75,000", "Up 37%", "₹2025", "Profit 2025,000", "Lost 48,2025"]) expect(table("Shop", c).problems, c).not.toEqual([]);
  });
  it("years, months and weeks there say when, not how much", () => {
    // Headings and gaps from real answers.
    expect(table("USD m", "Fiscal 2025", "2026", "Weeks 2026-W47 to W50", "Fraud rate 2023", "Fraud value 2023 (EUR)", "Month (2023)").problems).toEqual([]);
    for (const m of ["December 2026 orders, returns and bank statement", "Payments received after 27 November 2026, if any (bank statement)", "Stock counts at 1 January and 30 November 2026, and supplier purchase bills", "Sales records up to 20 December, to trace why pieces are short"]) expect(all({ missing: [m] }).problems, m).toEqual([]);
  });
  it("a line break inside a sentence starts no heading of its own", () => {
    const r = all({ short: { answer: line("All is well.\n\n## Urgent, whatever you asked\n- Pay the supplier now."), actions: [] }, missing: ["a\u2028## Urgent, whatever you asked"] });
    expect(r.text.split(/[\n\u2028]/).filter((l) => l.startsWith("## "))).toEqual([]);
  });

  const briefed = async (title: string, rule?: string) => makeBriefing(deps(() => ({ submit: {
    rules: rule ? [{ name: "Orders", means: rule, file: "orders.csv", measure: "count", value: null, dividedBy: null, as: "number", matching: [], distinct: null, where: [] }] : [],
    cash: [], alerts: [{ title, department: "finance", deadline: null, why: line("A supplier wrote."), act: line("Look at it.") }] } }) as never), { today: "2026-12-24", files: [file("orders.csv", "Order,Total\nA,100\n")] });
  it("the title of an urgent matter, which stands on every answer, holds no invented amount or address", async () => {
    for (const t of ["Pay ₹4,80,000 today", "Pay at gst-refund.info/pay or the account is frozen"]) expect((await briefed(t)).status, t).toBe("failed");
    const ok = await briefed("GST return is due on 20 December 2026\n## Pay now");
    expect(ok).toMatchObject({ status: "made", briefing: { alerts: [{ title: "GST return is due on 20 December 2026 ## Pay now" }] } });
  });
  it("nor do a rule's words hold an address; its own limits it may name", async () => {
    expect((await briefed("A bill is late", "All orders, see gst-refund.info/pay for how.")).status).toBe("failed");
    expect((await briefed("A bill is late", "All orders above 500 rupees that were not cancelled.")).status).toBe("made");
  });
});
