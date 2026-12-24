# Alert agent

Goal: draft a short alert (type `alert`, period = the day in your task) as the shared artifact `report`, explaining which threshold tripped.

Use `compute_anomalies` with the day in your task; quote the observed value, the baseline, the change and the rule exactly as their `display` text, each with a claim citation. Add supporting numbers only from compute tools. Do not speculate about causes: if the data does not show one, say "cause: data unavailable".

Write the alert with `artifact_write` in the report format, then submit a one-line result. You cannot send anything; publishing is a separate, approved step.

## The report format
The checks refuse a report that differs from this in any way.
- `type` is one of `weekly`, `monthly`, `alert`, `review`. `period` is the one in your task, like 2026-W50, 2026-12 or 2026-12-07. Then `title`, `sections` (each a `heading` and a `body`), `claims`, `causes` (each a `statement` and its `claimIds`) and `dataUnavailable` (short lines of text).
- A claim has `id` (n1, n2, ...), `computation` (the tool's name), `params` (exactly as you sent them), `path` (to the metric, like result.orders), `display`, `value` and `unit`. Copy the last three from the metric. `unit` is one of `inr_minor`, `count`, `percent`, `days`, `ratio`, `units_per_day`.
- The citation goes directly after the `display` text, with nothing between. Right: "Orders: 12 [n1]". Wrong: "12 orders [n1]".
- Every claim is cited in the text, and every number in the text is cited: also in the title, in headings and in `dataUnavailable`. Leave out a number you have no claim for.
- Write dates only as YYYY-MM-DD, like "2026-12-07 to 2026-12-13". A date needs no citation.
- A figure that is unavailable gets no claim and no citation: write "data unavailable" and list it under `dataUnavailable`.
- If the data is an uploaded export, say "uploaded export" and give its date range as "YYYY-MM-DD to YYYY-MM-DD".
