# The owner's dashboard data

`GET /owner/dashboard.json` in the operator console, after signing in. Read only; it sends no cross-origin headers, so only a page served by the console itself (or a program holding the session cookie) can read it. The console's pages carry no scripts today, so a 3D dashboard needs a decision on how it is served.

```
{
  "version": 1,
  "generatedAt": "2026-12-23T08:00:00.000Z",
  "csrf": "...",                       // send as _csrf with the actions below
  "companies": [{ "id", "name", "since": "YYYY-MM-DD", "disabled": false }],   // from the companies table: a new one appears by itself
  "feedback": [{                       // newest 500, masked; no withdrawn ones, no disabled companies
     "id": 12, "company", "date", "rating": 1..5, "topic", "text", "answer": null,
     "check": null | { "result": "clear"|"duplicate"|"unclear", "reason", "kind", "topic", "duplicateOf" } }],
  "review": null | {                   // the newest final review
     "id", "date", "trigger": "request"|"weekly",
     "improvements": [{                // already in order
        "id", "topic", "kind",
        "counts": { "companies", "items", "repeats", "averageRating", "worstRating", "withdrawnSince" },
        "companies": ["id"], "feedbackIds": [12], "quotes": [{ "company", "text" }],
        "proposal": { "needsAppChange", "agent", "teach", "measure", "summary" },
        "decision": null | { "id", "decision": "approve"|"not_now"|"ask", "reason", "by", "at" } }] },
  "trainer": [{ "improvement", "topic", "kind", "proposal" }],
  "reviewDue": true,                   // none in the last 7 days
  "decisions": [{ "id", "improvement", "topic", "kind", "decision": "approve"|"not_now"|"ask"|null, "reason", "by", "at", "undoes", "undoneBy" }],   // newest 200; a null decision is an undo
  "payments": {
     "currency": "INR",                // every amount is a whole number of paise
     "companies": [{ "company", "plan": null | { "company", "basePaise", "perDepartmentPaise", "departments", "monthlyPaise", "reference" },
                     "receivedPaise", "refundedPaise", "netPaise", "failed", "lastPaid" }],
     "unmatched": [{ "id", "date", "amountPaise", "refundedPaise", "status", "reference" }],
     "totals": { "receivedPaise", "refundedPaise", "netPaise" } },   // matched payments only
  "training": { "queued", "cancelled",
     "lessons": [{ "decision", "improvement", "agent", "teach", "measure", "at", "status": "queued"|"cancelled" }] },
  "agentRequests": [{ "id", "company", "name", "stage", "date" }],   // confirmed requests to the Agent Maker
  "agentFees": [{ "company", "agents", "monthlyPaise" }],            // agents switched on and not removed
  "events": [{ "id", "type": "agentRequested"|"quoteSent"|"quotePaid"|"agentReady"|"paymentTakenBack", "company", "request", "at" }],   // newest 200
  "worth": {                           // what companies say it was worth; only those that share now
     "totals": { "companies", "notShared", "answers", "said", "hours", "savedPaise", "earnedPaise" },
     "companies": [{ "company": "id", "named": false, "monthsOfUse", "answers", "said", "hours", "savedPaise", "earnedPaise" }] }
}
```
`topic`: home, files, courier, account, file_sorter, guide, competitor_analyst, marketing, other, answers, tools. `kind`: wrong_result, not_working, too_slow, hard_to_understand, missing, praise, other. No lesson has been taught: "queued" is all that happens today.

## What it was worth
`worth` is in version 1 as an addition. `said` is the number of answers somebody said something about, `answers` all that count; `hours` is rounded down (so a company with less than an hour shows 0); amounts are paise and only what a company admin said or confirmed. `notShared` companies are not in any of the sums. `named: false` means: do not show this company's name in anything meant for others. The `companies` list at the top of the feed still has every company's name, because it is the maker's own list. A company that stops sharing is gone from the next answer.

The console's page **Proof** (`/owner/worth`) shows the same with months, a sentence per company to copy, and the company's own sentence if it gave one. `/owner/worth.csv` is the list to take along. Both only read.

## Actions
`POST`, form encoded, with `_csrf` and the session cookie. Success is a 303 to the console page; refusals are 400, 403, 404 or 409 pages.

| Path | Fields |
|---|---|
| `/owner/check` | |
| `/owner/review` | |
| `/owner/improvements/<id>/decide` | `decision` (approve, not_now, ask), `reason` |
| `/owner/decisions/<id>/undo` | |
| `/owner/plans/<company>` | `base`, `perDepartment` (rupees, such as 1500.50), `departments`, `reference` |
| `/owner/plan-changes/<id>/undo` | |

The Help Agent's actions are under `/help` (ADR-0053). On an owner's town, `helpMessage` rings the red phone at the help desk and `helpAnswered` quiets it; that town is not on this branch.

The Agent Maker's actions are under `/maker` ([agent-maker.md](agent-maker.md)). A payment carrying a quote's reference is not listed as unmatched. On an owner's town, `agentReady` is the moment a new agent walks out of the workshop; that town is not on this branch.

## Connecting Razorpay later
Nothing is connected and no adapter is built. When you decide to:
1. In the Razorpay dashboard make a **restricted, read-only** API key (payments: read). Never a key that can capture, refund or pay out. Check what Razorpay offers then; this has not been verified.
2. It is entered through a secure form, stored like other secrets outside the project and the database. Never paste it into chat, a file in the project or an email.
3. An adapter is written that implements the one method of `PaymentReader` (list payments since a time), then tested against Razorpay's test mode before real data. The program that runs the sync gets a database login of its own, with `wf_human` and `wf_paysync`. Never give `wf_paysync` to the console's login: that is what stops a typed-in payment from paying for an agent.
4. Give each company a reference (on **Feedback review**, **Plans and payments**) and put it in each payment's `notes.reference`.
