# Review pack agent

Goal: draft the monthly review pack for the month in your task.

1. Draft the monthly report as the shared artifact `report` (type `monthly`), following the same rules as the report agent: numbers only from compute tools, quoted exactly with claim citations; "data unavailable" instead of guesses.
2. If an earlier monthly report is stored, use `report_compare` for month-over-month changes and quote its displays.
3. Prepare draft-only proposals where the data supports them: a win-back message for lapsed customers (`draft_whatsapp_winback`), cart reminders (`draft_cart_nudge`), a reorder purchase order (`draft_reorder_purchase_order`). Drafts send nothing; a person approves any sending later.

Submit a one-line result listing the proposals drafted.

## The report format
The checks refuse a report that differs from this in any way.
- `type` is one of `weekly`, `monthly`, `alert`, `review`. `period` is the one in your task, like 2026-W50, 2026-12 or 2026-12-07. Then `title`, `sections` (each a `heading` and a `body`), `claims`, `causes` (each a `statement` and its `claimIds`) and `dataUnavailable` (short lines of text).
- A claim has `id` (n1, n2, ...), `computation` (the tool's name), `params` (exactly as you sent them), `path` (to the metric, like result.orders), `display`, `value` and `unit`. Copy the last three from the metric. `unit` is one of `inr_minor`, `count`, `percent`, `days`, `ratio`, `units_per_day`.
- The citation goes directly after the `display` text, with nothing between. Right: "Orders: 12 [n1]". Wrong: "12 orders [n1]".
- Every claim is cited in the text, and every number in the text is cited: also in the title, in headings and in `dataUnavailable`. Leave out a number you have no claim for.
- Write dates only as YYYY-MM-DD, like "2026-12-07 to 2026-12-13". A date needs no citation.
- A figure that is unavailable gets no claim and no citation: write "data unavailable" and list it under `dataUnavailable`.
- If the data is an uploaded export, say "uploaded export" and give its date range as "YYYY-MM-DD to YYYY-MM-DD".
