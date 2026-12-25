import { describe, expect, it } from "vitest";
import { toWork } from "../../domains/diagnosis/src/advisor/workspace-adapter.ts";
import { prose } from "../../src/workspace/outcome-pages.ts";

const work = (text: string, status: "delivered" | "question" = "delivered") =>
  toWork({ status, text, answer: {} as never, problems: [], rounds: 1, reviewed: [], size: "normal" }, { title: "Sales", scope: "*", files: ["orders.csv"] }) as { title: string; answer: string; nextStep: string; sections: { heading: string; text: string }[] };

describe("an answer on its way to Outcome", () => {
  it("has a short answer whether or not the short part has a heading", () => {
    expect(work("Why sales fell\n\n**Returns.** Fix sizing.\n1. Call Amazon.\n\n## Detail\n- a").answer).toBe("Returns. Fix sizing.");
    const w = work("Why sales fell\n\n## The answer\n- Returns.\n1. Call Amazon.");
    expect(w).toMatchObject({ title: "Why sales fell", answer: "Returns.", nextStep: "Call Amazon." });
    expect(w.sections).toEqual([{ heading: "The answer", text: "1. Call Amazon." }]);
    expect(work("T\n\nYes.\n\n1. Call Amazon.\n2. Rest.").sections).toEqual([{ heading: "Do first", text: "1. Call Amazon.\n2. Rest." }]);
    // One step only: it is the next step already.
    expect(work("T\n\nYes.\n\n1. Call Amazon.\n\n## Why\n- a")).toMatchObject({ nextStep: "Call Amazon.", sections: [{ heading: "Why" }] });
    expect(work("T\n\nYes.").sections).toEqual([{ heading: "Answer", text: "Yes." }]);
  });
  it("loses nothing of a long first sentence, and says a question is one", () => {
    const long = `${"word ".repeat(90)}end.`;
    const w = work(`T\n\n${long}`, "question");
    expect(w.answer.length).toBeLessThanOrEqual(310);
    expect(w.answer).toContain("all of it is below");
    expect(w.sections[0]!.text).toBe(long);
    expect(w.nextStep).toContain("Answer the question");
  });
});

describe("the words of a report on the page", () => {
  it("draws lists, numbered steps and tables, and escapes what a file could smuggle in", () => {
    const page = String(prose("First.\n- a\n- b\n1. Do <b>this</b>.\n2. Then that.\n\n| Channel | Sales |\n| Store | ₹10 |"));
    expect(page).toContain("<p>First.</p>");
    expect(page).toContain("<ul><li>a</li><li>b</li></ul>");
    expect(page).toContain("<li>Do &lt;b&gt;this&lt;/b&gt;.</li><li>Then that.</li></ol>");
    expect(page).toContain("<th>Channel</th>");
    expect(page).toContain("₹10</td>");
    expect(page).not.toContain("<b>");
  });
});
