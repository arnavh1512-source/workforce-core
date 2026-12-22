# ADR-0036: The business diagnosis domain

**Status:** Accepted. Built with scripted fakes and synthetic files only (batches 0 to 9). No real file, client or model has been used.

## Context
Any small business (clinic, cafe, hotel, shop) should be able to hand in its own files and get a diagnosis: what is seen, what is uncertain, what to check, what to try. The result is advice with evidence, never an action.

## Decision
1. **Domain boundary.** `domains/diagnosis` imports the engine only. The boundary test covers it by name.
2. **Shared ingest is reused, not extracted again.** `src/ingest` (ADR-0035) already holds the CSV, amount, date, phone, mapping and row-report code; Shopify BI is unchanged. This ADR adds four readers there, because they know nothing about any domain:
   - `zip.ts` and `xlsx.ts`: values only. Formulas are never evaluated. Limits stop zip bombs. Row numbers are the spreadsheet's own.
   - `pdf.ts`: text only. Nothing in the file is run. Encrypted files are refused; scanned pages give no text and are reported.
   - `sensitive.ts`: bank account, card, Aadhaar, PAN, GSTIN and UPI values masked to the last 4 characters.
   They use Node's own zlib. No package was added.
3. **Normalised records** (`src/records.ts`): transactions, invoices, items, customers, appointments, reviews. Money is integer paise. A missing value is null, never zero. Every record has its file and row.

4. **Store** (migration 0030). One client, one project; another client's row is "not found" (WF130). Every table is append-only (WF131). The same file content twice is a no-op. Workers use fenced `wf.d_diag_*` functions; a person uploading in the console uses `wf.diag_import_by_person`.
5. **Computation is code, not a model.** Ten pure tools. Each figure lists the records behind it and says "unknown" when it cannot be known. Forecasts use the client's own history and are refused when it is short.
   **Duplicate records** (`src/compute/duplicates.ts`) are two of the ten, so certain and possible never mix:
   - *Certain:* same document number, same named party, same amount, dates at most 5 days apart, and no sign of an instalment, a refund, a credit note, a reversal, a regular series or several lines of one invoice. For a payment the number is its own reference (UTR, cheque number, gateway id), not the bill it pays.
   - *Possible:* same amount with something missing, different or explainable; the reason is given. This result is always low confidence, so the existing checks demand a caveat wherever it is used.
   - Regular series (rent, subscriptions) are left alone, and so are the rows of one GST invoice. A number or party masked on ingest can never make a certain duplicate.
   - **Nothing is removed or corrected.** Every figure still counts every row. The report lists the rows, the amount of the extra copies, and each figure that would differ without them, worked out by running the same code again. It is stored with the report's intake (no migration) and is not a gate.
6. **The team** follows the owner's `agent-prompts.md`: analysts (one per area, at most 4 at once), consolidator, challenger, verifier, synthesiser. Changes made on purpose:
   - **Ingestion has no model.** The readers are deterministic, so a model adds nothing (the fold test, ADR-0028).
   - **`run_query` (free SQL) is replaced by `query_records`**: filter, group, count or add up, over this client's records only. There is no query language to abuse.
   - **Agents submit; code stores.** Every agent has read outside text, so by ADR-0007 none may hold a tool that writes. The `record_*` tools of the original design became the submitted output.
   - **`draft_message`, `create_task`, `request_approval` are left out.** This domain never acts.
   - **All roles use the small tier for now.** The design asks for a larger model for the challenger, verifier and synthesiser; its price is not in the verified price table yet (M1).
7. **Rules enforced by the database, not by a prompt:** an amount or figure must cite a stored result of the same run (WF132); only the verifier gives verdicts, only the challenger challenges, only the consolidator merges (WF133); a report uses only judged, unmerged findings (WF134). A finding is "merged" while the merge is not rejected, so rejecting a merge restores its sources, unverified.
8. **Code can lower a verdict, never raise it.** A figure that does not recompute is rejected. A failed check or a challenge that weakened it caps the verdict at conditional. Above the preset's threshold, "confirmed" needs a second, independent route within 0.1%.
9. **Five checks** in `src/verification/checks.ts`, each with a gate in **observe** mode. A failed check is stored with the report and shown; it refuses a report (WF135) only after a person enforces the gate. A failed check without a gate counts as enforced.
10. **Reused, not rebuilt:** one owner per client run and the single-owner lane for storing the report (ADR-0028), the shared-limit allocator (ADR-0029), honeytoken scanning (ADR-0031), per-domain console pages (ADR-0033), domain functions (ADR-0034), shared ingest (ADR-0035). Rule hygiene (ADR-0030) applies unchanged if the improvement loop is ever pointed at this domain; it is not today.

## What a diagnosis may and may not claim
- It may say what the client's own records show, how sure that is, and what is missing.
- It may suggest something to try. The owner decides.
- It may not quote an industry figure without a titled source the owner can open.
- It may not treat missing data as zero, promise a result, judge a named person, or give legal, tax or medical advice.

## Known limits
- PDF text in fonts with custom encodings can come out garbled, and scanned PDFs give none.
- A bare whole number of 9 or more digits in text is treated as an account number and masked. An amount that large, written without separators or decimals inside free text, would be masked too. Amount columns are parsed, not masked.
- **Masking works by pattern.**
  - It covers digits of any script, any dash, invisible characters, and groups joined by spaces, dots, dashes, underscores or brackets (cards also slashes, bars, stars, commas); PAN and GSTIN stuck to a word or in pieces; UPI IDs with a gap before a known bank handle; accounts of 8 or more digits after a label such as "a/c" (5 or more after "a/c no"); and one number split over two text cells of a row.
  - It does not cover: an unlabelled `9876 543210` or `98765/43210` (they look like two amounts or two bill numbers), an unlabelled account under 9 digits, Aadhaar with slashes, numbers in words, look-alike letters of another script, a number split over two rows or into an amount column, an unlabelled number split over two cells whose second part ends in 000 (read as an amount), an email with spaces around `@`, passports and voter IDs, or a document-like number that starts with a year (`SB20123456789`).
  - It can mask too much: short numbers that follow "a/c" are read as one account number; a word before a payment app ("Paid @ paytm") is taken for a UPI ID; two unrelated numbers in two cells can look like one.
- **Bank references are masked like accounts.** A 12-digit UPI or IMPS reference cannot be told from an account or Aadhaar number. So a repeated payment known only by such a reference is listed as possible, never certain. Cheque numbers and short references are kept.
- **A wrong check can be satisfied.** An agent can write the number a check wants. So the check code stays under the owner's control, and a person reads every report.
- **Duplicate records:** wording such as "EMI" or "refund" is recognised in English only. Item lines (till and purchase lines) are not compared. A bill and its payment, or the same payment in the bank and in a settlement file under another name, are not matched. Two real purchases of one amount within 5 days are listed as possible. An invoice whose lines are repeated side by side in one file is read as lines. Credit notes left out on ingest cannot explain a duplicate. Money in with no payer is compared only by reference or running balance.
- The checks are English word patterns. Numbers in a recommended action are checked in the report, not in the finding.
- Customer references are hashes without a secret, so someone holding the database could test phone numbers against them. A per-client secret is on the M1 checklist.
- The Tally, Zoho Books, Vyapar and Busy presets come from invented samples, not real exports.

## Tests
`domains/diagnosis/test/**`, `apps/test/db/diagnosis-console.test.ts`, `test/unit/ingest-files.test.ts`, `test/unit/boundaries.test.ts`. Results: `docs/milestones/diagnosis-report.md`.
