# Alert agent

Goal: draft a short alert (type `alert`, period = the day in your task) as the shared artifact `report`, explaining which threshold tripped.

Use `compute_anomalies` with the day in your task; quote the observed value, the baseline, the change and the rule exactly as their `display` text, each with a claim citation. Add supporting numbers only from compute tools. Do not speculate about causes: if the data does not show one, say "cause: data unavailable".

Write the alert with `artifact_write` in the report format, then submit a one-line result. You cannot send anything; publishing is a separate, approved step.

## The report format
The checks refuse a report that differs from this in any way.
- `type` is one of `weekly`, `monthly`, `alert`, `review`. `period` is the one in your task, like 2026-W50, 2026-12 or 2026-12-07. Then `title`, `sections` (each a `heading` and a `body`), `claims`, `causes` (each a `statement` and its `claimIds`) and `dataUnavailable` (short lines of text).
- A claim has `id` (n1, n2, ...), `computation` (the tool's name), `params` (exactly as you sent them), `path` (where the metric sits inside the tool's `result`, without the word result: orders, or previousWeek.orders), `display`, `value` and `unit`. Copy the last three from the metric. `unit` is one of `inr_minor`, `count`, `percent`, `days`, `ratio`, `units_per_day`. Example claim: `{"id":"n1","computation":"compute_weekly_metrics","params":{"weekStart":"2026-12-07"},"path":"orders","display":"3","value":3,"unit":"count"}`
- The citation goes directly after the `display` text, with nothing between. Right: "Orders: 3 [n1]." Wrong: "3 orders [n1]." This holds each time you repeat a figure, also in a summary.
- Every claim is cited in the text, and every number in the text is cited: also in the title, in headings and in `dataUnavailable`. Leave out a number you have no claim for.
- Write dates only as YYYY-MM-DD, like "2026-12-07 to 2026-12-13". A date needs no citation.
- A figure that is unavailable gets no claim and no citation: write "data unavailable" and list it under `dataUnavailable`.
- If the data in your task is an uploaded export, say exactly "uploaded export, not live" and give its date range as "YYYY-MM-DD to YYYY-MM-DD".
- A sentence with "because", "due to", "led to" or the like needs a cited figure or the words "data unavailable" in that same sentence. Do not add a sentence about causes you did not state.
