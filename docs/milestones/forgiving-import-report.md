# Forgiving CSV import: report

Fakes and fixtures only: no real source, no credentials, no spend. The design is in ADR-0025, section "Forgiving CSV import (orders exports)".

## What changed
- **Four required columns.** An orders export needs only order id, date, total and payment method. Every other column is optional.
- **No guessed values.** A field whose column is missing is recorded as not in the data:
  - Each computation declares the order data it needs, and answers "data unavailable: needs <column>" without it. Weekly metrics decide per metric: discounts, refunds, net sales and week-on-week net sales need their columns.
  - Gross sales without Subtotal is the sum of order totals, and average order value without refunds is order totals divided by orders. Both say so in their method, and the report labels them "(from order totals)".
  - The orders read tool leaves absent fields out and names them in `notInData`.
- **Column mapping, never applied by itself.** An orders upload first shows each column with sample values and a field to map it to:
  - Shopify names and common variants (Order No, Order ID, Date, Amount, Payment, Pincode, Zip, and others) are pre-selected as suggestions. Unknown columns are marked "not used unless you map it".
  - Nothing is stored until the operator submits the form.
  - The mapping is saved for that client only, and is reapplied only to a file with exactly the same columns ("Review the column mapping" shows it again).
- **Indian formats:**
  - Dates: 16/11/2026, 16-11-2026, 16.11.2026, 16 Nov 2026, each with an optional time; Shopify and ISO formats as before. A time without a zone is the client's local time.
  - Amounts: ₹, Rs and INR, with Indian or Western grouping.
  - Payment values: COD, Cash on Delivery, Prepaid, UPI, Paid, gateways and cards.
- **Ambiguous values are questions:**
  - A day/month that fits both orders (05/06/2026) needs the operator to choose how the dates are written, with no default.
  - An unknown payment value ("Cash", "Partial COD") needs COD or prepaid.
  - A file that mixes date orders is refused.
  - The answers are saved with the mapping.
- **Available sections.** The import page and the stored page show which weekly report sections the client's uploaded data supports, and what each missing section needs. They use the same declarations as the computations (`report/sections.ts`).
- **Safety rules kept:** CSV only, the 2 MB limit, inert hostile text (headers, sample values and cells), per-client storage of imports and mappings, the "uploaded export, not live" label.

## Hand-worked proof (4 columns)
The file in `console-forgiving.test.ts` has 5 orders, Indian dates and amounts, and an extra "Gift Message" column with hostile text. For the client's local week 2026-11-16 to 2026-11-22 (Asia/Kolkata):

| Figure | Worked by hand | Report |
| --- | --- | --- |
| Orders | A-1 to A-4 (A-5 is on 23 Nov) = 4 | 4 |
| Gross sales (from order totals) | 1,250.00 + 499.00 + 2,000.50 + 750.00 = 4,499.50 | ₹4,499.50 |
| Average order value (from order totals) | 4,499.50 / 4 = 1,124.875, rounded half up = 1,124.88 | ₹1,124.88 |
| COD share | A-1 (Cash on Delivery) and A-4 (COD): 2 of 4 = 50.00% | 50.00% |

The verifier passes. Discounts, refunds and net sales read "data unavailable: needs Discount Amount" and "data unavailable: needs Refunded Amount (or a returns export)". No ₹0.00 placeholder appears anywhere in the report. "Gift Message" is listed as "not recognised" on the mapping form and under "Columns not used" once stored.

## Tests (actual output)
```
pnpm typecheck -> OK
pnpm test      -> 475 / 475 on 3 consecutive runs (111.6 s, 110.5 s, 109.2 s); no unhandled errors; no leftover databases or roles
```
- **14 new tests:** 10 unit tests (`csv-forgiving.test.ts`: amounts, payment values, dates, header suggestions, mapping, questions, computations, sections) and 4 database tests (`console-forgiving.test.ts`: the 4-column file end to end, saved mapping, per-client isolation, questions).
- **Updated existing tests:**
  - Orders uploads in the console tests now go through the mapping form, by submitting it as shown (`ConsoleClient.importOrders`).
  - The end-to-end test also expects the saved mapping document.
  - Two messages changed: missing columns are now "Date, Payment Method", because Financial Status is optional; a bad date names the column and the value.
  - The browser test allows the mapping form's URL.
  - No assertion was weakened.

## Mutation results
| Mutant | Result |
| --- | --- |
| Suggestions applied without the operator | 3 tests fail |
| An ambiguous date assumed to be day/month | 3 fail |
| An unknown payment value assumed prepaid | 3 fail |
| The computation guard removed (reads missing data) | 1 fails |
| Weekly discounts computed without a Discount column | 3 fail |
| Another client's saved mapping used | 1 fails |
| Unused columns not shown | 1 fails. The mutant also trips a type error, but it ran (the tests strip types) and failed on the "Columns not used" assertion. |
| The read tool shows placeholders | 1 fails |
| The sections list ignores missing columns | 2 fail |

## Left out, and deviations
- **Returns exports keep their fixed format.** The request was about orders exports, so returns have no mapping form.
- **Pending uploads are in memory.** An upload waiting for its mapping is held for 30 minutes, for the uploading operator only. A restart drops it, and the operator uploads again. Nothing is written to disk.
- **"Gross sales" from totals.** With no Subtotal column, the request asks for gross sales from a 4-column file. I compute it as the sum of order totals, which include discounts and shipping, and label it so wherever it appears, rather than leave it unavailable.
