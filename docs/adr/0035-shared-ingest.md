# ADR-0035: Shared ingest for uploaded files

**Status:** Accepted (Sales batch 2; it also serves Diagnosis batch 0). Code: `src/ingest/csv.ts`, `src/ingest/values.ts`, `src/ingest/mapping.ts`, `src/ingest/time.ts`.

## Context
The forgiving CSV importer (ADR-0025) was built inside the Shopify BI domain. Two more domains need the same things:
- **Sales** needs them for the owner's lead list.
- **Diagnosis** needs them for bank statements, accounting exports and POS files.

A domain may not import another domain (`test/unit/boundaries.test.ts`). Copying the code would let the copies drift apart.

## Decision
1. **The domain-neutral parts move to `src/ingest/`**, on the engine side, unchanged:
   - the RFC 4180 CSV parser;
   - the upload check (CSV text only, size limit, no binary, UTF-8);
   - Indian amount parsing (₹, Rs., Indian and western digit grouping, to integer paise);
   - date parsing (day/month/year, named months, ISO, Shopify's format), with ambiguous dates returned as a question;
   - time-zone helpers.
2. **BI re-exports them**, so its behaviour and imports stay identical. Its own tables (order fields, Shopify header names, payment words) stay in BI. All BI tests pass unchanged.
3. **New, shared:**
   - Phone normalising (Indian mobile and landline numbers to +91…).
   - Header-row detection: exports from accounting tools start with title lines.
   - Column suggestion from exact and variant names. A suggestion never applies itself; the operator's mapping decides.
   - `mapRows`:
     - every record carries its file name and row number (provenance);
     - a bad row, or one that throws, is reported with its row and column and skipped, and the other rows go on;
     - blank rows are skipped;
     - a row cap stops the read and marks it truncated.
4. **Row numbers are the file's rows, as a spreadsheet shows them.** `parseCsv(text, { keepBlankRows: true })` keeps blank lines so the numbers do not drift. BI keeps the old default, which drops blank lines.

5. **Hostile files (security review H1).** The parsers run on the main thread, so a slow pattern stops the whole process and no timeout can interrupt it. Rules for this folder:
   - Text from a file is never made into a pattern, and no pattern with a lazy or nested repeat runs over a whole file. xlsx, PDF and CSV are read in one pass.
   - Limits: xlsx 2,000,000 cells and 10,000,000 characters a sheet (then cut short and reported), 32,767 characters a cell; CSV 1,000 columns and 2,000,000 cells (refused); PDF 32 MB unpacked over all streams (then cut short and reported).
   - Diagnosis cells: an unbroken run of more than 512 letters, digits, dots and dashes becomes "[long text left out]" before masking, because masking takes quadratic time on one.
   - **Not done:** parsing in a worker thread with a deadline and a memory limit. It would contain a slow pattern nobody has found yet.

## Consequences
- Every importer reports problems the same way, by file, row and column.
- A fix to date or amount parsing reaches every domain at once.

## Tests
- `test/unit/ingest.test.ts`.
- `test/unit/ingest-hostile.test.ts` and `domains/diagnosis/test/unit/ingest-hostile.test.ts`.
- The existing BI importer tests, unchanged.
- `domains/sales/test/unit/import.test.ts`.
- Mutation checks:
  - one bad row stopping the file;
  - no row cap;
  - no provenance;
  - row numbers drifting;
  - BI's default changed.
  All are caught.
