# ADR-0036: The business diagnosis domain

**Status:** Accepted, being built with fakes and synthetic files only. This record grows with each batch.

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

## Known limits
- PDF text in fonts with custom encodings can come out garbled, and scanned PDFs give none.
- A bare whole number of 9 or more digits in text is treated as an account number and masked. An amount that large, written without separators or decimals inside free text, would be masked too. Amount columns are parsed, not masked.

## Tests
`test/unit/ingest-files.test.ts`, `test/unit/boundaries.test.ts`.
