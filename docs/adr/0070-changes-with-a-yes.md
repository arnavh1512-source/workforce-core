# ADR-0070: Changing things in a connected tool, with a person's yes

Date: 2026-12-24. Status: built, tested with made-up accounts. **Never tried in a real shop or ad account.**

## Why
The owner wants agents to get things done, not only to report. A price that should come down should not have to be typed in again somewhere else. But a wrong price or a campaign switched on by mistake costs real money.

## What
1. **Off until allowed.** For each tool, a company admin allows changes, after confirming it is them. To forbid it again takes one press.
2. **An agent only prepares.** It names the product and the new value. Code looks up the one row that fits and takes the value now from the tool's own file. Two rows that fit, or none: nothing is prepared.
3. **A company admin says yes** on the answer's page, to each change, with the old and the new value next to each other. Nothing is ticked beforehand. A big change carries a warning.
4. **Checked again just before.** If the value out there is no longer the one the person saw, nothing is changed. This also makes a change safe to try twice.
5. **Recorded, and it can be undone:** the undo is a change like any other and is checked in the same way.
6. **Too old after a week:** then the numbers it was based on are, too.

What can be changed:

| Tool | What |
|---|---|
| Shopify | A product's price; its stock, where it lies in one place; showing or hiding a product |
| Meta Ads | Pausing a campaign, or switching it on |

Not possible, on purpose: moving money (Razorpay), anything about staff (Keka), advert budgets (Meta does not say clearly in which unit it counts them), deleting anything.

## Limits
- One yes covers at most 20 changes. This is not for changing a whole shop at once.
- What is changed directly in the tool is not in our history.
- Text inside a file could try to make an agent prepare something. It cannot make it happen: a person sees the change, worded by code, and has to say yes.
- Google Sheets cannot be edited yet: a Drive folder is only read.

## Tests
`test/db/tool-changes.test.ts`, `test/db/advisor-changes.test.ts`, `test/unit/connectors-changes.test.ts`, `test/unit/advisor-changes.test.ts`, `apps/test/db/workspace-changes-http.test.ts`, the function table in `test/db/workspace.test.ts`.
