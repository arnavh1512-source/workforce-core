# ADR-0092: the whole goal, a stricter exam, checked downloads

Date: 2026-12-26. Status: built, tried with a fake model and made-up data only; **nothing was run on real AI**. Code: migration 0073_whole_goal, `apps/bench/exam.ts`, `evals/company/cases.ts`, `src/workspace/export/check.ts`. Decision 64 of the product plan. Changes ADR-0063, ADR-0055 and one limit of ADR-0073.

## Context
From the study guide of agent videos, three things that cost no AI: an agent saw only the first 1,200 characters of a goal; one run a question is no pass rate, and no question had "I don't know" as its right answer; a downloaded file was never looked at before it was given out.

## What
1. **The whole goal.** A goal is up to 2,000 characters and a request holds 2,000 with the task in it, so both do not fit. The request stays as it was, which is what people see. For a longer goal the runner gets the words of its own job's goal (`wf.wr_goal_words`) and gives them to the agent as `company-goal.txt`, read with `read_document` as any document: text, not orders. A department gets its own task only.
2. **The exam.** `pnpm agent:exam --k N` (1 to 5) runs each question N times: it passes only if every run does, and the unstable ones are listed. The estimate counts every run; with N above 1 and real AI, nothing starts if it does not fit under what is left of the session limit. The meter's limit on each call is unchanged. Twelve new cases are answered rightly by saying something is missing, asking back or declining, and three hold the mistakes a person found. Each case has a department: no department is allowed a run with a wrong figure.
3. **Downloads.** The file is read back and compared with what was put in: Excel cell by cell, Word paragraph by paragraph, PDF in the order written without spaces (its lines are wrapped). If it differs, no file is given, the person gets a plain sentence and the log says where. A number with more than fifteen figures is now text in Excel, which would have changed it.

Measured on a made-up result with a list of 10,000 rows: reading back took under 0.1 s for each kind of file.

## Limits
- The judge of "missing" and "declined" looks for ways of saying it. An answer that says so and invents something beside it can pass where the product's own figure check does not catch it; read the answers.
- The estimate is from the usual run of an agent, not a ceiling.
- A PDF is not rendered: its text is compared, not where it stands on the page, and a space lost inside a line would not be seen.
- The Excel of AI money (ADR-0059) is not checked.
