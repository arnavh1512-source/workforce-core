# ADR-0093: Can we trust this file?

**Status:** Implemented with made-up data only (2026-12-26). Code: `src/ingest/any-table.ts`, `src/ingest/clean.ts` (moved from the diagnosis domain, unchanged), the `dates` option of `src/ingest/xlsx.ts`, `src/workspace/file-check{,-pages}.ts`, `check-worker.ts`, `domains/diagnosis/src/advisor/trust.ts`, migration 0075_file_check. On ADR-0043, ADR-0048 and ADR-0063.

## Context
Code already makes sure that a figure in an answer is a right sum of its file. Nothing asked whether the file was right. Tried on made-up files like those of real companies:
- A "Total" row was added to the rows it totals: ₹78,300 became ₹1,56,600, with high confidence and no word about it.
- A bill entered twice, or two versions of one file, were counted twice in silence.
- **Real Excel dates were read as plain numbers** (45992), so no question about a month could be answered from them. Amounts worked out by an Excel formula, with many decimals, were not read as money.

## Decision
1. **One reader for the site and the agents.** The person who adds a file is told exactly what the agents will meet. No AI, no cost.
2. **Totals are left out of every figure**, and it is said which rows. A row is a total by its word (also "Ravi Total", as Excel writes subtotals, and कुल) together with its empty cells or a sum that agrees; without a word only as the last row, when its amounts are the sums. A customer called Total stays a customer. "Total assets" can still be asked for by its name.
3. **Everything else is said, never corrected:** rows exactly alike (only where rows can be told apart, so a till's list is left alone), a total that does not match its rows, amounts or dates that cannot be read with their row numbers, sheets not read, a file cut short, a file with the same rows, a scan, picture or damaged file.
4. **Where it is said:**
   - when the file is added: one with a problem opens at "Can we trust this file?"; with several files, each has its link;
   - on the file's page, and as "Look at this first" in the department's list;
   - to the agent, before it works;
   - under the answer, as **About the files**, written by code, only for files whose figures the answer cites. It also says when the newest date is over 45 days old.
5. **Confidence** of a figure is medium when its file has a problem that touches the columns it uses, and low when rows are missing or the file's own total disagrees.
6. **Excel:** a number whose style shows a day is read as that day, also in files from older Macs. The readers of the diagnosis domain read as before.
7. **What is kept:** the findings (column and sheet names, masked; never a cell), the first and last date, and keyed hashes of at most 256 rows, to find a file with the same rows. The key comes from the company's data key.

A check runs in its own thread with 20 seconds and 768 MB, two at once. It never stops an upload. Files from before, and from connected tools, are checked when their page is first opened by somebody of the department.

## Limits
- It looks at how a file is made, not at whether its figures are true.
- Only the first sheet of an Excel file is read. The others are named.
- Files with the same rows are looked for in one department, among files with the same column names. In an answer, among all the files the agent was given.
- The mark in the department's list does not count files with the same rows, nor age.
- Amounts written as "1,000.00 Dr" are not read as money by the agents; it is said.
- A file of 20 MB takes about 7 seconds longer to add.
- Not yet tried with real AI, nor with a real company's files.

## Tests
`test/unit/file-check.test.ts`, `test/db/file-check.test.ts`, `apps/test/db/workspace-files-http.test.ts`, the function table of `workspace.test.ts`.
